// Tests für factory-claude: den Claude-Code-Aufruf eines Jobs, gegen ein gefälschtes `claude`.
// Ausführen: node --test image/factory-claude.test.ts   (braucht kein GitHub, kein Docker, keine Tokens)

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WRAPPER = join(import.meta.dirname, "bin", "factory-claude");
const STOP = 'Background tasks still running 10m after the last turn (subagent "Implement ticket #93"); stopping them. Set CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 to wait indefinitely.';

/** Startet factory-claude mit einem gefälschten `claude`, dessen Verhalten `script` (bash) beschreibt. */
function runFake(script: string, env: Record<string, string> = {}) {
  const work = mkdtempSync(join(tmpdir(), "sf-claude-"));
  const bin = join(work, "bin");
  spawnSync("mkdir", [bin]);
  writeFileSync(join(bin, "claude"), `#!/usr/bin/env bash\necho "$*" > "${work}/args"\n${script}\n`);
  chmodSync(join(bin, "claude"), 0o755);
  const playbook = join(work, "playbook.md");
  writeFileSync(playbook, "Regeln");
  const started = Date.now();
  const r = spawnSync("bash", [WRAPPER, "Mach was"], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FACTORY_WORK: work, FACTORY_PLAYBOOK: playbook, MODEL: "opus",
      FACTORY_BG_STOP_GRACE_SECONDS: "1", FACTORY_BG_STOP_POLL_SECONDS: "0.2", ...env },
    encoding: "utf8", timeout: 30_000,
  });
  const read = (f: string) => (existsSync(join(work, f)) ? readFileSync(join(work, f), "utf8") : null);
  const stopFile = read("subagent-stop.json");
  return { code: r.status, seconds: (Date.now() - started) / 1000, work, read, stop: stopFile ? JSON.parse(stopFile) : null };
}

test("Stopp-Meldung auf stderr und danach Hängen: Aufruf wird nach der Frist beendet und der Sub-Agent festgehalten", () => {
  const r = runFake(`echo '{"type":"result","result":"fertig"}'\necho '${STOP}' >&2\nsleep 60`);
  assert.equal(r.code, 75);
  assert.ok(r.seconds < 15, `dauerte ${r.seconds}s`);
  assert.equal(r.stop.subagent, "Implement ticket #93");
  assert.equal(r.stop.ticket, 93);
  assert.equal(r.stop.killed, true);
  assert.ok(r.read("claude.jsonl")?.includes('"fertig"'));
});

test("Normales Ende: Exit-Code und Ausgabe unverändert, kein Stopp festgehalten", () => {
  const r = runFake(`echo '{"type":"result","result":"ok"}'\necho warnung >&2\nexit 3`);
  assert.equal(r.code, 3);
  assert.equal(r.stop, null);
  assert.equal(r.read("claude.jsonl"), '{"type":"result","result":"ok"}\n');
  assert.equal(r.read("claude.err"), "warnung\n");
  assert.ok(r.read("args")?.startsWith("-p Mach was --append-system-prompt-file"));
});

test("Stopp-Meldung, danach beendet sich Claude Code selbst: Exit-Code bleibt, Stopp wird festgehalten", () => {
  const r = runFake(`echo '${STOP}' >&2\nexit 0`, { FACTORY_STEP: "implement-spec" });
  assert.equal(r.code, 0);
  assert.equal(r.stop.subagent, "Implement ticket #93");
  assert.equal(r.stop.killed, false);
  assert.equal(r.stop.exit, 0);
  assert.equal(r.stop.step, "implement-spec");
});

test("Stopp-Meldung, danach beendet sich Claude Code selbst mit Fehler: Exit 75, Stopp mit dessen Exit-Code festgehalten", () => {
  const r = runFake(`echo '${STOP}' >&2\nexit 1`);
  assert.equal(r.code, 75);
  assert.equal(r.stop.subagent, "Implement ticket #93");
  assert.equal(r.stop.killed, false);
  assert.equal(r.stop.exit, 1);
});

test("Stopp-Meldung im stream-json (stdout) ohne Ticketnummer wird ebenfalls erkannt", () => {
  const line = JSON.stringify({ type: "system", subtype: "notice", text: STOP.replace("Implement ticket #93", "Aufräumen") });
  const r = runFake(`echo '${line}'\nsleep 60`);
  assert.equal(r.code, 75);
  assert.equal(r.stop.subagent, "Aufräumen");
  assert.equal(r.stop.ticket, null);
});

test("Stopp: hält fest, woran der Sub-Agent hing (offene Aufrufe aus der stream-json-Ausgabe dieses Aufrufs)", () => {
  const fixture = join(import.meta.dirname, "fixtures", "subagent-stuck.jsonl");
  const r = runFake(`cat '${fixture}'\necho '${STOP}' >&2\nsleep 60`);
  assert.equal(r.code, 75);
  assert.deepEqual(r.stop.cause.calls.map((c: any) => c.background), [false, true]);
  assert.match(r.stop.cause.calls[1].command, /npm run dev/);
  assert.match(r.stop.cause.text, /^Der Sub-Agent „Implement ticket #93“ hing zuletzt an: `npx vitest/);
});

test("Stopp ohne erkennbare Aufrufe: cause sagt, dass der Grund nicht feststellbar ist", () => {
  const r = runFake(`echo '${STOP}' >&2\nexit 0`);
  assert.deepEqual(r.stop.cause.calls, []);
  assert.equal(r.stop.cause.text, "Woran der Sub-Agent „Implement ticket #93“ hing, ließ sich aus der Ausgabe nicht feststellen.");
});

test("Meldung im Text, den der Agent liest (z. B. ein Issue), löst keinen Abbruch aus", () => {
  const line = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "Letzte Ausgabe: " + STOP }] } });
  const r = runFake(`echo '${line}'\nsleep 2\nexit 0`);
  assert.equal(r.code, 0);
  assert.equal(r.stop, null);
});
