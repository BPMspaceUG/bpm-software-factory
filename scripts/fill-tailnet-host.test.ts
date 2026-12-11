// Tests für scripts/fill-tailnet-host.sh (tailnetHost aus "AUTO" füllen).
// Ausführen: node --test scripts/fill-tailnet-host.test.ts   (braucht bash, jq; kein echtes Tailscale)

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "fill-tailnet-host.sh");

// Eigener PATH nur mit den nötigen Werkzeugen, damit ein echtes `tailscale` nie gefunden wird.
// brokenTool: dieses Werkzeug wird durch einen Stub ersetzt, der immer scheitert.
function run(config: object, tailscale: string | null, brokenTool?: string) {
  const d = mkdtempSync(join(tmpdir(), "sf-tailnet-"));
  const bin = join(d, "bin");
  mkdirSync(bin);
  for (const tool of ["jq", "mktemp", "mv", "chmod"]) {
    if (tool === brokenTool) {
      writeFileSync(join(bin, tool), "#!/bin/bash\necho kaputt >&2; exit 1\n");
      chmodSync(join(bin, tool), 0o755);
      continue;
    }
    const p = execFileSync("bash", ["-c", `command -v ${tool}`]).toString().trim();
    symlinkSync(p, join(bin, tool));
  }
  if (tailscale !== null) {
    writeFileSync(join(bin, "tailscale"), `#!/bin/bash\n${tailscale}\n`);
    chmodSync(join(bin, "tailscale"), 0o755);
  }
  const conf = join(d, "config.json");
  writeFileSync(conf, JSON.stringify(config));
  chmodSync(conf, 0o644);
  const r = spawnSync("/bin/bash", [SCRIPT, conf], { env: { PATH: bin } });
  return {
    code: r.status,
    out: r.stdout.toString() + r.stderr.toString(),
    conf: JSON.parse(readFileSync(conf, "utf8")),
    mode: statSync(conf).mode & 0o777,
  };
}

const statusJson = (dns: string) => `echo '${JSON.stringify({ Self: { DNSName: dns } })}'`;

test("AUTO wird durch Self.DNSName ohne Punkt am Ende ersetzt, Rechte 600", () => {
  const r = run({ tailnetHost: "AUTO", preview: { host: "1.2.3.4" } }, statusJson("factory-1.tail1234.ts.net."));
  assert.equal(r.code, 0);
  assert.equal(r.conf.tailnetHost, "factory-1.tail1234.ts.net");
  assert.equal(r.conf.preview.host, "1.2.3.4");
  assert.equal(r.mode, 0o600);
});

for (const [fall, stub] of [
  ["tailscale fehlt", null],
  ["tailscale schlägt fehl", "echo kaputt >&2; exit 1"],
  ["DNSName leer", statusJson("")],
  ["Ausgabe kein JSON", "echo 'Tailscale is stopped.'"],
] as const) {
  test(`${fall}: tailnetHost wird "" mit Hinweis, kein Abbruch, Rechte 600`, () => {
    const r = run({ tailnetHost: "AUTO" }, stub);
    assert.equal(r.code, 0);
    assert.equal(r.conf.tailnetHost, "");
    assert.match(r.out, /tailnetHost.*von Hand setzen/);
    assert.equal(r.mode, 0o600);
  });
}

test("vorhandener Wert ungleich AUTO bleibt unverändert", () => {
  for (const wert of ["mein-host.tail9.ts.net", ""]) {
    const r = run({ tailnetHost: wert }, statusJson("anderer.tail1234.ts.net."));
    assert.equal(r.code, 0);
    assert.equal(r.conf.tailnetHost, wert);
  }
});

test("Feld tailnetHost fehlt (ältere Config) → wird wie AUTO gefüllt", () => {
  const r = run({ preview: { host: "1.2.3.4" } }, statusJson("factory-1.tail1234.ts.net."));
  assert.equal(r.code, 0);
  assert.equal(r.conf.tailnetHost, "factory-1.tail1234.ts.net");
  assert.equal(r.conf.preview.host, "1.2.3.4");
  assert.equal(r.mode, 0o600);
});

test("Schreiben scheitert → Exit ≠ 0, keine Erfolgsmeldung", () => {
  const r = run({ tailnetHost: "AUTO" }, statusJson("factory-1.tail1234.ts.net."), "chmod");
  assert.notEqual(r.code, 0);
  assert.doesNotMatch(r.out, /Tailnet-Hostname: factory-1/);
});
