// Tests für den Tailscale-Sidecar der Statusseite (SF-1.3). Ohne Docker und Tailnet.
// Ausführen: node --test runner/sidecar.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";

import { createSidecar, DEFAULT_STATUS_HOST, retireTailscaleNode, serveConfig, sidecarRunArgs, startTailscaleNode, statusHost, tailscaleNodeRunArgs } from "./sidecar.ts";

test("Serve-Konfiguration: Port 80 im Tailnet geht an den lokalen Statusserver, kein Funnel", () => {
  assert.deepEqual(serveConfig(3900), { TCP: { "80": { TCPForward: "127.0.0.1:3900" } } });
  assert.deepEqual(serveConfig(4711), { TCP: { "80": { TCPForward: "127.0.0.1:4711" } } });
  assert.equal(JSON.stringify(serveConfig(3900)).includes("Funnel"), false);
});

test("statusHost: Standard bpm-software-factory, sonst Wert aus der Config", () => {
  assert.equal(DEFAULT_STATUS_HOST, "bpm-software-factory");
  assert.equal(statusHost({}), "bpm-software-factory");
  assert.equal(statusHost({ statusHost: "factory-2" }), "factory-2");
});

test("Container-Argumente: Hostname, persistenter State, Serve-Konfiguration, Auth-Key nur per Namen", () => {
  const args = sidecarRunArgs({ host: "factory-2", serveFile: "/etc/software-factory/status-serve.json" });
  const envs = args.flatMap((a, i) => (args[i - 1] === "-e" ? [a] : []));
  const mounts = args.flatMap((a, i) => (args[i - 1] === "-v" ? [a] : []));
  assert.deepEqual(args.slice(0, 2), ["run", "-d"]);
  assert.ok(args.includes("--restart") && args[args.indexOf("--restart") + 1] === "unless-stopped");
  assert.equal(args[args.indexOf("--network") + 1], "host");
  assert.ok(envs.includes("TS_HOSTNAME=factory-2"));
  assert.ok(envs.includes("TS_USERSPACE=true"));
  assert.ok(envs.includes("TS_STATE_DIR=/var/lib/tailscale"));
  assert.ok(envs.includes("TS_SERVE_CONFIG=/config/serve.json"));
  assert.ok(envs.includes("TS_TAILSCALED_EXTRA_ARGS=--port=0"));
  // Der Key steht nie in den Argumenten: docker nimmt den Wert aus der Umgebung des Runners
  assert.ok(envs.includes("TS_AUTHKEY"));
  assert.equal(args.some((a) => a.startsWith("TS_AUTHKEY=")), false);
  assert.deepEqual(mounts.sort(), ["/etc/software-factory/status-serve.json:/config/serve.json:ro", "sf-status-ts-state:/var/lib/tailscale"]);
  assert.equal(args.at(-1), "tailscale/tailscale:stable");
});

test("Container-Argumente: kein Docker-Socket, kein Job-Label, keine Rechte-Erweiterung", () => {
  const args = sidecarRunArgs({ host: "bpm-software-factory", serveFile: "/x.json" }).join(" ");
  assert.equal(args.includes("docker.sock"), false);
  assert.equal(args.includes("software-factory=1"), false);
  assert.equal(args.includes("--label"), false);
  assert.equal(/--privileged|--cap-add|\/dev\/net\/tun/.test(args), false);
});

/** Docker-Attrappe: merkt sich Aufrufe, `ps` meldet den Sidecar als laufend, solange er gestartet und nicht entfernt wurde. */
function fakeHost(env: Record<string, string | undefined> = { TS_AUTHKEY: "tskey-auth-geheim" }) {
  const calls: string[][] = [];
  const files = new Map<string, string>();
  const logs: { event: string; data: Record<string, unknown> }[] = [];
  let running = false;
  let failure: string | null = null;
  const docker = async (args: string[]) => {
    calls.push(args);
    if (failure) throw new Error(failure);
    if (args[0] === "ps") return running ? "sf-status-ts\n" : "";
    if (args[0] === "rm") running = false;
    if (args[0] === "run") running = true;
    return "";
  };
  const sidecar = createSidecar({
    docker, env, serveFile: "/etc/software-factory/status-serve.json",
    writeFile: (path, content) => { files.set(path, content); },
    log: (event, data = {}) => { logs.push({ event, data }); },
  });
  return { sidecar, calls, files, logs, stop: () => { running = false; }, fail: (msg: string | null) => { failure = msg; } };
}
const runs = (calls: string[][]) => calls.filter((c) => c[0] === "run");

test("Ohne TS_AUTHKEY: kein Container, nur ein Log-Hinweis (einmal), kein Fehler", async () => {
  const h = fakeHost({});
  await h.sidecar.ensure({});
  await h.sidecar.ensure({});
  assert.deepEqual(h.calls, []);
  assert.equal(h.logs.length, 1);
  assert.equal(h.logs[0].event, "status:tailscale-skipped");
  assert.match(String(h.logs[0].data.hint), /TS_AUTHKEY/);
});

test("Mit TS_AUTHKEY: schreibt Serve-Konfiguration und startet den Sidecar, Key nie in Argumenten oder Log", async () => {
  const h = fakeHost();
  await h.sidecar.ensure({ statusPort: 3911, statusHost: "factory-2" });
  assert.deepEqual(JSON.parse(h.files.get("/etc/software-factory/status-serve.json")!), { TCP: { "80": { TCPForward: "127.0.0.1:3911" } } });
  assert.equal(runs(h.calls).length, 1);
  assert.ok(runs(h.calls)[0].includes("TS_HOSTNAME=factory-2"));
  assert.equal(JSON.stringify([h.calls, h.logs]).includes("tskey-auth-geheim"), false);
});

test("Läuft der Sidecar mit gleicher Konfiguration, bleibt er stehen; abgestürzt oder geändert → neu aufsetzen", async () => {
  const h = fakeHost();
  await h.sidecar.ensure({});
  await h.sidecar.ensure({});
  assert.equal(runs(h.calls).length, 1);

  h.stop();
  await h.sidecar.ensure({});
  assert.equal(runs(h.calls).length, 2);

  await h.sidecar.ensure({ statusHost: "factory-2" });
  assert.equal(runs(h.calls).length, 3);
  assert.ok(runs(h.calls)[2].includes("TS_HOSTNAME=factory-2"));

  await h.sidecar.ensure({ statusHost: "factory-2", statusPort: 3999 });
  assert.equal(runs(h.calls).length, 4);
  // vor jedem Start wird ein alter Container entfernt
  const before = h.calls[h.calls.indexOf(runs(h.calls)[3]) - 1];
  assert.deepEqual(before, ["rm", "-f", "sf-status-ts"]);
});

test("Dauerhafter Fehler: einmal pro Meldung geloggt, nie geworfen; Erholung wird geloggt", async () => {
  const h = fakeHost();
  h.fail("docker ps: Cannot connect to the Docker daemon");
  for (let i = 0; i < 5; i++) await h.sidecar.ensure({});
  h.fail("docker run: image pull failed");
  await h.sidecar.ensure({});
  await h.sidecar.ensure({});
  h.fail(null);
  await h.sidecar.ensure({});
  await h.sidecar.ensure({});
  assert.deepEqual(h.logs.map((l) => [l.event, l.data.error]), [
    ["status:tailscale-error", "Error: docker ps: Cannot connect to the Docker daemon"],
    ["status:tailscale-error", "Error: docker run: image pull failed"],
    ["status:tailscale-started", undefined],
    ["status:tailscale-recovered", undefined],
  ]);
});

// Verallgemeinerter Tailscale-Node (#73): ein zweiter, frei benannter Node, z. B. für eine Vorschau
const previewNode = {
  name: "sf-preview-acme-shop-12", host: "acme-shop-12-preview", stateVolume: "sf-preview-acme-shop-12-ts-state",
  serveFile: "/var/lib/software-factory/previews/acme-shop-12/serve.json",
  labels: { "software-factory.preview": "acme/shop#12", "software-factory.kind": "preview" },
};

test("Zweiter Node: eigener Name, Hostname, State-Volume und Labels; Auth-Key nur per Namen", () => {
  const args = tailscaleNodeRunArgs(previewNode);
  const envs = args.flatMap((a, i) => (args[i - 1] === "-e" ? [a] : []));
  const mounts = args.flatMap((a, i) => (args[i - 1] === "-v" ? [a] : []));
  const labels = args.flatMap((a, i) => (args[i - 1] === "--label" ? [a] : []));
  assert.equal(args[args.indexOf("--name") + 1], "sf-preview-acme-shop-12");
  assert.ok(envs.includes("TS_HOSTNAME=acme-shop-12-preview"));
  assert.ok(envs.includes("TS_AUTHKEY"));
  assert.equal(args.some((a) => a.startsWith("TS_AUTHKEY=")), false);
  assert.deepEqual(mounts.sort(), [
    "/var/lib/software-factory/previews/acme-shop-12/serve.json:/config/serve.json:ro",
    "sf-preview-acme-shop-12-ts-state:/var/lib/tailscale",
  ]);
  assert.deepEqual(labels.sort(), ["software-factory.kind=preview", "software-factory.preview=acme/shop#12"]);
  assert.equal(args.join(" ").includes("sf-status-ts"), false);
  assert.equal(args.at(-1), "tailscale/tailscale:stable");
});

test("Statusseiten-Argumente sind genau die eines Nodes mit festen Statusseiten-Werten", () => {
  assert.deepEqual(
    sidecarRunArgs({ host: "factory-2", serveFile: "/s.json" }),
    tailscaleNodeRunArgs({ name: "sf-status-ts", host: "factory-2", stateVolume: "sf-status-ts-state", serveFile: "/s.json" }),
  );
});

test("Node starten: Serve-Datei für Port 80 → lokaler Port, alter Container weg, dann docker run", async () => {
  const calls: string[][] = [];
  const files = new Map<string, string>();
  const docker = async (args: string[]) => { calls.push(args); return ""; };
  await startTailscaleNode({ docker, writeFile: (p, c) => { files.set(p, c); } }, { ...previewNode, port: 4001 });
  assert.deepEqual(JSON.parse(files.get(previewNode.serveFile)!), { TCP: { "80": { TCPForward: "127.0.0.1:4001" } } });
  assert.deepEqual(calls[0], ["rm", "-f", "sf-preview-acme-shop-12"]);
  assert.deepEqual(calls[1], tailscaleNodeRunArgs(previewNode));
  assert.equal(calls.length, 2);
});

test("Node starten: ein fehlschlagendes rm (kein alter Container) hält den Start nicht auf", async () => {
  const calls: string[][] = [];
  const docker = async (args: string[]) => { calls.push(args); if (args[0] === "rm") throw new Error("No such container"); return ""; };
  await startTailscaleNode({ docker, writeFile: () => {} }, { ...previewNode, port: 4002 });
  assert.equal(calls.filter((c) => c[0] === "run").length, 1);
});

test("Node abmelden (#75): logout, dann Container, dann State-Volume; Statusseiten-Sidecar wird verweigert", async () => {
  const calls: string[][] = [];
  const errors: unknown[] = [];
  const docker = async (args: string[]) => { calls.push(args); if (args[0] === "exec") throw new Error("not running"); return ""; };
  await retireTailscaleNode({ docker, onLogoutError: (e) => errors.push(e) }, previewNode);
  assert.deepEqual(calls, [
    ["exec", "sf-preview-acme-shop-12", "tailscale", "logout"],
    ["rm", "-f", "sf-preview-acme-shop-12"],
    ["volume", "rm", "sf-preview-acme-shop-12-ts-state"],
  ]);
  assert.equal(errors.length, 1);

  calls.length = 0;
  await assert.rejects(retireTailscaleNode({ docker }, { name: "sf-status-ts", stateVolume: "sf-status-ts-state" }));
  assert.deepEqual(calls, []);
});

test("Node abmelden: Fehler beim Volume-Löschen werden gemeldet, nur \"no such volume\" nicht", async () => {
  for (const [msg, reported] of [["Error: No such volume: x", 0], ["Error: volume is in use", 1]] as const) {
    const errors: unknown[] = [];
    const docker = async (args: string[]) => { if (args[0] === "volume") throw new Error(msg); return ""; };
    await retireTailscaleNode({ docker, onVolumeError: (e) => errors.push(e) }, previewNode);
    assert.equal(errors.length, reported, msg);
  }
});
