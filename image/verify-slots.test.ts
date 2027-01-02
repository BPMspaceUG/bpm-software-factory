// Tests für die Verify-Slots (#81): hostweite Grenze für gleichzeitige factory-verify-Läufe.
// Ausführen: node --test image/verify-slots.test.ts (Node 22.6+, braucht bash, git, jq und flock)

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Läuft dieser Test selbst unter factory-verify, hält der äußere Lauf den Verify-Slot des Hosts.
// Geerbt würden die inneren Läufe auf genau diesen Slot warten (Deadlock bei einem Slot).
delete process.env.FACTORY_VERIFY_SLOTS_DIR;

const VERIFY = join(import.meta.dirname, "bin", "factory-verify");
const tmp = () => mkdtempSync(join(tmpdir(), "sf-slots-"));

/** Legt ein Repo mit den angegebenen Checks an und gibt den Arbeitsordner zurück. */
function workWith(checks: Record<string, string>) {
  const work = tmp();
  const repo = join(work, "repo");
  mkdirSync(join(repo, ".factory"), { recursive: true });
  writeFileSync(join(repo, ".factory", "setup.json"), JSON.stringify({ checks }));
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "ignore" });
  git("init", "-q"); git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  return work;
}

type Run = { code: number | null; out: string; work: string };

/** Startet factory-verify asynchron, damit mehrere Läufe gleichzeitig laufen können. */
function startVerify(work: string, env: Record<string, string>) {
  const p = spawn("bash", [VERIFY], { env: { ...process.env, FACTORY_WORK: work, ...env }, detached: true });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => { out += d; });
  const done = new Promise<Run>((resolve) => p.on("close", (code) => resolve({ code, out, work })));
  return { proc: p, done };
}

/** Check, der Start und Ende (ms) in eine gemeinsame Datei schreibt und dazwischen schläft. */
const timedCheck = (log: string, id: string, seconds = 1) =>
  `echo "${id} start $(date +%s%3N)" >> ${log}; sleep ${seconds}; echo "${id} end $(date +%s%3N)" >> ${log}`;

function intervals(log: string) {
  const byId: Record<string, { start?: number; end?: number }> = {};
  for (const line of readFileSync(log, "utf8").trim().split("\n")) {
    const [id, what, ms] = line.split(" ");
    (byId[id] ??= {})[what as "start" | "end"] = Number(ms);
  }
  return byId;
}

test("Limit 1: zwei gleichzeitige Läufe prüfen nacheinander, der wartende meldet das", async () => {
  const slots = tmp();
  const log = join(tmp(), "log");
  const env = { FACTORY_VERIFY_SLOTS_DIR: slots, FACTORY_VERIFY_SLOTS: "1", FACTORY_HOST_CPUS: "8" };
  const a = startVerify(workWith({ test: timedCheck(log, "a") }), env);
  const b = startVerify(workWith({ test: timedCheck(log, "b") }), env);
  const [ra, rb] = await Promise.all([a.done, b.done]);
  assert.equal(ra.code, 0, ra.out);
  assert.equal(rb.code, 0, rb.out);
  const t = intervals(log);
  const [first, second] = t.a.start! < t.b.start! ? [t.a, t.b] : [t.b, t.a];
  assert.ok(second.start! >= first.end!, `Checks überlappen: ${JSON.stringify(t)}`);
  const waiter = t.a.start! < t.b.start! ? rb : ra;
  assert.match(waiter.out, /Warte auf einen freien Verify-Slot/);
  assert.match(waiter.out, /seit \d{2}:\d{2}:\d{2}/);
});

test("Wartezeit hat eine Obergrenze: eigener Exit-Code, klare Meldung, kein rotes Ergebnis", async () => {
  const slots = tmp();
  writeFileSync(join(slots, "slot-0"), "");
  const holder = spawn("flock", [join(slots, "slot-0"), "sleep", "30"], { stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const work = workWith({ test: "true" });
    const r = await startVerify(work, { FACTORY_VERIFY_SLOTS_DIR: slots, FACTORY_VERIFY_SLOTS: "1", FACTORY_VERIFY_SLOT_TIMEOUT: "1" }).done;
    assert.equal(r.code, 75, r.out);
    assert.match(r.out, /Zeitlimit beim Warten auf einen Verify-Slot/);
    assert.equal(existsSync(join(work, "verify.json")), false, "kein Prüfergebnis, weil nichts geprüft wurde");
  } finally { holder.kill("SIGKILL"); }
});

test("Slot eines abgeschossenen Laufs ist sofort wieder frei (keine veraltete Sperre)", async () => {
  const slots = tmp();
  const log = join(tmp(), "log");
  const env = { FACTORY_VERIFY_SLOTS_DIR: slots, FACTORY_VERIFY_SLOTS: "1", FACTORY_VERIFY_SLOT_TIMEOUT: "5" };
  const first = startVerify(workWith({ test: timedCheck(log, "a", 30) }), env);
  for (let i = 0; i < 50 && !(existsSync(log) && readFileSync(log, "utf8").includes("a start")); i++) await new Promise((r) => setTimeout(r, 100));
  process.kill(-first.proc.pid!, "SIGKILL"); // ganze Prozessgruppe, wie beim Entfernen des Containers
  await first.done;
  const r = await startVerify(workWith({ test: "true" }), env).done;
  assert.equal(r.code, 0, r.out);
});

test("Ohne Slot-Ordner (von Hand, alter Runner) läuft factory-verify ohne Warten", async () => {
  for (const env of [{}, { FACTORY_VERIFY_SLOTS_DIR: join(tmp(), "fehlt"), FACTORY_VERIFY_SLOTS: "1" }]) {
    const r = await startVerify(workWith({ test: "true" }), env).done;
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /Verify-Slot/);
  }
});

test("Hintergrundprozess eines Checks hält den Slot nicht fest", async () => {
  const slots = tmp();
  const pidFile = join(tmp(), "pid");
  const env = { FACTORY_VERIFY_SLOTS_DIR: slots, FACTORY_VERIFY_SLOTS: "1", FACTORY_VERIFY_SLOT_TIMEOUT: "2" };
  // Check lässt einen Prozess zurück (z. B. einen vergessenen Dev-Server)
  const first = await startVerify(workWith({ test: `sleep 20 >/dev/null 2>&1 </dev/null & echo $! > ${pidFile}` }), env).done;
  try {
    assert.equal(first.code, 0, first.out);
    const r = await startVerify(workWith({ test: "true" }), env).done;
    assert.equal(r.code, 0, r.out);
  } finally {
    try { process.kill(Number(readFileSync(pidFile, "utf8").trim()), "SIGKILL"); } catch {}
  }
});

test("Während factory-verify auf sinkende Last wartet, ist der Slot frei", async () => {
  const slots = tmp();
  const log = join(tmp(), "log");
  const loadFile = join(tmp(), "loadavg");
  writeFileSync(loadFile, "34 34 34 3/900 1\n");
  const env = {
    FACTORY_VERIFY_SLOTS_DIR: slots, FACTORY_VERIFY_SLOTS: "1", FACTORY_VERIFY_SLOT_TIMEOUT: "3",
    FACTORY_LOADAVG_FILE: loadFile, FACTORY_HOST_CPUS: "8",
    FACTORY_VERIFY_LOAD_RETRIES: "1", FACTORY_LOAD_WAIT_MAX: "6", FACTORY_LOAD_WAIT_POLL: "0.1",
  };
  const a = startVerify(workWith({ test: `echo ran >> ${log}; echo "Error: Test timed out in 30000ms."; exit 1` }), env);
  for (let i = 0; i < 50 && !existsSync(log); i++) await new Promise((r) => setTimeout(r, 100));
  const b = await startVerify(workWith({ test: "true" }), env).done;
  assert.equal(b.code, 0, b.out);
  const ra = await a.done;
  assert.equal(ra.code, 3, ra.out);
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 2, "Wiederholung nach dem Warten");
});

test("Slot-Ordner nicht beschreibbar: factory-verify prüft ohne Slots statt bis zum Zeitlimit zu warten", async () => {
  const slots = tmp();
  chmodSync(slots, 0o555);
  try {
    const started = Date.now();
    const r = await startVerify(workWith({ test: "true" }), { FACTORY_VERIFY_SLOTS_DIR: slots, FACTORY_VERIFY_SLOTS: "2", FACTORY_VERIFY_SLOT_TIMEOUT: "20" }).done;
    assert.equal(r.code, 0, r.out);
    assert.ok(Date.now() - started < 5_000, `${Date.now() - started} ms`);
    assert.match(r.out, /ohne Verify-Slot/);
  } finally { chmodSync(slots, 0o755); }
});
