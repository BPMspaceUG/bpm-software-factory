// Tests für die Statusseite des Runners (SF-1.1, SF-1.2). Ohne Docker und GitHub.
// Ausführen: node --test runner/status.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  boardUrl, createJobSource, createOwnerType, DEFAULT_STATUS_PORT, inspectFactoryContainers, jobRows, readTail, RECENT_MAX_ROWS, recentRuns, renderStatusPage, STATUS_REFRESH_SECONDS, startStatusServer, statusPort,
} from "./status.ts";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const box = (name: string, labels: Record<string, string>, running = true, startedAt = "2026-12-11T11:00:00Z") =>
  ({ Name: `/${name}`, Config: { Labels: labels }, State: { Running: running, StartedAt: startedAt } });
const job = (repo: string, issue: number, phase = "build", mode = "new", startedAt?: string) =>
  box(`sf-${issue}`, { "software-factory": "1", "sf.repo": repo, "sf.issue": String(issue), "sf.phase": phase, "sf.mode": mode }, true, startedAt);

test("Statusseite: nur laufende Factory-Jobs, ohne Caddy, Vorschau und Verbesserungs-Lauf (AK-5)", () => {
  const rows = jobRows([
    job("acme/shop", 12, "check", "new", "2026-12-11T11:55:00Z"),
    box("sf-caddy", {}),
    box("sf-preview-acme-shop-9", { "sf.preview": "1", "sf.repo": "acme/shop", "sf.issue": "9" }),
    box("sf-improve", { "sf.improve": "1" }),
    box("sf-preview-doppelt", { "software-factory": "1", "sf.preview": "1", "sf.repo": "acme/shop", "sf.issue": "8" }),
    box("sf-x-3", { "software-factory": "1", "sf.repo": "acme/shop", "sf.issue": "3" }, false),
    job("acme/blog", 4, "accept", "rework", "2026-12-11T10:30:00Z"),
  ], NOW);
  assert.deepEqual(rows, [
    { repo: "acme/shop", issue: "12", issueUrl: "https://github.com/acme/shop/issues/12", phase: "check", mode: "new", runtime: "5 min" },
    { repo: "acme/blog", issue: "4", issueUrl: "https://github.com/acme/blog/issues/4", phase: "accept", mode: "rework", runtime: "1 h 30 min" },
  ]);
});

test("Board-Link aus project.owner/project.number, ohne project kein Link (AK-3)", () => {
  assert.equal(boardUrl({ owner: "BPMspaceUG", number: 3 }, "Organization"), "https://github.com/orgs/BPMspaceUG/projects/3");
  assert.equal(boardUrl({ owner: "alex", number: 12 }, "User"), "https://github.com/users/alex/projects/12");
  assert.equal(boardUrl({ owner: "BPMspaceUG", number: 3 }), "https://github.com/orgs/BPMspaceUG/projects/3");
  assert.equal(boardUrl(undefined), null);
});

test("Board-Besitzer: Typ wird unabhängig vom Board ermittelt, Fehlschlag wird später erneut versucht", async () => {
  const answers: (() => Promise<string>)[] = [
    async () => { throw new Error("gh: Netzwerk"); },
    async () => "Unsinn\n",
    async () => "User\n",
  ];
  const asked: string[] = [];
  const logs: string[] = [];
  const owner = createOwnerType((o) => { asked.push(o); return answers[asked.length - 1](); }, (event) => logs.push(event));
  assert.equal(owner.current("alex"), undefined);

  await owner.resolve("alex");
  assert.equal(owner.current("alex"), undefined);
  await owner.resolve("alex");
  assert.equal(owner.current("alex"), undefined);
  await owner.resolve("alex");
  assert.equal(owner.current("alex"), "User");
  assert.equal(boardUrl({ owner: "alex", number: 12 }, owner.current("alex")), "https://github.com/users/alex/projects/12");

  await owner.resolve("alex"); // bekannt: kein weiterer Aufruf
  assert.deepEqual(asked, ["alex", "alex", "alex"]);
  assert.deepEqual(logs, ["status:owner-type-error", "status:owner-type-error"]);
});

test("Board-Besitzer: Organisation ergibt /orgs/-Link, gleichzeitige Aufrufe fragen nur einmal, neuer Besitzer wird neu gefragt", async () => {
  const asked: string[] = [];
  const owner = createOwnerType(async (o) => { asked.push(o); return o === "alex" ? "User" : "Organization"; }, () => {});
  await Promise.all([owner.resolve("BPMspaceUG"), owner.resolve("BPMspaceUG")]);
  assert.deepEqual(asked, ["BPMspaceUG"]);
  assert.equal(owner.current("BPMspaceUG"), "Organization");
  assert.equal(boardUrl({ owner: "BPMspaceUG", number: 3 }, owner.current("BPMspaceUG")), "https://github.com/orgs/BPMspaceUG/projects/3");

  assert.equal(owner.current("alex"), undefined); // Besitzer in der Config geändert
  await owner.resolve("alex");
  assert.equal(owner.current("alex"), "User");
  await owner.resolve(undefined); // ohne Board nichts zu tun
  assert.deepEqual(asked, ["BPMspaceUG", "alex"]);
});

test("Auto-Refresh höchstens alle 15 Sekunden (AK-2)", () => {
  assert.ok(STATUS_REFRESH_SECONDS > 0 && STATUS_REFRESH_SECONDS <= 15);
});

test("Status-Port: Standard außerhalb der Vorschau-Ports, Config-Wert gewinnt", () => {
  assert.equal(DEFAULT_STATUS_PORT, 3900);
  for (let slot = 1; slot <= 100; slot++) assert.notEqual(DEFAULT_STATUS_PORT, 4000 + slot);
  assert.equal(statusPort({}), 3900);
  assert.equal(statusPort({ statusPort: 8123 }), 8123);
});

const page = (extra: Partial<Parameters<typeof renderStatusPage>[0]> = {}) =>
  renderStatusPage({ jobs: [], board: null, updatedAt: NOW, stale: false, recent: [], ...extra });

test("Seite: laufender Job mit Repo, verlinktem Issue, Phase, Modus und Laufzeit, dazu Meta-Refresh", () => {
  const html = page({ jobs: jobRows([job("acme/shop", 12, "build", "retry", "2026-12-11T11:48:00Z")], NOW) });
  assert.match(html, new RegExp(`<meta http-equiv="refresh" content="${STATUS_REFRESH_SECONDS}">`));
  assert.match(html, /<td>acme\/shop<\/td>/);
  assert.match(html, /<a href="https:\/\/github.com\/acme\/shop\/issues\/12">#12<\/a>/);
  assert.match(html, /<td>build<\/td>/);
  assert.match(html, /<td>retry<\/td>/);
  assert.match(html, /<td>12 min<\/td>/);
  assert.doesNotMatch(html, /nicht aktuell/);
});

test("Seite: ohne laufende Jobs Hinweis statt Tabelle (EC-1)", () => {
  const html = page();
  assert.match(html, /keine laufenden Jobs/i);
  assert.doesNotMatch(html, /<td>/);
});

test("Seite: Board-Link nur, wenn ein Board konfiguriert ist (AK-3)", () => {
  assert.match(page({ board: "https://github.com/orgs/acme/projects/3" }), /<a href="https:\/\/github.com\/orgs\/acme\/projects\/3">/);
  assert.doesNotMatch(page(), /projects\//);
});

test("Seite: Label-Werte werden HTML-escaped", () => {
  const evil = box("sf-evil", {
    "software-factory": "1", "sf.repo": `<script>alert("r")</script>`, "sf.issue": `1"><img src=x onerror=alert(1)>`,
    "sf.phase": "<b>build</b>", "sf.mode": "a&b'c",
  });
  const html = page({ jobs: jobRows([evil], NOW) });
  assert.doesNotMatch(html, /<script>|<img|<b>/);
  assert.match(html, /&lt;script&gt;alert\(&quot;r&quot;\)&lt;\/script&gt;/);
  assert.match(html, /1&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /a&amp;b&#39;c/);
});

test("Docker-Fehler oder Zeitüberschreitung: letzter erfolgreicher Stand bleibt, als veraltet markiert (EC-2)", async () => {
  let answer: () => Promise<any[]> = async () => [job("acme/shop", 12)];
  let now = NOW;
  const source = createJobSource({ inspect: () => answer(), timeoutMs: 30, now: () => now });

  const fresh = await source();
  assert.equal(fresh.stale, false);
  assert.equal(fresh.updatedAt, NOW);
  assert.equal(fresh.jobs.length, 1);

  now = NOW + 60_000;
  answer = async () => { throw new Error("Cannot connect to the Docker daemon"); };
  const failed = await source();
  assert.equal(failed.stale, true);
  assert.equal(failed.updatedAt, NOW);
  assert.deepEqual(failed.jobs, fresh.jobs);

  answer = () => new Promise(() => {}); // Docker hängt
  const hung = await source();
  assert.equal(hung.stale, true);
  assert.deepEqual(hung.jobs, fresh.jobs);
  assert.match(page(hung), /<td>acme\/shop<\/td>/);
  assert.match(page(hung), /nicht aktuell/);
});

/** Docker-Attrappe für ps/inspect: `gone` sind Container, die zwischen ps und inspect verschwunden sind. */
const fakeDocker = (ids: string[], gone: string[] = [], daemonDown = false) => async (args: string[]) => {
  if (daemonDown) throw new Error("docker ps: Cannot connect to the Docker daemon");
  if (args[0] === "ps") return ids.map((id) => id + "\n").join("");
  if (args[0] === "inspect") {
    const id = args.at(-1)!;
    if (gone.includes(id)) throw new Error(`docker inspect ${id}: Error: No such object: ${id}`);
    return JSON.stringify([job("acme/shop", Number(id))]);
  }
  throw new Error("unerwartet");
};

test("Container-Abfrage: ein zwischen ps und inspect beendeter Job fehlt einfach, die übrigen bleiben aktuell", async () => {
  const containers = await inspectFactoryContainers(fakeDocker(["11", "12", "13"], ["12"]));
  assert.deepEqual(jobRows(containers, NOW).map((r) => r.issue), ["11", "13"]);
  const source = createJobSource({ inspect: () => inspectFactoryContainers(fakeDocker(["11", "12"], ["11", "12"])), now: () => NOW });
  assert.deepEqual(await source(), { jobs: [], updatedAt: NOW, stale: false });
});

test("Container-Abfrage: ist Docker nicht erreichbar oder scheitert inspect anders, gilt der Stand als veraltet", async () => {
  await assert.rejects(inspectFactoryContainers(fakeDocker(["11"], [], true)));
  const broken = async (args: string[]) => {
    if (args[0] === "ps") return "11\n";
    throw new Error("docker inspect 11: Cannot connect to the Docker daemon");
  };
  await assert.rejects(inspectFactoryContainers(broken));
  assert.deepEqual(await inspectFactoryContainers(fakeDocker([])), []);
});

test("Docker-Fehler ohne früheren Stand: leere Liste, kein Absturz", async () => {
  const source = createJobSource({ inspect: async () => { throw new Error("kaputt"); }, timeoutMs: 30, now: () => NOW });
  const view = await source();
  assert.deepEqual(view, { jobs: [], updatedAt: null, stale: true });
  assert.match(page(view), /keine laufenden Jobs/i);
});

test("Server: liefert die Seite nur auf 127.0.0.1, ein belegter Port wird geloggt statt zu werfen", async () => {
  const logs: { event: string; data: any }[] = [];
  const log = (event: string, data: any = {}) => logs.push({ event, data });
  const server = startStatusServer({ port: 0, render: async () => "<p>hallo</p>", log });
  await once(server, "listening");
  const addr = server.address() as AddressInfo;
  try {
    assert.equal(addr.address, "127.0.0.1");
    const res = await fetch(`http://127.0.0.1:${addr.port}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
    assert.equal(await res.text(), "<p>hallo</p>");

    const second = startStatusServer({ port: addr.port, render: async () => "", log });
    await once(second, "error").catch(() => {});
    await new Promise((r) => setImmediate(r));
    assert.ok(logs.some((l) => l.event === "status:error"), JSON.stringify(logs));
  } finally {
    server.close();
  }
});

test("Server: Fehler beim Erzeugen der Seite ergibt 500, der Server läuft weiter", async () => {
  let fail = true;
  const server = startStatusServer({ port: 0, render: async () => { if (fail) throw new Error("x"); return "ok"; }, log: () => {} });
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  try {
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 500);
    fail = false;
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "ok");
  } finally {
    server.close();
  }
});

test("Seite: veralteter Stand zeigt einen Hinweis", () => {
  assert.match(page({ stale: true }), /nicht aktuell/);
});

// --- SF-1.2: Kürzlich beendet (metrics.jsonl) ---

const metric = (t: string, extra: Record<string, unknown> = {}) => JSON.stringify({
  t, repo: "acme/shop", issue: 12, phase: "build", mode: "new", status: "accepting", exitCode: 0, seconds: 754, ...extra,
});

test("Kürzlich beendet: Einträge der letzten 24 h, neueste zuerst, ältere fallen weg (AK-1, AK-2)", () => {
  const text = [
    metric("2026-12-10T11:59:00Z", { issue: 1 }), // älter als 24 h
    metric("2026-12-11T09:00:00Z", { issue: 2, phase: "check", mode: "retry", status: "approved", seconds: 42 }),
    metric("2026-12-11T11:30:00Z", { issue: 3, repo: "acme/blog", phase: "accept", mode: "rework", status: "review", seconds: 5400 }),
    metric("2026-12-10T12:30:00Z", { issue: 4 }), // gerade noch innerhalb
  ].join("\n") + "\n";
  assert.deepEqual(recentRuns(text, NOW), [
    { repo: "acme/blog", issue: "3", issueUrl: "https://github.com/acme/blog/issues/3", phase: "accept", mode: "rework", status: "review", duration: "1 h 30 min", endedAt: "2026-12-11 11:30 UTC" },
    { repo: "acme/shop", issue: "2", issueUrl: "https://github.com/acme/shop/issues/2", phase: "check", mode: "retry", status: "approved", duration: "unter 1 min", endedAt: "2026-12-11 09:00 UTC" },
    { repo: "acme/shop", issue: "4", issueUrl: "https://github.com/acme/shop/issues/4", phase: "build", mode: "new", status: "accepting", duration: "12 min", endedAt: "2026-12-10 12:30 UTC" },
  ]);
});

test("Kürzlich beendet: leere Datei, kaputte und unvollständige Zeilen ergeben keine Fehler (AK-3, EC-1)", () => {
  assert.deepEqual(recentRuns("", NOW), []);
  const text = [
    "{kaputt",
    "null",
    "42",
    JSON.stringify({ repo: "acme/shop", issue: 5 }), // ohne Zeitpunkt
    JSON.stringify({ t: "kein Datum", repo: "acme/shop" }),
    JSON.stringify({ t: "2026-12-11T10:00:00Z", issue: 6 }), // ohne Repo
    metric("2026-12-11T11:00:00Z", { issue: 7, mode: undefined, seconds: null }),
    '{"t":"2026-12-11T11:5', // abgeschnittene letzte Zeile
  ].join("\n");
  assert.deepEqual(recentRuns(text, NOW), [
    { repo: "acme/shop", issue: "7", issueUrl: "https://github.com/acme/shop/issues/7", phase: "build", mode: "–", status: "accepting", duration: "–", endedAt: "2026-12-11 11:00 UTC" },
  ]);
});

test("Kürzlich beendet: höchstens RECENT_MAX_ROWS Einträge (AK-4)", () => {
  const lines = Array.from({ length: RECENT_MAX_ROWS + 50 }, (_, i) => metric(new Date(NOW - (i + 1) * 1000).toISOString(), { issue: i + 1 }));
  const rows = recentRuns(lines.join("\n"), NOW);
  assert.equal(rows.length, RECENT_MAX_ROWS);
  assert.equal(rows[0].issue, "1");
});

test("Seite: Abschnitt „Kürzlich beendet“ mit Repo, verlinktem Issue, Phase, Modus, Ergebnis, Dauer und Ende (AK-1)", () => {
  const recent = recentRuns(metric("2026-12-11T11:30:00Z", { phase: "accept", mode: "rework", status: "review", seconds: 5400 }), NOW);
  const html = page({ jobs: jobRows([job("acme/shop", 12)], NOW), recent });
  assert.match(html, /<h2>Kürzlich beendet<\/h2>/);
  const section = html.slice(html.indexOf("Kürzlich beendet"));
  assert.match(section, /<a href="https:\/\/github.com\/acme\/shop\/issues\/12">#12<\/a>/);
  for (const cell of ["acme/shop", "accept", "rework", "review", "1 h 30 min", "2026-12-11 11:30 UTC"]) {
    assert.ok(section.includes(`<td>${cell}</td>`), cell);
  }
  assert.ok(html.indexOf("Laufende Jobs") < html.indexOf("Kürzlich beendet"));
  assert.match(html.slice(0, html.indexOf("Kürzlich beendet")), /issues\/12/); // läuft gerade, zusätzlich oben
});

test("Seite: ohne beendete Läufe leere Liste mit Hinweis (EC-1)", () => {
  assert.match(page(), /<h2>Kürzlich beendet<\/h2>\n<p class="empty">Keine beendeten Läufe in den letzten 24 Stunden.<\/p>/);
  assert.match(page({ recent: [] }), /Keine beendeten Läufe/);
});

test("Seite: Werte aus metrics.jsonl werden HTML-escaped (AK-5)", () => {
  const recent = recentRuns(metric("2026-12-11T11:30:00Z", {
    repo: `<script>x</script>`, issue: `1"><img src=x>`, phase: "<b>p</b>", mode: "a&b", status: `'"`,
  }), NOW);
  const html = page({ recent });
  assert.doesNotMatch(html, /<script>|<img|<b>/);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(html, /#1&quot;&gt;&lt;img src=x&gt;/);
  assert.match(html, /a&amp;b/);
  assert.match(html, /<td>&#39;&quot;<\/td>/);
});

test("readTail: fehlende Datei ergibt leeren Text, große Datei wird nur am Ende gelesen, ohne angeschnittene Zeile (AK-3, AK-4)", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-status-"));
  try {
    assert.equal(readTail(join(dir, "fehlt.jsonl"), 1000), "");
    const file = join(dir, "metrics.jsonl");
    writeFileSync(file, "");
    assert.equal(readTail(file, 1000), "");
    const lines = Array.from({ length: 1000 }, (_, i) => metric("2026-12-11T11:00:00Z", { issue: i + 1 }));
    writeFileSync(file, lines.join("\n") + "\n");
    const tail = readTail(file, 2000);
    assert.ok(tail.length <= 2000);
    const got = tail.split("\n").filter(Boolean);
    assert.ok(got.length > 0);
    for (const l of got) JSON.parse(l); // keine halbe erste Zeile
    assert.equal(JSON.parse(got.at(-1)!).issue, 1000);
    assert.equal(readTail(file, 10_000_000), lines.join("\n") + "\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Laufende Jobs: fehlende Phase oder fehlender Modus zeigt „–“ statt eines erfundenen Werts", () => {
  const rows = jobRows([box("sf-alt-5", { "software-factory": "1", "sf.repo": "acme/shop", "sf.issue": "5" })], NOW);
  assert.equal(rows[0].phase, "–");
  assert.equal(rows[0].mode, "–");
});

test("Kürzlich beendet: Einträge mehr als 5 min in der Zukunft fallen weg, kleine Uhrabweichung bleibt", () => {
  const text = [
    metric("2026-12-11T12:04:00Z", { issue: 1 }), // 4 min voraus: Uhrabweichung, bleibt
    metric("2026-12-11T12:06:00Z", { issue: 2 }), // 6 min voraus: fällt weg
    metric("2027-01-01T00:00:00Z", { issue: 3 }), // weit in der Zukunft: fällt weg
  ].join("\n");
  assert.deepEqual(recentRuns(text, NOW).map((r) => r.issue), ["1"]);
});
