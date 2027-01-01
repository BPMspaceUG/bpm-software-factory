// Tests für scripts/check-orphaned-specs.ts (SF-16: verwaiste Specs ohne Factory-Issue).
// Ausführen: node --test scripts/check-orphaned-specs.test.ts   (offline: `gh` wird per Stub auf PATH ersetzt)

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "check-orphaned-specs.ts");
const NOW = "2026-12-28T12:00:00Z";

type Entry = { id: string; title: string; status: string; folder?: string; erstellt?: string | null; noFolder?: boolean; noSpec?: boolean };
type Issue = { number: number; title: string; body: string };

// Baut einen Fixture-features-Ordner und einen gh-Stub. hits: Treffer der gh-Vorauswahl pro ID.
// ghScript ersetzt den Stub komplett (z. B. für Fehlerfälle). repo: Wert für --repo (Standard test/repo),
// null = kein --repo (Fixture hat kein origin, außer beforeRun legt eines an).
function run(entries: Entry[], hits: Record<string, Issue[]> = {}, opts: { args?: string[]; ghScript?: string; beforeRun?: (featuresDir: string) => void; repo?: string | null } = {}) {
  const d = mkdtempSync(join(tmpdir(), "sf-orphan-"));
  const features = join(d, "features");
  mkdirSync(features);
  const rows = entries.map((e) => {
    const folder = e.folder ?? `${e.id}-x`;
    if (!e.noFolder) {
      mkdirSync(join(features, folder));
      const erstellt = e.erstellt === undefined ? "2026-12-01" : e.erstellt;
      if (!e.noSpec) writeFileSync(join(features, folder, "spec.md"),
        `# ${e.id}: ${e.title}\n\n**Status:** ${e.status}\n${erstellt === null ? "" : `**Erstellt:** ${erstellt}\n`}\n## User Stories\n`);
    }
    return `| ${e.id} | ${e.title} | ${e.status} | features/${folder}/ |`;
  });
  writeFileSync(join(features, "INDEX.md"),
    `# Features\n\nNächste freie ID: SF-99\n\n| ID | Feature | Status | Ordner |\n|----|---------|--------|--------|\n${rows.join("\n")}\n`);

  const bin = join(d, "bin");
  mkdirSync(bin);
  const hitsDir = join(d, "hits");
  mkdirSync(hitsDir);
  for (const [id, list] of Object.entries(hits)) writeFileSync(join(hitsDir, `${id}.json`), JSON.stringify(list));
  const log = join(d, "gh.log");
  const stub = opts.ghScript ?? `
printf '%s\\n' "$*" >> "${log}"
id=""
for a in "$@"; do
  case "$a" in SF-*" in:title,body") id="\${a%% *}";; esac
done
if [ -f "${hitsDir}/$id.json" ]; then cat "${hitsDir}/$id.json"; else echo '[]'; fi
`;
  writeFileSync(join(bin, "gh"), `#!/bin/bash\n${stub}\n`);
  chmodSync(join(bin, "gh"), 0o755);
  opts.beforeRun?.(features);

  const r = spawnSync(process.execPath, [SCRIPT, "--features-dir", features,
    ...(opts.repo === null ? [] : ["--repo", opts.repo ?? "test/repo"]), ...(opts.args ?? [])], {
    env: { PATH: `${bin}:/usr/bin:/bin`, SF_CHECK_NOW: NOW },
  });
  let calls: string[] = [];
  try { calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean); } catch {}
  return { code: r.status, out: r.stdout.toString(), err: r.stderr.toString(), calls };
}

test("kein offener Eintrag ohne Issue → Exit 0 mit kurzer Bestätigung (AK-8)", () => {
  const r = run([{ id: "SF-1", title: "Eins", status: "Planned" }],
    { "SF-1": [{ number: 5, title: "SF-1: Eins", body: "" }] });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /keine verwaisten Specs/i);
});

test("Done, Closed … und Merged into … werden übersprungen, alle anderen geprüft (AK-1)", () => {
  const r = run([
    { id: "SF-1", title: "Fertig", status: "Done" },
    { id: "SF-2", title: "Zu", status: "Closed (fällt weg)" },
    { id: "SF-3", title: "Gemergt", status: "Merged into SF-1" },
    { id: "SF-4", title: "Geplant", status: "Planned" },
    { id: "SF-5", title: "In Arbeit", status: "In Progress" },
  ]);
  assert.equal(r.code, 1, r.err);
  assert.deepEqual(r.calls.map((c) => c.match(/SF-\d+/)?.[0]), ["SF-4", "SF-5"]);
  assert.doesNotMatch(r.out, /SF-[123]\b/);
  assert.match(r.out, /SF-4\s+Geplant/);
  assert.match(r.out, /SF-5\s+In Arbeit/);
});

test("gh-Suche nutzt Label factory, title,body, alle Zustände und JSON nur mit title/body", () => {
  const r = run([{ id: "SF-7", title: "Sieben", status: "Planned" }]);
  assert.equal(r.calls.length, 1);
  const c = r.calls[0];
  assert.match(c, /issue list/);
  assert.match(c, /--label factory/);
  assert.match(c, /--search SF-7 in:title,body/);
  assert.match(c, /--state all/);
  assert.match(c, /--json title,body /);
});

test("Repo kommt aus dem origin-Remote des features-Ordners (nicht gh-Default, der upstream nehmen kann); --repo gewinnt", () => {
  const entries = [{ id: "SF-7", title: "Sieben", status: "Planned" }];
  const gitInit = (features: string) => {
    const root = join(features, "..");
    spawnSync("git", ["init", "-q", root]);
    spawnSync("git", ["-C", root, "remote", "add", "upstream", "https://github.com/fremd/fork.git"]);
    spawnSync("git", ["-C", root, "remote", "add", "origin", "git@github.com:acme/widgets.git"]);
  };
  const r = run(entries, {}, { beforeRun: gitInit, repo: null });
  assert.match(r.calls[0], /-R acme\/widgets$/);
  const r2 = run(entries, {}, { beforeRun: gitInit, repo: "other/thing" });
  assert.match(r2.calls[0], /-R other\/thing$/);
  assert.doesNotMatch(r2.calls[0], /acme/);
});

test("kein GitHub-origin und kein --repo → Exit 2 mit Hinweis auf --repo, kein stiller gh-Default", () => {
  const r = run([{ id: "SF-7", title: "Sieben", status: "Planned" }], {}, { repo: null });
  assert.equal(r.code, 2, r.out);
  assert.match(r.err, /origin/);
  assert.match(r.err, /--repo/);
  assert.equal(r.calls.length, 0);
});

test("origin ist kein GitHub-Remote und kein --repo → Exit 2", () => {
  const r = run([{ id: "SF-7", title: "Sieben", status: "Planned" }], {}, {
    repo: null,
    beforeRun: (features) => {
      const root = join(features, "..");
      spawnSync("git", ["init", "-q", root]);
      spawnSync("git", ["-C", root, "remote", "add", "origin", "https://gitlab.com/acme/widgets.git"]);
    },
  });
  assert.equal(r.code, 2, r.out);
  assert.match(r.err, /--repo/);
});

test("offener Eintrag ohne Issue erscheint mit ID, Titel und Alter, Exit 1 (AK-2, AK-7)", () => {
  const r = run([{ id: "SF-1", title: "Sidecar-Statusseite", status: "Planned", erstellt: "2026-12-01" }]);
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /SF-1\s+Sidecar-Statusseite.*27 Tage/);
});

test("Treffer mit ID im Titel oder im Body zählt als gefunden", () => {
  for (const issue of [
    { number: 1, title: "SF-1: Eins", body: "" },
    { number: 2, title: "Statusseite", body: "Spec: features/SF-1-sidecar-status/spec.md" },
    { number: 3, title: "Statusseite", body: "Siehe SF-1." },
  ]) {
    const r = run([{ id: "SF-1", title: "Eins", status: "Planned" }], { "SF-1": [issue] });
    assert.equal(r.code, 0, `${JSON.stringify(issue)}\n${r.out}${r.err}`);
  }
});

test("Suchtreffer mit nur längerer ID (SF-14, SF-10) zählt nicht als Treffer für SF-1", () => {
  const r = run([{ id: "SF-1", title: "Eins", status: "Planned" }],
    { "SF-1": [{ number: 9, title: "SF-14: Kacheln", body: "Baut auf SF-10 und SF-12 auf." }] });
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /SF-1\s+Eins/);
});

test("ID nur in Kommentaren (Treffer ohne ID in Titel/Body) zählt als nicht gefunden (EC-3)", () => {
  const r = run([{ id: "SF-3", title: "Drei", status: "Planned" }],
    { "SF-3": [{ number: 4, title: "Irgendwas", body: "Ohne ID im Text" }] });
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /SF-3\s+Drei/);
});

test("jünger als Schwellwert nicht gemeldet, älter gemeldet, auch mit Klammerzusatz (AK-3, AK-4, AK-5)", () => {
  const r = run([
    { id: "SF-1", title: "Jung", status: "Planned", erstellt: "2026-12-27" }, // 36 h
    { id: "SF-2", title: "Jung mit Zusatz", status: "Planned", erstellt: "2026-12-27 (überarbeitet 2026-12-01)" },
    { id: "SF-3", title: "Alt mit Zusatz", status: "Planned", erstellt: "2026-12-08 (überarbeitet 2026-12-27)" },
    { id: "SF-4", title: "Knapp alt", status: "Planned", erstellt: "2026-12-26" }, // 60 h
  ]);
  assert.equal(r.code, 1, r.err);
  assert.doesNotMatch(r.out, /SF-1\s/);
  assert.doesNotMatch(r.out, /SF-2\s/);
  assert.match(r.out, /SF-3\s+Alt mit Zusatz.*20 Tage/);
  assert.match(r.out, /SF-4\s+Knapp alt.*60 h/);
});

test("--threshold-hours ersetzt den Standard von 48 h (AK-6)", () => {
  const entries = [{ id: "SF-1", title: "Jung", status: "Planned", erstellt: "2026-12-27" }]; // 36 h
  assert.equal(run(entries).code, 0);
  const r = run(entries, {}, { args: ["--threshold-hours", "24"] });
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /SF-1\s+Jung.*36 h/);
  assert.equal(run(entries, {}, { args: ["--threshold-hours", "100"] }).code, 0);
});

test("ungültiger --threshold-hours-Wert → Exit 2 mit Meldung", () => {
  const r = run([{ id: "SF-1", title: "Eins", status: "Planned" }], {}, { args: ["--threshold-hours", "viel"] });
  assert.equal(r.code, 2);
  assert.match(r.err, /--threshold-hours/);
});

test("gh scheitert (kein Login/Netz) → klare Meldung, Exit 2, kein 'nichts gefunden' (AK-9)", () => {
  const r = run([{ id: "SF-1", title: "Eins", status: "Planned" }], {},
    { ghScript: "echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4" });
  assert.equal(r.code, 2);
  assert.match(r.err, /gh.*fehlgeschlagen/);
  assert.match(r.err, /gh auth login/);
  assert.doesNotMatch(r.out, /keine verwaisten/i);
});

test("gh-Suche fragt mindestens 1000 Treffer ab", () => {
  const r = run([{ id: "SF-7", title: "Sieben", status: "Planned" }]);
  const limit = Number(r.calls[0].match(/--limit (\d+)/)?.[1]);
  assert.ok(limit >= 1000, r.calls[0]);
});

test("Trefferzahl erreicht --limit (Ergebnis evtl. abgeschnitten) → Exit 2 statt falschem 'verwaist'", () => {
  // Stub liefert genau so viele Treffer wie angefragt, keiner nennt SF-1.
  const ghScript = `
lim=0; prev=""
for a in "$@"; do [ "$prev" = "--limit" ] && lim="$a"; prev="$a"; done
printf '['; for ((i=1;i<=lim;i++)); do [ $i -gt 1 ] && printf ','; printf '{"number":%d,"title":"SF-10: x","body":""}' $i; done; printf ']'
`;
  const r = run([{ id: "SF-1", title: "Eins", status: "Planned" }], {}, { ghScript });
  assert.equal(r.code, 2, r.out);
  assert.match(r.err, /SF-1/);
  assert.match(r.err, /Limit/i);
  assert.doesNotMatch(r.out, /verwaist/);
});

test("gh liefert kein JSON → Exit 2", () => {
  const r = run([{ id: "SF-1", title: "Eins", status: "Planned" }], {}, { ghScript: "echo 'kaputt'" });
  assert.equal(r.code, 2);
  assert.match(r.err, /JSON/);
});

test("Eintrag ohne Ordner → eigener Hinweis, übrige Einträge werden weiter geprüft (EC-1)", () => {
  const r = run([
    { id: "SF-1", title: "Weg", status: "Planned", noFolder: true },
    { id: "SF-2", title: "Da", status: "Planned" },
  ]);
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /Hinweis: SF-1 .*Ordner .*fehlt/);
  assert.match(r.out, /SF-2\s+Da/);
});

test("Spec ohne **Erstellt:**-Zeile → 'Alter unbekannt' statt Zahl (EC-2)", () => {
  const r = run([{ id: "SF-1", title: "Ohne Datum", status: "Planned", erstellt: null }]);
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /SF-1\s+Ohne Datum.*Alter unbekannt/);
  assert.doesNotMatch(r.out, /SF-1 .*\d+ (h|Tage)/);
});

test("Ordner ohne spec.md → Fund 'Alter unbekannt (keine spec.md)', nicht 'keine **Erstellt:**-Zeile' (EC-2)", () => {
  const r = run([{ id: "SF-1", title: "Leer", status: "Planned", noSpec: true }]);
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /SF-1\s+Leer.*Alter unbekannt \(keine spec\.md\)/);
  assert.doesNotMatch(r.out, /Erstellt/);
});
