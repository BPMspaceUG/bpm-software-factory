// Tests für factory-report: Abnahmebericht mit „⚠️ nicht verifiziert“-Szenario blockiert accepted (#92).
// Gefälschtes `gh` über PATH, status.json landet in FACTORY_WORK.
// Ausführen: node --test image/factory-report.test.ts   (braucht kein GitHub, kein Docker, keine Tokens)

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BIN = join(import.meta.dirname, "bin");

const CLEAN = "## Abnahmebericht\n\n- S-1 ✅ Seite lädt.\n- S-2 ✅ Speichern klappt.\n";
const UNVERIFIED = "## Abnahmebericht\n\n- S-1 ✅ Seite lädt.\n- S-2 ⚠️ nicht verifiziert: nur gegen selbst gebauten Redis-Ersatz geprüft.\n";

function run(args: string[], report: string) {
  const work = mkdtempSync(join(tmpdir(), "sf-report-"));
  const bin = join(work, "bin");
  mkdirSync(bin);
  // Gefälschtes gh: hält Aufrufe und Kommentartexte fest, liefert beim Label-Lesen den aktuellen Status
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash
echo "$*" >> "${work}/gh.log"
case "$1 $2" in
  "issue view") echo "factory:accepting" ;;
  "issue comment"|"pr comment") cat >> "${work}/gh.comments" ;;
esac
exit 0
`);
  chmodSync(join(bin, "gh"), 0o755);
  writeFileSync(join(work, "bericht.md"), report);
  const r = spawnSync("bash", [join(BIN, "factory-report"), ...args.map((a) => a.replace("@BERICHT", join(work, "bericht.md")))], {
    encoding: "utf8", timeout: 30_000,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FACTORY_WORK: work, REPO: "o/r", ISSUE: "70", PHASE: "accept" },
  });
  const read = (f: string) => (existsSync(join(work, f)) ? readFileSync(join(work, f), "utf8") : "");
  return { code: r.status, out: r.stdout + r.stderr, read, status: () => JSON.parse(read("status.json") || "null") };
}

const ACCEPTED = ["accepted", "Alles geprüft", "--pr", "https://github.com/o/r/pull/7", "--body-file", "@BERICHT"];

test("accepted mit ⚠️-nicht-verifiziert-Szenario: abgewiesen, kein status.json, kein gh-Aufruf, Hinweis auf rework/unresolved", () => {
  const r = run(ACCEPTED, UNVERIFIED);
  assert.notEqual(r.code, 0, r.out);
  assert.equal(r.read("status.json"), "");
  assert.equal(r.read("gh.log"), "");
  assert.match(r.out, /nicht verifiziert/);
  assert.match(r.out, /rework/);
  assert.match(r.out, /unresolved/);
});

test("accepted erkennt den Marker auch ohne Emoji-Variantenselektor (⚠ nicht verifiziert)", () => {
  const r = run(ACCEPTED, CLEAN + "- S-3 ⚠ nicht verifiziert: Dienst im Container nicht verfügbar.\n");
  assert.notEqual(r.code, 0, r.out);
  assert.equal(r.read("status.json"), "");
});

test("accepted erkennt den Marker auch mit Markdown-Hervorhebung und Großschreibung", () => {
  for (const line of ["⚠️ **nicht verifiziert**", "⚠️ Nicht verifiziert", "⚠️ _nicht verifiziert_", "**⚠️ NICHT VERIFIZIERT**", "⚠️ *Nicht* verifiziert"]) {
    const r = run(ACCEPTED, CLEAN + `- S-3 ${line}: Dienst im Container nicht verfügbar.\n`);
    assert.notEqual(r.code, 0, `${line}: ${r.out}`);
    assert.equal(r.read("status.json"), "", line);
  }
});

test("accepted ohne ⚠️-Marker bleibt erlaubt, auch wenn „verifiziert“ im Text steht", () => {
  const r = run(ACCEPTED, CLEAN + "- S-3 ✅ verifiziert gegen den echten Dienst.\n");
  assert.equal(r.code, 0, r.out);
});

test("rework mit demselben Bericht: wie bisher, Status working, Befunde im Kommentar", () => {
  const r = run(["rework", "S-2 nicht verifiziert", "--body-file", "@BERICHT"], UNVERIFIED);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.status().status, "working");
  assert.match(r.read("gh.comments"), /⚠️ nicht verifiziert/);
});

test("unresolved mit demselben Bericht: wie bisher, Status review, unresolved=true", () => {
  const r = run(["unresolved", "S-2 nicht verifiziert", "--pr", "https://github.com/o/r/pull/7", "--body-file", "@BERICHT"], UNVERIFIED);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.status().status, "review");
  assert.equal(r.status().unresolved, true);
  assert.match(r.read("gh.comments"), /⚠️ nicht verifiziert/);
});

test("accepted mit nur ✅-Szenarien: wie bisher, Status review, Bericht im Issue und im PR", () => {
  const r = run(ACCEPTED, CLEAN);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.status().status, "review");
  assert.equal(r.status().unresolved, false);
  assert.match(r.read("gh.log"), /issue edit 70 -R o\/r --add-label factory:review --remove-label factory:accepting/);
  assert.match(r.read("gh.log"), /pr comment 7 -R o\/r/);
  assert.match(r.read("gh.comments"), /S-2 ✅/);
});
