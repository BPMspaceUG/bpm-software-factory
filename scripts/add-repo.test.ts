// Tests für scripts/add-repo.sh: Repo-Besitz über .factory/owner.json (SF-5).
// Ausführen: node --test scripts/add-repo.test.ts   (braucht kein GitHub: `gh` wird per PATH durch einen Stub ersetzt)

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "add-repo.sh");
const REPO = "acme/app";

// Stub für `gh`: protokolliert jeden Aufruf (eine Zeile pro Aufruf) und antwortet je nach Umgebung:
//   STUB_MARKER       Inhalt von .factory/owner.json; fehlt die Variable → 404
//   STUB_MARKER_ERR=1 Lesen des Markers scheitert mit einem anderen Fehler (HTTP 500)
//   STUB_PUT_FAIL=1   Anlegen des Markers scheitert (HTTP 403)
const GH_STUB = `#!/usr/bin/env bash
echo "$*" >> "$GH_LOG"
case "$1 $2" in
  "repo view") exit 0 ;;
  "label create"|"label delete") exit 0 ;;
  "project link") exit 0 ;;
  "project view") echo "https://github.com/orgs/acme/projects/1"; exit 0 ;;
  "project create") echo 1; exit 0 ;;
  "api user") echo me; exit 0 ;;
esac
if [ "$1" = api ]; then
  if [ "$2" = -X ] && [ "$3" = PUT ]; then
    if [ "\${STUB_PUT_FAIL:-}" = 1 ]; then echo "gh: Resource not accessible by integration (HTTP 403)" >&2; exit 1; fi
    for a in "$@"; do case "$a" in content=*) echo "\${a#content=}" > "$GH_PUT_CONTENT" ;; esac; done
    echo '{}'; exit 0
  fi
  if [ "\${STUB_MARKER_ERR:-}" = 1 ]; then echo "gh: Server Error (HTTP 500)" >&2; exit 1; fi
  if [ -z "\${STUB_MARKER+x}" ]; then echo '{"message":"Not Found"}'; echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
  printf '%s' "$STUB_MARKER" | base64; exit 0
fi
echo "stub: unbekannter Aufruf: $*" >&2; exit 1
`;

type Opts = { config?: object | string | null; marker?: string; markerErr?: boolean; putFail?: boolean };

const baseConfig = (extra: object = {}) => ({
  repos: [], tailnetHost: "factory-a.tail1234.ts.net", factoryRepo: "",
  project: { owner: "acme", number: 1 }, ...extra,
});

function run(o: Opts) {
  const d = mkdtempSync(join(tmpdir(), "sf-addrepo-"));
  writeFileSync(join(d, "gh"), GH_STUB);
  chmodSync(join(d, "gh"), 0o755);
  const conf = join(d, "config.json");
  if (typeof o.config === "string") writeFileSync(conf, o.config);
  else if (o.config !== null) writeFileSync(conf, JSON.stringify(o.config ?? baseConfig(), null, 2));
  const before = existsSync(conf) ? readFileSync(conf, "utf8") : null;
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    PATH: `${d}:${process.env.PATH}`, FACTORY_CONFIG: conf,
    GH_LOG: join(d, "gh.log"), GH_PUT_CONTENT: join(d, "put-content"),
  };
  delete env.STUB_MARKER;
  if (o.marker !== undefined) env.STUB_MARKER = o.marker;
  if (o.markerErr) env.STUB_MARKER_ERR = "1";
  if (o.putFail) env.STUB_PUT_FAIL = "1";
  const r = spawnSync("bash", [SCRIPT, REPO], { env, encoding: "utf8" });
  const log = existsSync(env.GH_LOG) ? readFileSync(env.GH_LOG, "utf8").trim().split("\n") : [];
  const put = existsSync(env.GH_PUT_CONTENT) ? readFileSync(env.GH_PUT_CONTENT, "utf8").trim() : null;
  return {
    code: r.status, out: r.stdout + r.stderr, log, before,
    after: existsSync(conf) ? readFileSync(conf, "utf8") : null,
    config: () => JSON.parse(readFileSync(conf, "utf8")),
    puts: log.filter((l) => l.startsWith("api -X PUT")),
    putJson: put === null ? null : JSON.parse(Buffer.from(put, "base64").toString("utf8")),
    labels: log.filter((l) => l.startsWith("label ")),
  };
}

test("AK-1: fremder Marker → Abbruch mit eingetragenem Hostnamen, Config unverändert, keine Labels", () => {
  const r = run({ marker: '{"host": "factory-b.tail1234.ts.net"}' });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /factory-b\.tail1234\.ts\.net/);
  assert.equal(r.after, r.before);
  assert.deepEqual(r.labels, []);
  assert.deepEqual(r.puts, []);
});

test("AK-2: kein Marker → Marker mit eigenem Hostnamen per Commit anlegen, Repo danach in der Config", () => {
  const r = run({});
  assert.equal(r.code, 0, r.out);
  assert.equal(r.puts.length, 1);
  assert.match(r.puts[0], /repos\/acme\/app\/contents\/\.factory\/owner\.json/);
  assert.match(r.puts[0], /message=/);
  assert.deepEqual(r.putJson, { host: "factory-a.tail1234.ts.net" });
  assert.deepEqual(r.config().repos, [REPO]);
});

test("AK-3: eigener Marker → läuft durch, kein zusätzlicher Commit", () => {
  const r = run({ marker: '{"host": "factory-a.tail1234.ts.net"}' });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.puts, []);
  assert.deepEqual(r.config().repos, [REPO]);
});

test("AK-4: Repo schon in der Config, kein Marker → Marker angelegt, Eintrag genau einmal", () => {
  const r = run({ config: baseConfig({ repos: [REPO, "acme/other"] }) });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.puts.length, 1);
  assert.deepEqual(r.putJson, { host: "factory-a.tail1234.ts.net" });
  assert.equal(r.config().repos.filter((x: string) => x === REPO).length, 1);
  assert.ok(r.config().repos.includes("acme/other"));
});

test("EC-1: Marker nicht schreibbar → klare Meldung, Exit ≠ 0, kein Config-Eintrag, keine Labels", () => {
  const r = run({ putFail: true });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /nicht angelegt/);
  assert.match(r.out, /Schreibrechte/);
  assert.equal(r.after, r.before);
  assert.deepEqual(r.labels, []);
});

for (const [name, config] of [
  ["fehlt", (() => { const c: any = baseConfig(); delete c.tailnetHost; return c; })()],
  ["leer", baseConfig({ tailnetHost: "" })],
  ["AUTO", baseConfig({ tailnetHost: "AUTO" })],
] as const) {
  test(`EC-2: tailnetHost ${name} → Abbruch vor jeder Änderung mit Hinweis auf tailnetHost`, () => {
    const r = run({ config });
    assert.notEqual(r.code, 0);
    assert.match(r.out, /tailnetHost/);
    assert.equal(r.after, r.before);
    assert.deepEqual(r.labels, []);
    assert.deepEqual(r.puts, []);
    assert.ok(!r.log.some((l) => l.startsWith("api repos/")), "Marker darf gar nicht erst gelesen werden");
  });
}

test("EC-2: ohne Config-Datei → Abbruch mit Hinweis auf tailnetHost, keine Änderung", () => {
  const r = run({ config: null });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /tailnetHost/);
  assert.equal(r.after, null);
  assert.deepEqual(r.labels, []);
  assert.deepEqual(r.puts, []);
});

test("Lesefehler am Marker (kein 404) → Abbruch ohne Marker anzulegen, Config unverändert", () => {
  const r = run({ markerErr: true });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /nicht gelesen/);
  assert.match(r.out, /HTTP 500/);
  assert.deepEqual(r.puts, []);
  assert.deepEqual(r.labels, []);
  assert.equal(r.after, r.before);
});

test("Config-Datei kein gültiges JSON → Meldung \"Config unlesbar\", kein tailnetHost-Hinweis, keine Änderung", () => {
  const r = run({ config: '{"tailnetHost": "factory-a.tail1234.ts.net",' });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /unlesbar/);
  assert.doesNotMatch(r.out, /tailnetHost/);
  assert.equal(r.after, r.before);
  assert.deepEqual(r.labels, []);
  assert.deepEqual(r.puts, []);
});
