// Tests für factory-verify bei Timeouts unter hoher Host-Last (#82).
// Ausführen: node --test image/verify-load-timeout.test.ts
// Last und Kernzahl kommen aus FACTORY_LOADAVG_FILE / FACTORY_HOST_CPUS, die Wartezeiten sind kurz gestellt.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Läuft dieser Test selbst unter factory-verify, hält der äußere Lauf den Verify-Slot des Hosts.
// Geerbt würden die inneren Läufe auf genau diesen Slot warten (Deadlock bei einem Slot).
delete process.env.FACTORY_VERIFY_SLOTS_DIR;

const BIN = join(import.meta.dirname, "bin");
const VERIFY = join(BIN, "factory-verify");
const LOAD = join(BIN, "factory-verify-load");

const tmp = () => mkdtempSync(join(tmpdir(), "sf-load-"));
const loadavg = (load1: number) => `${load1} ${load1} ${load1} 3/900 12345\n`;

/** Zähler-Check: zählt seine Aufrufe in `<work>/count-<name>`; schlägt in den ersten `failRuns` Läufen mit `output` fehl.
 *  Mehrzeilige Ausgabe: ein echo pro Zeile (factory-verify liest Befehle als TSV, Backslashes würden verdoppelt). */
const countingCheck = (name: string, output: string, failRuns: number) =>
  `n=$(( $(cat "$WORK/count-${name}" 2>/dev/null || echo 0) + 1 )); echo $n > "$WORK/count-${name}"; ` +
  `if [ $n -le ${failRuns} ]; then ${output.split("\n").map((l) => `echo '${l}'; `).join("")}exit 1; fi; echo ok`;

function runVerify(checks: Record<string, string>, opts: { load: number; cpus?: number | string; retries?: number | string }) {
  const work = tmp();
  const repo = join(work, "repo");
  mkdirSync(join(repo, ".factory"), { recursive: true });
  writeFileSync(join(repo, ".factory", "setup.json"), JSON.stringify({ checks }));
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "ignore" });
  git("init", "-q"); git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  const loadFile = join(work, "loadavg");
  writeFileSync(loadFile, loadavg(opts.load));
  const r = spawnSync("bash", [VERIFY], {
    encoding: "utf8",
    env: {
      ...process.env, FACTORY_WORK: work, WORK: work,
      FACTORY_LOADAVG_FILE: loadFile, FACTORY_HOST_CPUS: String(opts.cpus ?? 8),
      FACTORY_VERIFY_LOAD_RETRIES: String(opts.retries ?? 2),
      FACTORY_LOAD_WAIT_MAX: "1", FACTORY_LOAD_WAIT_POLL: "0.1",
    },
  });
  const read = (f: string) => (existsSync(join(work, f)) ? readFileSync(join(work, f), "utf8") : "");
  const runs = (name: string) => Number(read(`count-${name}`).trim() || 0);
  let verify: any = null;
  try { verify = JSON.parse(read("verify.json")); } catch {}
  return { code: r.status, verify, md: read("verify.md"), runs, stdout: r.stdout };
}

const VITEST_TIMEOUT = "Error: Test timed out in 30000ms.";

// ---------- Erkennung: nur Timeouts und Last über der Kernzahl ----------

test("Nur Timeouts unter hoher Last: Checks werden wiederholt, grün zählt", () => {
  const r = runVerify({ test: countingCheck("test", VITEST_TIMEOUT, 1), lint: "true" }, { load: 34, cpus: 8 });
  assert.equal(r.code, 0);
  assert.equal(r.verify.ok, true);
  assert.equal(r.runs("test"), 2);
});

test("Bleibt es unter hoher Last bei Timeouts: als Last-Timeout markiert, eigener Exit-Code, nie grün", () => {
  const r = runVerify({ test: countingCheck("test", VITEST_TIMEOUT, 99) }, { load: 34, cpus: 8, retries: 2 });
  assert.equal(r.code, 3);
  assert.equal(r.verify.ok, false);
  assert.equal(r.verify.loadTimeout, true);
  assert.equal(r.verify.load, 34);
  assert.equal(r.verify.cores, 8);
  assert.equal(r.runs("test"), 3); // erster Lauf + 2 Wiederholungen
  assert.match(r.md, /Last-Timeout/);
  assert.match(r.md, /34/);
  assert.match(r.md, /8 Kern/);
});

test("Typische Timeout-Meldungen von jest, mocha, node:test und timeout(1) werden erkannt", () => {
  for (const out of [
    "thrown: Exceeded timeout of 5000 ms for a test.",
    "Error: Timeout of 2000ms exceeded.",
    "not ok 1 - slow test # test timed out after 30000ms",
  ]) {
    const r = runVerify({ test: countingCheck("test", out, 99) }, { load: 20, cpus: 8, retries: 1 });
    assert.equal(r.code, 3, out);
    assert.equal(r.verify.loadTimeout, true, out);
  }
  const t = runVerify({ test: "timeout 0.1 sleep 5" }, { load: 20, cpus: 8, retries: 0 });
  assert.equal(t.code, 3);
});

// ---------- Echte Fehler bleiben wie bisher ----------

test("Fehler ohne Timeout unter hoher Last: normal rot, keine Wiederholung", () => {
  const r = runVerify({ test: countingCheck("test", "AssertionError: expected 1 to be 2", 99) }, { load: 34, cpus: 8 });
  assert.equal(r.code, 1);
  assert.equal(r.verify.ok, false);
  assert.equal(r.verify.loadTimeout, undefined);
  assert.equal(r.runs("test"), 1);
  assert.doesNotMatch(r.md, /Last-Timeout/);
});

test("Timeout bei normaler Last: normal rot, keine Wiederholung", () => {
  const r = runVerify({ test: countingCheck("test", VITEST_TIMEOUT, 99) }, { load: 7.5, cpus: 8 });
  assert.equal(r.code, 1);
  assert.equal(r.verify.loadTimeout, undefined);
  assert.equal(r.runs("test"), 1);
});

test("Timeout und zusätzlich ein echter Fehler unter hoher Last: normal rot, keine Wiederholung", () => {
  const r = runVerify({
    test: countingCheck("test", VITEST_TIMEOUT, 99),
    lint: countingCheck("lint", "error  'x' is defined but never used", 99),
  }, { load: 34, cpus: 8 });
  assert.equal(r.code, 1);
  assert.equal(r.verify.loadTimeout, undefined);
  assert.equal(r.runs("test"), 1);
});

// ---------- Warten auf sinkende Last (begrenzt) ----------

function waitForLoad(initial: number, cpus: number, maxSeconds: number | string, dropAfterMs?: number) {
  const work = tmp();
  const loadFile = join(work, "loadavg");
  writeFileSync(loadFile, loadavg(initial));
  const started = Date.now();
  const child = spawn("bash", [LOAD, "wait"], {
    env: { ...process.env, FACTORY_LOADAVG_FILE: loadFile, FACTORY_HOST_CPUS: String(cpus), FACTORY_LOAD_WAIT_MAX: String(maxSeconds), FACTORY_LOAD_WAIT_POLL: "0.1" },
  });
  if (dropAfterMs !== undefined) setTimeout(() => writeFileSync(loadFile, loadavg(2)), dropAfterMs);
  return new Promise<{ code: number | null; ms: number }>((resolve) =>
    child.on("exit", (code) => resolve({ code, ms: Date.now() - started })));
}

test("Warten endet, sobald die Last unter die Kernzahl fällt", async () => {
  const r = await waitForLoad(30, 8, 20, 400);
  assert.equal(r.code, 0);
  assert.ok(r.ms >= 300 && r.ms < 10_000, `${r.ms} ms`);
});

test("Warten ist begrenzt, wenn die Last hoch bleibt", async () => {
  const r = await waitForLoad(30, 8, 1);
  assert.notEqual(r.code, 0);
  assert.ok(r.ms < 5_000, `${r.ms} ms`);
});

test("Kernzahl: FACTORY_HOST_CPUS hat Vorrang, sonst die Kerne des Hosts", () => {
  const withEnv = spawnSync("bash", [LOAD, "cores"], { encoding: "utf8", env: { ...process.env, FACTORY_HOST_CPUS: "12" } });
  assert.equal(withEnv.stdout.trim(), "12");
  const env = { ...process.env }; delete env.FACTORY_HOST_CPUS;
  const host = spawnSync("bash", [LOAD, "cores"], { encoding: "utf8", env });
  assert.equal(host.stdout.trim(), execFileSync("nproc", ["--all"], { encoding: "utf8" }).trim());
});

// ---------- Erkennung bleibt vorsichtig, Eingaben werden geprüft ----------

test("Timeout und echter Fehler im selben Check unter hoher Last: normal rot, keine Wiederholung", () => {
  for (const out of [
    `${VITEST_TIMEOUT}\nAssertionError: expected 1 to be 2`,
    `${VITEST_TIMEOUT}\nTypeError: Cannot read properties of undefined`,
    `${VITEST_TIMEOUT}\n  expected "a" to equal "b"`,
  ]) {
    const r = runVerify({ test: countingCheck("test", out, 99) }, { load: 34, cpus: 8 });
    assert.equal(r.code, 1, out);
    assert.equal(r.verify.loadTimeout, undefined, out);
    assert.equal(r.runs("test"), 1, out);
  }
});

test("Netzwerkfehler ETIMEDOUT gilt nicht als Test-Timeout", () => {
  const r = runVerify({ test: countingCheck("test", "connect ETIMEDOUT 10.0.0.1:443", 99) }, { load: 34, cpus: 8 });
  assert.equal(r.code, 1);
  assert.equal(r.runs("test"), 1);
});

test("Ungültige Zahlen in der Umgebung: Standardwerte, Last-Timeout bleibt in verify.json", () => {
  const r = runVerify({ test: countingCheck("test", VITEST_TIMEOUT, 99) }, { load: 999, cpus: "acht", retries: "viele" });
  assert.equal(r.code, 3, r.stdout);
  assert.equal(r.verify.loadTimeout, true);
  assert.equal(r.verify.cores, Number(execFileSync("nproc", ["--all"], { encoding: "utf8" }).trim()));
  assert.equal(r.runs("test"), 3); // Standard: 2 Wiederholungen
});

test("Ungültige Wartezeit: Standard (900 s) statt sofortigem Abbruch", async () => {
  const r = await waitForLoad(30, 8, "x", 400);
  assert.equal(r.code, 0);
  assert.ok(r.ms >= 300, `${r.ms} ms`);
});
