// Tests für factory-stuck-call: Woran hing ein gestoppter Sub-Agent? (Auswertung der stream-json-Ausgabe)
// Ausführen: node --test image/factory-stuck-call.test.ts   (braucht kein GitHub, kein Docker, keine Tokens)

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stuckCalls, stuckCauseText } from "./bin/factory-stuck-call.mjs";

const CLI = join(import.meta.dirname, "bin", "factory-stuck-call.mjs");
const FIXTURE = join(import.meta.dirname, "fixtures", "subagent-stuck.jsonl");
const stream = readFileSync(FIXTURE, "utf8");

test("Unbeantworteter Aufruf und weiterlaufende Hintergrund-Shell des Sub-Agents werden gefunden, gekürzt und geschwärzt", () => {
  const calls = stuckCalls(stream, "Implement ticket #93");
  assert.equal(calls.length, 2);
  // zuerst der Aufruf ohne Ergebnis, Leerraum zusammengefasst und auf lesbare Länge gekürzt
  assert.equal(calls[0].tool, "Bash");
  assert.equal(calls[0].background, false);
  assert.ok(calls[0].command.startsWith("npx vitest --watch src/import/verify-import-question-states.test.ts --reporter=verbose"), calls[0].command);
  assert.ok(calls[0].command.length <= 120 && calls[0].command.endsWith("…"), calls[0].command);
  // dann die Hintergrund-Shell, die nie beendet wurde (tsc --watch wurde per KillShell beendet und fehlt)
  assert.deepEqual(calls[1], { tool: "Bash", command: "PORT=5173 GH_TOKEN=[entfernt] npm run dev", background: true });
});

test("Aufrufe anderer Sub-Agents und des Hauptagenten zählen nicht", () => {
  assert.deepEqual(stuckCalls(stream, "Implement ticket #92"), []);
  assert.deepEqual(stuckCalls(stream, "Gibt es nicht"), []);
  assert.deepEqual(stuckCalls("kein json\n{kaputt", "Implement ticket #93"), []);
});

test("Text für Kommentare nennt den Befehl oder sagt, dass der Grund nicht feststellbar ist", () => {
  const text = stuckCauseText("Implement ticket #93", stuckCalls(stream, "Implement ticket #93"));
  assert.match(text, /Sub-Agent „Implement ticket #93“/);
  assert.match(text, /`npx vitest --watch /);
  assert.match(text, /`PORT=5173 GH_TOKEN=\[entfernt\] npm run dev` \(Bash, im Hintergrund gestartet\)/);
  assert.equal(stuckCauseText("Implement ticket #92", []),
    "Woran der Sub-Agent „Implement ticket #92“ hing, ließ sich aus der Ausgabe nicht feststellen.");
  assert.equal(stuckCauseText(null, []), "Woran der Sub-Agent hing, ließ sich aus der Ausgabe nicht feststellen.");
  // Backticks im Befehl brechen die Formatierung nicht
  assert.match(stuckCauseText("x", [{ tool: "Bash", command: "echo `date`", background: false }]), /`echo 'date'`/);
});

test("CLI liest stream-json von stdin und gibt Aufrufe und Text als JSON aus", () => {
  const r = spawnSync("node", [CLI, "-", "Implement ticket #93"], { input: stream, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.calls.length, 2);
  assert.match(out.text, /npm run dev/);
  const f = spawnSync("node", [CLI, FIXTURE, "Implement ticket #92"], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(f.stdout).calls, []);
});
