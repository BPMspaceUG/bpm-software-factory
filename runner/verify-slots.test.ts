// Tests für die Verify-Slots im Runner (#81): Config-Wert maxParallelVerify und Übergabe an die Job-Container.
// Ausführen: node --test runner/verify-slots.test.ts (Node 22.6+, ohne GitHub und Docker)

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// GitHub und Docker simuliert: jeder Aufruf wird nur mitgeschrieben
const calls: string[][] = [];
let openIssues: any[] = [];
(globalThis as any).Bun = {
  spawn(cmd: string[]) {
    calls.push(cmd);
    let out = "";
    if (cmd[0] === "gh" && cmd[1] === "issue" && cmd[2] === "list") out = JSON.stringify(cmd.includes("open") ? openIssues : []);
    if (cmd[0] === "gh" && cmd[1] === "pr" && cmd[2] === "list") out = "[]";
    return { stdout: new Blob([out]).stream(), stderr: new Blob([""]).stream(), kill() {}, exited: Promise.resolve(0) };
  },
};

const { defaultVerifySlots, loadConfig, tick } = await import("./main.ts");
type Config = Parameters<typeof tick>[0];

const tmp = () => mkdtempSync(join(tmpdir(), "sf-slots-"));
const cfg = (extra: Partial<Config> = {}): Config => ({
  repos: [], label: "factory", maxParallel: 1, model: "opus", workflow: "starter-kit", pollSeconds: 60,
  jobTimeoutMinutes: 90, image: "x", dataDir: tmp(), containerMemory: "3g", maxReworks: 2, ...extra,
});
const newIssue = (n: number) => ({ number: n, title: "T", body: "B", url: `u${n}`, labels: [{ name: "factory:new" }], comments: [] });
const agentStarts = () => calls.filter((c) => c[0] === "docker" && c[1] === "run");
const envOf = (cmd: string[]) => Object.fromEntries(cmd.flatMap((a, i) => (cmd[i - 1] === "-e" && a.includes("=") ? [a.split(/=(.*)/s).slice(0, 2)] : [])));

test("Standard-Slotzahl: ohne CPU-Grenze ein Slot, mit CPU-Grenze so viele, wie Kerne dafür reichen", () => {
  assert.equal(defaultVerifySlots(8), 1);
  assert.equal(defaultVerifySlots(8, 1), 8);
  assert.equal(defaultVerifySlots(8, 1.5), 5);
  assert.equal(defaultVerifySlots(8, 3), 2);
  assert.equal(defaultVerifySlots(2, 4), 1, "nie weniger als ein Slot");
});

test("loadConfig: ungültiges maxParallelVerify wird geloggt und durch den Standard ersetzt", (t) => {
  for (const bad of ["", -1, 0, 1.5, "viel", null, true]) {
    const file = join(tmp(), "config.json");
    writeFileSync(file, JSON.stringify({ repos: [], maxParallelVerify: bad }));
    const logged: string[] = [];
    const m = t.mock.method(console, "log", (line: string) => { logged.push(line); });
    const c = loadConfig(file);
    m.mock.restore();
    assert.equal(c.maxParallelVerify, undefined, `Wert ${JSON.stringify(bad)}`);
    assert.ok(logged.some((l) => l.includes("config:invalid") && l.includes("maxParallelVerify")), `Wert ${JSON.stringify(bad)}`);
  }
  const file = join(tmp(), "config.json");
  writeFileSync(file, JSON.stringify({ repos: [], maxParallelVerify: "3" }));
  assert.equal(loadConfig(file).maxParallelVerify, 3);
});

test("Jeder Job-Container bekommt den gemeinsamen Slot-Ordner, die Slotzahl und die Kerne des Hosts", async () => {
  openIssues = [newIssue(7), newIssue(8)];
  calls.length = 0;
  const config = cfg({ repos: ["a/b"], maxParallel: 2, maxParallelVerify: 1 });
  await tick(config);
  const starts = agentStarts();
  assert.equal(starts.length, 2);
  const slotDir = join(config.dataDir, "verify-slots");
  assert.ok(statSync(slotDir).isDirectory());
  for (const s of starts) {
    assert.ok(s.includes(`${slotDir}:/verify-slots`), s.join(" "));
    const env = envOf(s);
    assert.equal(env.FACTORY_VERIFY_SLOTS_DIR, "/verify-slots");
    assert.equal(env.FACTORY_VERIFY_SLOTS, "1");
    assert.match(env.FACTORY_HOST_CPUS, /^[1-9]\d*$/);
  }
});

test("Ohne maxParallelVerify gilt der vom Rechner abgeleitete Standard", async () => {
  openIssues = [newIssue(7)];
  calls.length = 0;
  await tick(cfg({ repos: ["a/b"], containerCpus: 1 }));
  const env = envOf(agentStarts()[0]);
  assert.equal(env.FACTORY_VERIFY_SLOTS, String(defaultVerifySlots(Number(env.FACTORY_HOST_CPUS), 1)));
});
