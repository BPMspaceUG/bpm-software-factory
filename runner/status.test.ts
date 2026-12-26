// Tests für die Statusseite des Runners (SF-1.1, SF-1.2). Ohne Docker und GitHub.
// Ausführen: node --test runner/status.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  boardUrl, ORGAS, ORGA_KEYS, orgaOf, orgaRows, repoLabel, createJobSource, formatRuntime, readDevLinks, createPrSource, fetchOpenPrs, langFromUrl, parseLang, orgaFilterFromUrl, parseOrgaFilter, readBuildInfo, t, TRANSLATIONS, createOwnerType, DEFAULT_STATUS_PORT, inspectFactoryContainers, jobRows, readTail, RECENT_MAX_ROWS, recentRuns, renderStatusPage, STATUS_REFRESH_SECONDS, startStatusServer, statusPort, createRunnerSource, fetchOrgRunner, RunnerNotFoundError,
} from "./status.ts";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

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
    { repo: "acme/shop", issue: "12", issueUrl: "https://github.com/acme/shop/issues/12", phase: "check", mode: "new", runtimeMs: 5 * 60_000 },
    { repo: "acme/blog", issue: "4", issueUrl: "https://github.com/acme/blog/issues/4", phase: "accept", mode: "rework", runtimeMs: 90 * 60_000 },
  ]);
});

test("Laufzeit: kurz und lesbar in der Sprache der Seite, EN hängt nie an deutschem Text", () => {
  assert.equal(formatRuntime(30_000, "de"), "unter 1 min");
  assert.equal(formatRuntime(30_000, "en"), "under 1 min");
  assert.equal(formatRuntime(Number.NaN, "en"), "under 1 min");
  assert.equal(formatRuntime(5 * 60_000, "de"), "5 min");
  assert.equal(formatRuntime(90 * 60_000, "en"), "1 h 30 min");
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

test("Auto-Refresh alle 30 Sekunden (SF-11 löst die alte 15-s-Grenze aus SF-1 AK-2 ab)", () => {
  assert.equal(STATUS_REFRESH_SECONDS, 30);
});

test("Status-Port: Standard außerhalb der Vorschau-Ports, Config-Wert gewinnt", () => {
  assert.equal(DEFAULT_STATUS_PORT, 3900);
  for (let slot = 1; slot <= 100; slot++) assert.notEqual(DEFAULT_STATUS_PORT, 4000 + slot);
  assert.equal(statusPort({}), 3900);
  assert.equal(statusPort({ statusPort: 8123 }), 8123);
});

/** Seite ohne die festen BPM-Space-Logos aus Header und Footer, damit Escaping-Tests jedes andere <img> finden. */
const withoutLogo = (html: string) => html.replace(/<img src="https:\/\/www\.bpmspace\.com\/assets\/img\/bpmspace_weblogo\.png" alt="BPMspace">/g, "");
const page = (extra: Partial<Parameters<typeof renderStatusPage>[0]> = {}) =>
  renderStatusPage({ jobs: [], board: null, updatedAt: NOW, stale: false, recent: [], ...extra });

test("Seite: laufender Job mit Repo, verlinktem Issue, Phase, Modus und Laufzeit, dazu Meta-Refresh", () => {
  const html = page({ jobs: jobRows([job("acme/shop", 12, "build", "retry", "2026-12-11T11:48:00Z")], NOW) });
  assert.match(html, new RegExp(`<meta http-equiv="refresh" content="${STATUS_REFRESH_SECONDS}">`));
  assert.match(html, /<td>acme\/shop<\/td>/);
  assert.match(html, /<a href="https:\/\/github.com\/acme\/shop\/issues\/12"[^>]*>#12<\/a>/);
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
  assert.match(page({ board: "https://github.com/orgs/acme/projects/3" }), /<a href="https:\/\/github.com\/orgs\/acme\/projects\/3"[^>]*>/);
  assert.doesNotMatch(page(), /projects\//);
});

test("Seite: Label-Werte werden HTML-escaped", () => {
  const evil = box("sf-evil", {
    "software-factory": "1", "sf.repo": `<script>alert("r")</script>`, "sf.issue": `1"><img src=x onerror=alert(1)>`,
    "sf.phase": "<b>build</b>", "sf.mode": "a&b'c",
  });
  const html = page({ jobs: jobRows([evil], NOW) });
  assert.doesNotMatch(withoutLogo(html), /<script>|<img|<b>/);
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
    { repo: "acme/blog", issue: "3", issueUrl: "https://github.com/acme/blog/issues/3", phase: "accept", mode: "rework", status: "review", durationMs: 5_400_000, endedAt: "2026-12-11 11:30 UTC" },
    { repo: "acme/shop", issue: "2", issueUrl: "https://github.com/acme/shop/issues/2", phase: "check", mode: "retry", status: "approved", durationMs: 42_000, endedAt: "2026-12-11 09:00 UTC" },
    { repo: "acme/shop", issue: "4", issueUrl: "https://github.com/acme/shop/issues/4", phase: "build", mode: "new", status: "accepting", durationMs: 754_000, endedAt: "2026-12-10 12:30 UTC" },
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
    { repo: "acme/shop", issue: "7", issueUrl: "https://github.com/acme/shop/issues/7", phase: "build", mode: "–", status: "accepting", durationMs: null, endedAt: "2026-12-11 11:00 UTC" },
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
  assert.match(section, /<a href="https:\/\/github.com\/acme\/shop\/issues\/12"[^>]*>#12<\/a>/);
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
  assert.doesNotMatch(withoutLogo(html), /<script>|<img|<b>/);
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

// --- SF-7 (#28): Header/Footer nach Taildash-Vertrag, EN/DE, Build-Info ---

test("Sprache: Standard DE, ?lang=en ergibt EN, unbekannte oder fehlende Werte fallen ohne Fehler auf DE zurück", () => {
  assert.equal(parseLang(undefined), "de");
  assert.equal(parseLang("en"), "en");
  assert.equal(parseLang("EN"), "en");
  assert.equal(parseLang("de"), "de");
  for (const bad of ["fr", "", "<script>", null, 42, ["en"]]) assert.equal(parseLang(bad), "de", String(bad));
  assert.equal(langFromUrl("/"), "de");
  assert.equal(langFromUrl("/?lang=en"), "en");
  assert.equal(langFromUrl("/?x=1&lang=en"), "en");
  assert.equal(langFromUrl("/?lang=xx"), "de");
  assert.equal(langFromUrl(undefined), "de");
  assert.equal(langFromUrl("//%%%"), "de");
});

test("Übersetzung: t(lang, key) liefert den Text der Sprache, Platzhalter werden ersetzt, jede Sprache hat alle Schlüssel", () => {
  assert.equal(t("de", "jobs.title"), "Laufende Jobs");
  assert.equal(t("en", "jobs.title"), "Running jobs");
  assert.equal(t("en", "meta.updated", { at: "X" }), "Updated: X");
  assert.deepEqual(Object.keys(TRANSLATIONS.en).sort(), Object.keys(TRANSLATIONS.de).sort());
});

test("Seite: ohne Sprache deutsch, Header mit BPM-Space-Logo und EN/DE-Umschalter (DE aktiv)", () => {
  const html = page();
  assert.match(html, /<html lang="de">/);
  assert.match(html, /<header class="site-header">/);
  assert.match(html, /<img src="https:\/\/www\.bpmspace\.com\/assets\/img\/bpmspace_weblogo\.png" alt="BPMspace">/);
  assert.match(html, /<div class="langs" role="group"[^>]*>/);
  assert.match(html, /<a href="\?lang=en" lang="en" hreflang="en"[^>]*>EN<\/a>/);
  assert.match(html, /<a href="\?lang=de" lang="de" hreflang="de"[^>]*aria-current="true"[^>]*>DE<\/a>/);
});

test("Seite: mit EN sind alle festen Texte englisch, auch Job-Tabellen, Hinweise und Stand-Zeile", () => {
  const jobs = jobRows([job("acme/shop", 12, "build", "new", "2026-12-11T11:59:30Z")], NOW);
  const recent = recentRuns(metric("2026-12-11T11:30:00Z", { seconds: 10 }), NOW);
  const en = renderStatusPage({ jobs, board: "https://github.com/orgs/acme/projects/3", updatedAt: NOW, stale: true, recent }, { lang: "en" });
  assert.match(en, /<html lang="en">/);
  for (const text of ["<h2>Running jobs</h2>", "<h2>Recently finished</h2>", "<th>Mode</th>", "<th>Runtime</th>", "<th>Result</th>",
    "<th>Duration</th>", "<th>Ended</th>", "Open board", "out of date", "Updated: 2026-12-11 12:00:00 UTC",
    "<td>under 1 min</td>"]) assert.ok(en.includes(text), text);
  for (const de of ["Laufende", "Kürzlich", "Modus", "Laufzeit", "Ergebnis", "Dauer", "Zum Board", "nicht aktuell", "Stand:", "lädt", "unter 1 min", "unbekannt"]) {
    assert.ok(!en.includes(de), de);
  }
  assert.match(en, /<a href="\?lang=en"[^>]*aria-current="true"[^>]*>EN<\/a>/);
  const empty = renderStatusPage({ jobs: [], board: null, updatedAt: null, stale: false, recent: [] }, { lang: "en" });
  for (const text of ["No running jobs.", "No finished runs in the last 24 hours.", "not determined yet"]) assert.ok(empty.includes(text), text);
});

test("Seite: das automatische Neuladen behält die gewählte Sprache", () => {
  const view = { jobs: [], board: null, updatedAt: NOW, stale: false, recent: [] };
  assert.match(renderStatusPage(view, { lang: "en" }), new RegExp(`<meta http-equiv="refresh" content="${STATUS_REFRESH_SECONDS}; url=\\?lang=en">`));
  assert.match(renderStatusPage(view, { lang: "de" }), new RegExp(`<meta http-equiv="refresh" content="${STATUS_REFRESH_SECONDS}; url=\\?lang=de">`));
});

test("Server: übergibt die Sprache aus ?lang= an render, ungültige Werte ergeben DE", async () => {
  const server = startStatusServer({ port: 0, render: async (lang) => `lang=${lang}`, log: () => {} });
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  try {
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/?lang=en`)).text(), "lang=en");
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/?lang=xx`)).text(), "lang=de");
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "lang=de");
  } finally {
    server.close();
  }
});

const fakeGit = (answers: Record<string, string>) => (args: string[]) => {
  const key = args.join(" ");
  if (!(key in answers)) throw new Error(`unerwarteter git-Aufruf: ${key}`);
  return answers[key];
};

test("Build-Info: Version, Commit und Commit-Datum aus git, Build-Datum ist der Runner-Start", () => {
  const build = readBuildInfo(fakeGit({
    "describe --always": "v1.2-3-gabc1234\n", "rev-parse --short HEAD": "abc1234\n", "log -1 --format=%cI": "2026-12-12T08:15:00+01:00\n",
  }), NOW);
  assert.deepEqual(build, { version: "v1.2-3-gabc1234", sha: "abc1234", commitDate: "2026-12-12 07:15 UTC", buildDate: "2026-12-11 12:00 UTC" });
});

test("Build-Info: ohne git (oder mit leerer Ausgabe) unbekannt statt Fehler, im Footer „unbekannt“/„unknown“", () => {
  const build = readBuildInfo(() => { throw new Error("git: not found"); }, NOW);
  assert.deepEqual(build, { version: null, sha: null, commitDate: null, buildDate: "2026-12-11 12:00 UTC" });
  assert.equal(readBuildInfo(fakeGit({ "describe --always": "", "rev-parse --short HEAD": " \n", "log -1 --format=%cI": "kaputt" }), NOW).commitDate, null);
  const view = { jobs: [], board: null, updatedAt: NOW, stale: false, recent: [] };
  const footer = (html: string) => html.slice(html.indexOf(`<footer class="site-footer">`), html.indexOf("</footer>"));
  const de = footer(renderStatusPage(view, { lang: "de", build }));
  assert.match(de, /© BPMspace/);
  assert.match(de, /Version <code>unbekannt<\/code>/);
  assert.match(de, /Commit <code>unbekannt<\/code> vom unbekannt/);
  assert.match(de, /2026-12-11 12:00 UTC/);
  const en = footer(renderStatusPage(view, { lang: "en", build }));
  assert.match(en, /Version <code>unknown<\/code>/);
  assert.match(en, /Commit <code>unknown<\/code> from unknown/);
  assert.doesNotMatch(en, /unbekannt/);
  assert.match(en, /Built 2026-12-11 12:00 UTC/);
});

test("Footer: Copyright, Version, Commit, Commit-Datum und Build-Datum, alle Werte HTML-escaped", () => {
  const build = { version: `<script>v</script>`, sha: `a"b`, commitDate: "2026-12-12 07:15 UTC", buildDate: "2026-12-11 12:00 UTC" };
  const html = renderStatusPage({ jobs: [], board: null, updatedAt: NOW, stale: false, recent: [] }, { lang: "de", build });
  const footer = html.slice(html.indexOf(`<footer class="site-footer">`), html.indexOf("</footer>"));
  assert.match(footer, /<img src="https:\/\/www\.bpmspace\.com\/assets\/img\/bpmspace_weblogo\.png" alt="BPMspace">/);
  assert.match(footer, /Version <code>&lt;script&gt;v&lt;\/script&gt;<\/code>/);
  assert.match(footer, /Commit <code>a&quot;b<\/code> vom 2026-12-12 07:15 UTC/);
  assert.match(footer, /Gebaut 2026-12-11 12:00 UTC/);
  assert.doesNotMatch(withoutLogo(html), /<script>/);
});

// --- PR-Dashboard (SF-7, #29) ---

const NO_CHECKS = { total: 0, passed: 0, failed: 0, running: 0 };

const rawPr = (number: number, extra: Record<string, unknown> = {}) =>
  ({ number, title: `PR ${number}`, url: `https://github.com/acme/shop/pull/${number}`, isDraft: false, mergeable: "MERGEABLE", ...extra });

test("PR-Liste: gh pr list liefert Nummer, Titel, Link und genau einen Chip; Draft ist immer Entwurf", async () => {
  const calls: string[][] = [];
  const prs = await fetchOpenPrs(async (args) => {
    calls.push(args);
    return JSON.stringify([
      rawPr(1),
      rawPr(2, { mergeable: "CONFLICTING" }),
      rawPr(3, { mergeable: "UNKNOWN" }),
      rawPr(4, { isDraft: true, mergeable: "MERGEABLE" }),
      rawPr(5, { isDraft: true, mergeable: "CONFLICTING" }),
    ]);
  }, "acme/shop");
  assert.deepEqual(prs.map((p) => [p.number, p.state]), [[1, "ready"], [2, "conflict"], [3, "checking"], [4, "draft"], [5, "draft"]]);
  assert.deepEqual(prs[0], { number: 1, title: "PR 1", url: "https://github.com/acme/shop/pull/1", state: "ready", checks: NO_CHECKS });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 4), ["pr", "list", "--repo", "acme/shop"]);
  assert.ok(calls[0].includes("--json"));
  assert.ok(calls[0].includes("open"));
});

// Checks-Zusammenfassung (SF-7, #30): statusCheckRollup enthält CheckRun (status/conclusion) und StatusContext (state).
const run_ = (status: string, conclusion = "") => ({ __typename: "CheckRun", name: "ci", status, conclusion });
const ctx = (state: string) => ({ __typename: "StatusContext", context: "ci/legacy", state });

test("PR-Liste: Checks aus statusCheckRollup – gemischt, alle grün, keine Checks", async () => {
  const prs = await fetchOpenPrs(async (args) => {
    assert.match(args[args.indexOf("--json") + 1], /statusCheckRollup/);
    return JSON.stringify([
      rawPr(1, { statusCheckRollup: [run_("COMPLETED", "SUCCESS"), run_("COMPLETED", "FAILURE"), run_("IN_PROGRESS"), run_("QUEUED"), ctx("PENDING"), ctx("ERROR"), ctx("SUCCESS")] }),
      rawPr(2, { statusCheckRollup: [run_("COMPLETED", "SUCCESS"), run_("COMPLETED", "SKIPPED"), run_("COMPLETED", "NEUTRAL"), ctx("SUCCESS")] }),
      rawPr(3, { statusCheckRollup: [] }),
      rawPr(4),
      rawPr(5, { statusCheckRollup: [run_("COMPLETED", "TIMED_OUT"), run_("COMPLETED", "CANCELLED"), ctx("FAILURE"), ctx("EXPECTED")] }),
    ]);
  }, "acme/shop");
  assert.deepEqual(prs.map((p) => p.checks), [
    { total: 7, passed: 2, failed: 2, running: 3 },
    { total: 4, passed: 4, failed: 0, running: 0 },
    { total: 0, passed: 0, failed: 0, running: 0 },
    { total: 0, passed: 0, failed: 0, running: 0 },
    { total: 4, passed: 0, failed: 3, running: 1 },
  ]);
});

test("PR-Liste: kaputte Antwort von GitHub ist ein Fehler", async () => {
  await assert.rejects(fetchOpenPrs(async () => "kein json", "acme/shop"));
  await assert.rejects(fetchOpenPrs(async () => JSON.stringify({ message: "API rate limit exceeded" }), "acme/shop"));
});

const pr = (number: number, state: "ready" | "conflict" | "draft" | "checking" = "ready", title = `PR ${number}`) =>
  ({ number, title, url: `https://github.com/acme/shop/pull/${number}`, state, checks: NO_CHECKS });

test("PR-Quelle: GitHub höchstens alle 60 s pro Repo, egal wie oft getickt oder gelesen wird", async () => {
  let now = NOW;
  const asked: string[] = [];
  const source = createPrSource({
    repos: () => ["acme/shop", "acme/blog"], now: () => now, log: () => {},
    fetch: async (repo) => { asked.push(repo); return [pr(1)]; },
  });
  assert.deepEqual(source.cards().map((c) => [c.repo, c.status]), [["acme/shop", "pending"], ["acme/blog", "pending"]]);
  assert.deepEqual(asked, [], "Lesen fragt GitHub nie");

  await source.tick();
  assert.deepEqual(asked, ["acme/shop", "acme/blog"]);
  for (let i = 0; i < 5; i++) { now += 10_000; await source.tick(); source.cards(); }
  assert.deepEqual(asked, ["acme/shop", "acme/blog"], "innerhalb von 60 s keine weitere Abfrage");
  now += 10_000;
  await source.tick();
  assert.deepEqual(asked, ["acme/shop", "acme/blog", "acme/shop", "acme/blog"]);
  assert.deepEqual(source.cards()[0], { repo: "acme/shop", status: "ok", prs: [pr(1)] });
});

test("PR-Quelle: laufende Abfrage wird nicht verdoppelt", async () => {
  let release!: () => void;
  let count = 0;
  const source = createPrSource({
    repos: () => ["acme/shop"], now: () => NOW, log: () => {},
    fetch: () => { count++; return new Promise((r) => { release = () => r([]); }); },
  });
  const first = source.tick();
  void source.tick();
  release();
  await first;
  assert.equal(count, 1);
});

test("PR-Quelle: Fehler und Zeitlimit treffen nur die Karte dieses Repos, nächster Zyklus versucht erneut", async () => {
  let now = NOW;
  let failShop = true;
  const logs: string[] = [];
  const source = createPrSource({
    repos: () => ["acme/shop", "acme/blog", "acme/slow"], now: () => now, log: (e) => logs.push(e),
    fetch: async (repo) => {
      if (repo === "acme/slow") throw new Error("gh pr list: Zeitlimit überschritten");
      if (repo === "acme/shop" && failShop) throw new Error("gh: API rate limit exceeded");
      return [pr(7)];
    },
  });
  await source.tick();
  const [shop, blog, slow] = source.cards();
  assert.equal(shop.status, "error");
  assert.match((shop as any).error, /rate limit/);
  assert.deepEqual(blog, { repo: "acme/blog", status: "ok", prs: [pr(7)] });
  assert.equal(slow.status, "error");
  assert.ok(logs.includes("status:prs-error"));

  failShop = false;
  now += 30_000;
  await source.tick();
  assert.equal(source.cards()[0].status, "error", "vor Ablauf von 60 s kein neuer Versuch");
  now += 30_000;
  await source.tick();
  assert.deepEqual(source.cards()[0], { repo: "acme/shop", status: "ok", prs: [pr(7)] });
});

/** Die Karte eines Repos aus der Seite (von <article data-repo="…"> bis </article>). */
const card = (html: string, repo: string) => html.match(new RegExp(`<article class="pr-card[^"]*" data-repo="${repo}">[\\s\\S]*?</article>`))?.[0] ?? "";

test("Seite: eine Karte pro Repo mit PR-Zahl im Badge (Drafts zählen mit), PRs mit Nummer, Link und genau einem Chip", () => {
  const html = page({
    jobs: jobRows([job("acme/shop", 12)], NOW),
    prCards: [
      { repo: "acme/shop", status: "ok", prs: [pr(1), pr(2, "conflict"), pr(3, "draft"), pr(4, "checking")] },
      { repo: "acme/blog", status: "ok", prs: [] },
    ],
  });
  assert.equal(html.match(/<article class="pr-card/g)?.length, 2);
  const shop = card(html, "acme/shop");
  assert.match(shop, /acme\/shop/);
  assert.match(shop, /<span class="badge-count"[^>]*>4<\/span>/);
  assert.match(shop, /#1 <a href="https:\/\/github.com\/acme\/shop\/pull\/1"[^>]*>PR 1<\/a>/);
  const chips = [...shop.matchAll(/<span class="chip [\w-]+">([^<]*)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(chips, ["bereit zu mergen", "Konflikt mit main", "Entwurf", "wird geprüft"]);
  const blog = card(html, "acme/blog");
  assert.match(blog, /<span class="badge-count"[^>]*>0<\/span>/);
  assert.match(blog, /Kein Rückstand/);
  assert.doesNotMatch(blog, /<li/);
  assert.match(html, /<td>acme\/shop<\/td>/, "Job-Tabelle bleibt");
  assert.ok(html.indexOf(`<article class="pr-card`) < html.indexOf("<h2>Laufende Jobs</h2>"), "Karten über den Job-Tabellen (SF-9)");
});

test("Seite: „Offene Pull Requests“ steht zwischen Kopfbereich und Job-Tabellen, auch ohne offene PRs (SF-9 AK-1)", () => {
  for (const html of [
    page({ board: "https://github.com/orgs/acme/projects/3", stale: true, prCards: [] }),
    page({ board: "https://github.com/orgs/acme/projects/3", stale: true, prCards: [{ repo: "acme/blog", status: "ok", prs: [] }] }),
  ]) {
    const at = (needle: string) => {
      const i = html.indexOf(needle);
      assert.ok(i >= 0, `${needle} fehlt`);
      return i;
    };
    const order = [
      at('class="site-header"'), at("projects/3"), at('class="stale"'),
      at("<h2>Offene Pull Requests</h2>"),
      at("<h2>Laufende Jobs</h2>"), at("<h2>Kürzlich beendet</h2>"),
      at('<p class="meta">Stand:'), at('class="site-footer"'),
    ];
    assert.deepEqual([...order].sort((a, b) => a - b), order);
  }
});

test("Seite: Fehler betrifft nur die Karte des Repos, Fehlertext escaped; noch nicht geladen ist kein Fehler", () => {
  const html = page({
    jobs: jobRows([job("acme/shop", 12)], NOW),
    prCards: [
      { repo: "acme/shop", status: "error", error: `<script>x</script> rate limit` },
      { repo: "acme/blog", status: "ok", prs: [pr(5)] },
      { repo: "acme/new", status: "pending" },
    ],
  });
  assert.match(card(html, "acme/shop"), /GitHub-Abfrage fehlgeschlagen/);
  assert.match(card(html, "acme/shop"), /&lt;script&gt;x&lt;\/script&gt; rate limit/);
  assert.doesNotMatch(card(html, "acme/blog"), /fehlgeschlagen/);
  assert.match(card(html, "acme/blog"), /<span class="badge-count"[^>]*>1<\/span>/);
  assert.match(card(html, "acme/new"), /werden geladen/);
  assert.doesNotMatch(card(html, "acme/new"), /offen|fehlgeschlagen|badge-count/);
  assert.match(html, /<td>acme\/shop<\/td>/);
});

test("Seite: alle Werte von GitHub werden HTML-escaped", () => {
  const html = page({
    prCards: [{
      repo: `acme/x"><script>`, status: "ok",
      prs: [{ number: 9, title: `<img src=x onerror=alert(1)>`, url: `https://github.com/a/b/pull/9" onclick="x`, state: "ready", checks: NO_CHECKS }],
    }],
  });
  assert.doesNotMatch(withoutLogo(html), /<script>|<img/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /href="https:\/\/github.com\/a\/b\/pull\/9&quot; onclick=&quot;x"/);
});

test("Seite: Karten auf Englisch", () => {
  const html = renderStatusPage({
    jobs: [], board: null, updatedAt: NOW, stale: false, recent: [],
    prCards: [
      { repo: "acme/shop", status: "ok", prs: [pr(1), pr(2, "conflict"), pr(3, "draft"), pr(4, "checking")] },
      { repo: "acme/blog", status: "ok", prs: [] },
      { repo: "acme/err", status: "error", error: "boom" },
      { repo: "acme/new", status: "pending" },
    ],
  }, { lang: "en" });
  assert.match(card(html, "acme/shop"), /4 open/);
  const chips = [...card(html, "acme/shop").matchAll(/<span class="chip [\w-]+">([^<]*)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(chips, ["ready to merge", "conflict with main", "draft", "checking"]);
  assert.match(card(html, "acme/blog"), /No backlog/);
  assert.match(card(html, "acme/err"), /GitHub request failed/);
  assert.match(card(html, "acme/new"), /loading/);
  assert.match(html, /Open pull requests/);
});

const checksText = (html: string) => [...html.matchAll(/<span class="checks [\w-]+">([^<]*)<\/span>/g)].map((m) => m[1]);

test("Seite: pro PR eine Checks-Zusammenfassung; ohne Checks „keine CI-Checks konfiguriert“ statt einer Zahl", () => {
  const prs = [
    { ...pr(1), checks: { total: 3, passed: 3, failed: 0, running: 0 } },
    { ...pr(2), checks: { total: 3, passed: 2, failed: 1, running: 0 } },
    { ...pr(3), checks: { total: 4, passed: 2, failed: 0, running: 2 } },
    { ...pr(4), checks: { total: 4, passed: 1, failed: 1, running: 2 } },
    { ...pr(5), checks: { total: 3, passed: 1, failed: 1, running: 1 } },
    pr(6),
  ];
  const view = { jobs: [], board: null, updatedAt: NOW, stale: false, recent: [], prCards: [{ repo: "acme/shop", status: "ok" as const, prs }] };
  assert.deepEqual(checksText(card(renderStatusPage(view), "acme/shop")),
    ["3/3 grün", "2/3 grün · 1 fehlgeschlagen", "2/4 grün · 2 laufen", "1/4 grün · 1 fehlgeschlagen · 2 laufen",
      "1/3 grün · 1 fehlgeschlagen · 1 läuft", "keine CI-Checks konfiguriert"]);
  assert.deepEqual(checksText(card(renderStatusPage(view, { lang: "en" }), "acme/shop")),
    ["3/3 passed", "2/3 passed · 1 failed", "2/4 passed · 2 running", "1/4 passed · 1 failed · 2 running",
      "1/3 passed · 1 failed · 1 running", "no CI checks configured"]);
  assert.match(card(renderStatusPage(view), "acme/shop"), /class="checks failed"/);
});

// DEV-Links (SF-7, #30): runner/dev-links.json, Objekt Repo → URL.

test("DEV-Links: gültige Datei liefert die http(s)-Links, andere Einträge fallen weg", () => {
  const links = readDevLinks(() => JSON.stringify({
    "acme/shop": "https://dev.shop.example/",
    "acme/blog": "http://blog.dev.example:8080/x?a=1",
    "acme/js": "javascript:alert(1)",
    "acme/data": "data:text/html,<script>",
    "acme/rel": "/relative",
    "acme/num": 42,
    "acme/kaputt": "https://",
  }));
  assert.deepEqual(links, { "acme/shop": "https://dev.shop.example/", "acme/blog": "http://blog.dev.example:8080/x?a=1" });
});

test("DEV-Links: fehlende oder kaputte Datei liefert keine Links, wirft nicht", () => {
  assert.deepEqual(readDevLinks(() => { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); }), {});
  assert.deepEqual(readDevLinks(() => "{ kaputt"), {});
  assert.deepEqual(readDevLinks(() => "[\"https://x.example\"]"), {});
  assert.deepEqual(readDevLinks(() => "null"), {});
  assert.deepEqual(readDevLinks(() => "\"https://x.example\""), {});
});

test("DEV-Links: die Datei im Repo ist gültig", () => {
  const links = readDevLinks(() => readFileSync(join(import.meta.dirname, "dev-links.json"), "utf8"));
  for (const url of Object.values(links)) assert.match(url, /^https?:\/\//);
  assert.doesNotThrow(() => JSON.parse(readFileSync(join(import.meta.dirname, "dev-links.json"), "utf8")));
});

test("Seite: Button „DEV öffnen“ nur bei Repos mit Eintrag, PR-Liste immer; Link escaped, Nicht-http(s) nie", () => {
  const view = {
    jobs: [], board: null, updatedAt: NOW, stale: false, recent: [],
    prCards: [
      { repo: "acme/shop", status: "ok" as const, prs: [pr(1)] },
      { repo: "acme/blog", status: "ok" as const, prs: [pr(2)] },
      { repo: "acme/err", status: "error" as const, error: "boom" },
      { repo: "acme/js", status: "ok" as const, prs: [] },
    ],
    devLinks: { "acme/shop": `https://dev.example/?a=1&b="x"`, "acme/err": "https://err.dev.example/", "acme/js": "javascript:alert(1)" },
  };
  const html = renderStatusPage(view);
  assert.match(card(html, "acme/shop"), /<a class="dev-link" href="https:\/\/dev.example\/\?a=1&amp;b=&quot;x&quot;"[^>]*>DEV öffnen<\/a>/);
  assert.doesNotMatch(card(html, "acme/blog"), /dev-link|DEV öffnen/);
  assert.match(card(html, "acme/blog"), /#2 <a href=/, "ohne Eintrag erscheint die PR-Liste wie gewohnt");
  assert.match(card(html, "acme/err"), /dev-link/, "DEV-Link hängt nicht an GitHub");
  assert.doesNotMatch(card(html, "acme/js"), /dev-link|javascript:/);
  assert.match(card(renderStatusPage(view, { lang: "en" }), "acme/shop"), />Open DEV<\/a>/);
  assert.doesNotMatch(renderStatusPage({ ...view, devLinks: undefined }), /dev-link"/);
});

test("PR-Quelle: Karten folgen den Repos aus der Config", async () => {
  let repos = ["acme/shop"];
  const source = createPrSource({ repos: () => repos, now: () => NOW, log: () => {}, fetch: async () => [] });
  await source.tick();
  repos = ["acme/blog", "acme/shop"];
  assert.deepEqual(source.cards().map((c) => [c.repo, c.status]), [["acme/blog", "pending"], ["acme/shop", "ok"]]);
});

test("PR-Quelle: entfernte Repos werden vergessen; kommt eins zurück, wird es neu geladen statt alt angezeigt", async () => {
  let repos = ["acme/shop", "acme/blog"];
  const asked: string[] = [];
  const source = createPrSource({ repos: () => repos, now: () => NOW, log: () => {}, fetch: async (repo) => { asked.push(repo); return [pr(1)]; } });
  await source.tick();
  repos = ["acme/blog"];
  await source.tick();
  assert.deepEqual(source.cards().map((c) => c.repo), ["acme/blog"]);
  repos = ["acme/blog", "acme/shop"];
  assert.deepEqual(source.cards().map((c) => [c.repo, c.status]), [["acme/blog", "ok"], ["acme/shop", "pending"]]);
  await source.tick();
  assert.deepEqual(asked, ["acme/shop", "acme/blog", "acme/shop"], "zurückgekehrtes Repo sofort neu gefragt, blog erst nach 60 s");
});

// Countdown bis zum Neuladen (SF-7, #31). Das Inline-Skript läuft hier in einer Mini-Umgebung aus Element, Takt und location.

/** Führt das Inline-Skript der Seite aus. tick() lässt eine Sekunde vergehen; node zeigt den Countdown, state das Neuladen. */
function runCountdown(html: string) {
  const script = html.match(/<script id="refresh-countdown-script">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, "Inline-Skript vorhanden");
  const el = html.match(/<p id="refresh-countdown"[^>]*>/)?.[0];
  assert.ok(el, "Countdown-Element vorhanden");
  const attr = (name: string) => el.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? null;
  const node = { textContent: "", hidden: true, getAttribute: attr };
  const button = { hidden: true, disabled: false, click: null as (() => void) | null, addEventListener: (type: string, fn: () => void) => { if (type === "click") button.click = fn; } };
  let interval: (() => void) | null = null;
  const state = { goneTo: null as string | null, reloads: 0 };
  runInNewContext(script, {
    document: { getElementById: (id: string) => (id === "refresh-countdown" ? node : id === "refresh-now" ? button : null) },
    setInterval: (fn: () => void) => { interval = fn; return 1; },
    clearInterval: () => { interval = null; },
    location: { assign: (u: string) => { state.goneTo = u; state.reloads++; }, reload: () => { state.reloads++; } },
  });
  return { node, button, state, tick: () => interval?.() };
}

const enPage = () => renderStatusPage({ jobs: [], board: null, updatedAt: NOW, stale: false, recent: [] }, { lang: "en" });

test("Seite: Countdown-Element mit Text in DE und EN und 30-s-Intervall, Meta-Refresh nur als Rückfall ohne JavaScript", () => {
  const de = page();
  assert.match(de, new RegExp(`<p id="refresh-countdown"[^>]* data-seconds="${STATUS_REFRESH_SECONDS}"`));
  assert.ok(de.includes(` data-text="Aktualisierung in {seconds} s"`));
  assert.ok(enPage().includes(` data-text="Refreshing in {seconds} s"`));
  for (const html of [de, enPage()]) {
    assert.match(html, /<noscript><meta http-equiv="refresh" content="[^"]*"><\/noscript>/);
    assert.equal(html.match(/http-equiv="refresh"/g)?.length, 1);
  }
});

test("Seite: Stand-Zeile ohne Neulade-Text, ohne JavaScript steht der Hinweis in <noscript>", () => {
  const de = page();
  assert.match(de, /<p class="meta">Stand: [^<]*<\/p>/);
  assert.doesNotMatch(de.replace(/<noscript>[\s\S]*?<\/noscript>/g, ""), /lädt alle/i);
  assert.match(de, new RegExp(`<noscript><p class="meta">Lädt alle ${STATUS_REFRESH_SECONDS} s neu.</p></noscript>`));
  assert.match(enPage(), new RegExp(`<noscript><p class="meta">Reloads every ${STATUS_REFRESH_SECONDS} s.</p></noscript>`));
});

test("Countdown: zählt jede Sekunde von 30 herunter und lädt bei 0 genau einmal neu, mit der gewählten Sprache", () => {
  const { node, state, tick } = runCountdown(enPage());
  assert.equal(node.hidden, false);
  assert.equal(node.textContent, "Refreshing in 30 s");
  tick();
  assert.equal(node.textContent, "Refreshing in 29 s");
  for (let i = 0; i < 28; i++) tick();
  assert.equal(node.textContent, "Refreshing in 1 s");
  assert.equal(state.reloads, 0);
  tick();
  assert.equal(state.goneTo, "?lang=en");
  tick();
  assert.equal(state.reloads, 1);
});

test("Countdown: ohne gewählte Sprache lädt er dieselbe URL neu, Text deutsch", () => {
  const { node, state, tick } = runCountdown(page());
  assert.equal(node.textContent, "Aktualisierung in 30 s");
  for (let i = 0; i < 30; i++) tick();
  assert.equal(state.reloads, 1);
  assert.equal(state.goneTo, null);
});

// SF-11.1 (#43): Countdown direkt unter dem Header, Intervall 30 s, „Stand“ bleibt unten.

/** Body ohne <style>/<head>, damit Positionen nur im sichtbaren Teil gemessen werden. */
const bodyOf = (html: string) => html.slice(html.indexOf("<body>"));
const pos = (body: string, needle: string) => {
  const i = body.indexOf(needle);
  assert.ok(i >= 0, `${needle} vorhanden`);
  return i;
};

test("Seite: Countdown samt <noscript>-Hinweis direkt nach dem Header, vor Board-Link, Stale-Hinweis und Offenen PRs (AK-1)", () => {
  const cases = [
    { body: bodyOf(page({ board: "https://github.com/orgs/acme/projects/1", stale: true, prCards: [] })), prs: "Offene Pull Requests", updated: "Stand: " },
    { body: bodyOf(renderStatusPage({ jobs: [], board: "https://github.com/orgs/acme/projects/1", updatedAt: NOW, stale: true, recent: [], prCards: [] }, { lang: "en" })), prs: "Open pull requests", updated: "Updated: " },
  ];
  for (const { body, prs, updated } of cases) {
    const headerEnd = pos(body, `</header>`) + "</header>".length;
    assert.match(body.slice(headerEnd), /^\s*<div class="refresh-bar">\s*<p id="refresh-countdown"/, "Countdown folgt direkt dem Header");
    const countdown = pos(body, `<p id="refresh-countdown"`);
    const hint = pos(body, `<noscript><p class="meta">`);
    const script = pos(body, `<script id="refresh-countdown-script">`);
    assert.ok(countdown < hint && hint < script);
    for (const later of [`https://github.com/orgs/acme/projects/1`, `<p class="stale">`, prs]) assert.ok(script < pos(body, later), `${later} nach dem Countdown`);
    const stand = pos(body, `<p class="meta">${updated}`);
    assert.ok(stand > pos(body, prs), "Stand-Zeile bleibt unten");
    assert.ok(stand < pos(body, `<footer class="site-footer">`));
  }
});

test("Seite: Meta-Refresh und <noscript>-Hinweis nennen 30 s, DE/EN, mit und ohne ?lang (EC-1)", () => {
  assert.ok(page().includes(`<noscript><meta http-equiv="refresh" content="30"></noscript>`));
  assert.ok(renderStatusPage({ jobs: [], board: null, updatedAt: NOW, stale: false, recent: [] }, { lang: "de" }).includes(`<noscript><meta http-equiv="refresh" content="30; url=?lang=de"></noscript>`));
  assert.ok(enPage().includes(`<noscript><meta http-equiv="refresh" content="30; url=?lang=en"></noscript>`));
  assert.ok(page().includes(`<noscript><p class="meta">Lädt alle 30 s neu.</p></noscript>`));
  assert.ok(enPage().includes(`<noscript><p class="meta">Reloads every 30 s.</p></noscript>`));
  assert.match(page(), /<p id="refresh-countdown"[^>]* data-seconds="30"/);
});

// SF-11.2 (#44): Button „Jetzt neu laden“ direkt neben dem Countdown.

test("Seite: Button „Jetzt neu laden“/„Reload now“ steht im selben Container direkt hinter dem Countdown (AK-3)", () => {
  for (const [html, label] of [[page(), "Jetzt neu laden"], [enPage(), "Reload now"]]) {
    assert.match(bodyOf(html), new RegExp(`<div class="refresh-bar">\\s*<p id="refresh-countdown"[^>]*>[^<]*</p>\\s*<button type="button" id="refresh-now"[^>]*>${label}</button>\\s*<noscript>[\\s\\S]*?</noscript>\\s*</div>`));
  }
});

test("Seite: ohne JavaScript steht der <noscript>-Hinweis in der Countdown-Leiste statt darunter (keine leere Leiste)", () => {
  for (const [html, hint] of [[page(), "Lädt alle 30 s neu."], [enPage(), "Reloads every 30 s."]]) {
    assert.match(bodyOf(html), new RegExp(`<div class="refresh-bar">[\\s\\S]*?<noscript><p class="meta">${hint}</p></noscript>\\s*</div>`));
  }
});

test("Button: ohne JavaScript verborgen, Meta-Refresh bleibt 30 s (EC-1)", () => {
  assert.match(page(), /<button type="button" id="refresh-now"[^>]* hidden[^>]*>/);
  assert.ok(page().includes(`<noscript><meta http-equiv="refresh" content="30"></noscript>`));
});

test("Button: mit JavaScript sichtbar, Klick lädt sofort neu mit demselben Ziel wie der Countdown (AK-3)", () => {
  const en = runCountdown(enPage());
  assert.equal(en.button.hidden, false);
  en.button.click?.();
  assert.equal(en.button.disabled, true, "Button nach Klick gesperrt, kein Doppelklick");
  assert.equal(en.state.reloads, 1);
  assert.equal(en.state.goneTo, "?lang=en");
  const de = runCountdown(page());
  de.button.click?.();
  assert.equal(de.state.reloads, 1);
  assert.equal(de.state.goneTo, null);
});

test("Button: deutlich sichtbarer Rahmen in beiden Themes (--ink-dim statt --line)", () => {
  assert.match(page(), /class="refresh-now"/);
  assert.match(page(), /\.refresh-now \{[^}]*border: 1px solid var\(--ink-dim\);/);
});

test("Seite: Countdown-Leiste umbricht auf schmalen Bildschirmen (375 px)", () => {
  assert.match(page(), /\.refresh-bar \{[^}]*display: flex;[^}]*flex-wrap: wrap;/);
});

// SF-8 (#34): Design-Tokens aus der Spec, Werte unabhängig vom Code als Literale abgeschrieben.
const DARK_TOKENS: Record<string, string> = {
  "--bg": "#12171c", "--surface": "#1a2127", "--surface-2": "#212830", "--line": "rgba(255,255,255,.09)",
  "--ink": "#edf1f3", "--ink-dim": "#93a1ab", "--ink-faint": "#5c6a74",
  "--accent": "#52bcc8", "--good": "#74d183", "--good-bg": "rgba(116,209,131,.14)",
  "--warn": "#e3ab52", "--warn-bg": "rgba(227,171,82,.14)",
};
const LIGHT_TOKENS: Record<string, string> = {
  "--bg": "#eef1f2", "--surface": "#ffffff", "--surface-2": "#f4f6f7", "--line": "rgba(20,33,38,.1)",
  "--ink": "#16232a", "--ink-dim": "#55666e", "--ink-faint": "#8b9aa1",
  "--accent": "#1b7986", "--good": "#2f8f49", "--good-bg": "rgba(47,143,73,.12)",
  "--warn": "#a4680c", "--warn-bg": "rgba(164,104,12,.12)",
};
const styleOf = (html: string) => html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
/** Inhalt des ersten {...}-Blocks ab `start`, mit Klammer-Zählung. */
const blockAfter = (css: string, start: number) => {
  if (start < 0) return "";
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i >= 0 && i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  return "";
};
const varsIn = (block: string) => Object.fromEntries([...block.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)].map((m) => [m[1], m[2].trim()]));
/** CSS ohne Kommentare und ohne die beiden Token-Definitionsblöcke. */
const cssWithoutTokens = (input: string) => {
  const css = input.replace(/\/\*[\s\S]*?\*\//g, "");
  const media = css.indexOf("@media (prefers-color-scheme: light)");
  let rest = media < 0 ? css : css.slice(0, media) + css.slice(css.indexOf("{", media) + blockAfter(css, media).length + 2);
  const root = rest.search(/(^|\n):root\s*\{/);
  if (root >= 0) rest = rest.slice(0, root) + rest.slice(rest.indexOf("{", root) + blockAfter(rest, root).length + 2);
  return rest;
};
const rule = (css: string, selector: string) => {
  const m = css.match(new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
  return m ? m[2] : "";
};

test("Design-Tokens: Dunkel als Standard, Hell über prefers-color-scheme: light, exakte Spec-Werte (AK-2)", () => {
  const css = styleOf(page());
  const dark = varsIn(blockAfter(css, css.search(/(^|\n):root\s*\{/)));
  for (const [name, value] of Object.entries(DARK_TOKENS)) assert.equal(dark[name], value, `Dunkel ${name}`);
  const media = blockAfter(css, css.indexOf("@media (prefers-color-scheme: light)"));
  assert.ok(media, "Hell-Block fehlt");
  const light = varsIn(blockAfter(media, media.indexOf(":root")));
  for (const [name, value] of Object.entries(LIGHT_TOKENS)) assert.equal(light[name], value, `Hell ${name}`);
});

test("Stylesheet: außerhalb der Token-Definitionen keine hartcodierten Farben, Seite nutzt --bg/--ink (AK-6)", () => {
  const rest = cssWithoutTokens(styleOf(page()));
  assert.doesNotMatch(rest, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|(?<![\w-])(white|black)(?![\w-])/);
  assert.doesNotMatch(rest, /--[\w-]+\s*:/, "keine weiteren Variablen-Definitionen außerhalb der Tokens");
  const used = new Set([...rest.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
  for (const name of used) assert.ok(name in DARK_TOKENS, `${name} ist kein Design-Token`);
  const body = rule(rest, "body");
  assert.match(body, /background:\s*var\(--bg\)/);
  assert.match(body, /color:\s*var\(--ink\)/);
});

test("Status-Chips sind Pills in Token-Semantikfarben, Checks und Karten nutzen Tokens und Referenz-Maße (AK-4, AK-5)", () => {
  const css = styleOf(page());
  assert.match(rule(css, ".chip"), /border-radius:\s*999px/);
  const colors = (selector: string) => {
    const r = rule(css, selector);
    return { color: r.match(/(?:^|;|\s)color:\s*var\((--[\w-]+)\)/)?.[1], bg: r.match(/background:\s*var\((--[\w-]+)\)/)?.[1] };
  };
  assert.deepEqual(colors(".chip.ready"), { color: "--good", bg: "--good-bg" });
  assert.deepEqual(colors(".chip.conflict"), { color: "--warn", bg: "--warn-bg" });
  assert.deepEqual(colors(".chip.draft"), { color: "--ink-dim", bg: "--surface-2" });
  assert.deepEqual(colors(".chip.checking"), { color: "--warn", bg: "--warn-bg" });
  assert.equal(colors(".checks.ok").color, "--good");
  assert.equal(colors(".checks.failed").color, "--warn");
  assert.equal(colors(".checks.running").color, "--warn");
  const card = rule(css, ".pr-card");
  assert.match(card, /padding:\s*1\.15rem 1\.2rem 1\.3rem/);
  assert.match(card, /border-radius:\s*12px/);
  assert.match(card, /background:\s*var\(--surface\)/);
  assert.match(rule(css, ".pr-cards"), /minmax\(min\(100%,/, "Grid bleibt auf schmalen Bildschirmen einspaltig");
});

// SF-8 (#35): Typografie aus der Spec, Fonts-URL und Schriftfamilien unabhängig vom Code als Literale abgeschrieben.
const FONTS_URL = "https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@700;800&family=Public+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap";
const decodeAttr = (v: string) => v.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

test("Typografie: <head> bindet die Google-Fonts-URL aus der Spec per <link rel=stylesheet> ein (AK-1)", () => {
  const head = page().match(/<head>([\s\S]*?)<\/head>/)?.[1] ?? "";
  const hrefs = [...head.matchAll(/<link\s+rel="stylesheet"\s+href="([^"]*)"/g)].map((m) => decodeAttr(m[1]));
  assert.deepEqual(hrefs, [FONTS_URL]);
});

test("Typografie: Titel in Big Shoulders, Fließtext in Public Sans, PR-Nummern/Chips/Checks in IBM Plex Mono, jeweils mit Fallback (AK-3, EC-1)", () => {
  const css = styleOf(page());
  const family = (selector: string) => rule(css, selector).match(/font-family:\s*([^;}]+)/)?.[1].trim();
  const display = "'Big Shoulders Display', system-ui, sans-serif";
  const sans = "'Public Sans', system-ui, sans-serif";
  const mono = "'IBM Plex Mono', system-ui, sans-serif";
  assert.equal(family("body"), sans);
  assert.equal(family(".pr-card h4"), display);
  assert.equal(family(".site-header h1"), display);
  // Die PR-Nummer ist ein Textknoten "#N" im <li> (kein eigenes Element); der PR-Titel-Link bleibt Fließtext.
  assert.equal(family(".pr-card li"), mono);
  assert.equal(family(".pr-card li a"), sans);
  assert.equal(family(".chip"), mono);
  assert.equal(family(".checks"), mono);
  assert.equal(family(".pr-card .badge-count"), mono);
  for (const m of css.matchAll(/font-family:\s*([^;}]+)/g)) assert.match(m[1].trim(), /, system-ui, sans-serif$/, `Fallback fehlt: ${m[1]}`);
});

test("Seite: externe Links (Issue, PR, Board, DEV) öffnen in neuem Tab, Sprachumschalter und Logo nicht (SF-10 AK-1, AK-2)", () => {
  const html = page({
    jobs: jobRows([job("acme/shop", 12)], NOW),
    recent: recentRuns(metric("2026-12-11T11:30:00Z", { phase: "accept", mode: "rework", status: "review", seconds: 60 }), NOW),
    board: "https://github.com/orgs/acme/projects/3",
    prCards: [{ repo: "acme/shop", status: "ok", prs: [pr(1)] }],
    devLinks: { "acme/shop": "https://dev.example/" },
  });
  const links = [...html.matchAll(/<a [^>]*>/g)].map((m) => m[0]);
  const blank = ` target="_blank" rel="noopener noreferrer"`;
  const external = links.filter((a) => !/href="\?/.test(a));
  const internal = links.filter((a) => /href="\?/.test(a));
  for (const href of ["github.com/acme/shop/issues/12", "github.com/acme/shop/pull/1", "github.com/orgs/acme/projects/3", "dev.example/"]) {
    assert.ok(external.some((a) => a.includes(href)), `Link fehlt: ${href}`);
  }
  assert.equal(links.filter((a) => a.includes("issues/12")).length, 2, "Issue-Link in beiden Job-Tabellen");
  for (const a of external) assert.ok(a.includes(blank), `ohne neuen Tab: ${a}`);
  assert.equal(internal.length, 7, "EN, DE, Logo und die Orga-Filter Alle/ICO/MITSM/BPM (SF-14.3)");
  for (const a of internal) assert.doesNotMatch(a, /target=/, `intern im selben Tab: ${a}`);
});

// --- Runner-Health-Check (SF-15, #63) ---

const RUNNER_CFG = { org: "International-Certification-Org", name: "ico-runner-1" };
const T0 = Date.parse("2026-12-26T10:00:00Z");

test("Runner: ohne Config meldet die Quelle not-configured und fragt GitHub nie", async () => {
  let calls = 0;
  const source = createRunnerSource({ config: () => undefined, fetch: async () => { calls++; return { status: "online", busy: false }; } });
  assert.deepEqual(await source(), { state: "not-configured" });
  assert.equal(calls, 0);
});

test("Runner: online/frei, online/beschäftigt und offline mit Name und Abfragezeitpunkt", async () => {
  const cases = [
    [{ status: "online", busy: false }, { state: "online", busy: false }],
    [{ status: "online", busy: true }, { state: "online", busy: true }],
    [{ status: "offline", busy: false }, { state: "offline", busy: false }],
  ] as const;
  for (const [runner, expected] of cases) {
    const source = createRunnerSource({ config: () => RUNNER_CFG, fetch: async () => runner, now: () => T0 });
    assert.deepEqual(await source(), { ...expected, name: "ico-runner-1", org: "International-Certification-Org", checkedAt: "2026-12-26T10:00:00.000Z" });
  }
});

test("Runner: Fehler, 403, nicht gefunden und Unbrauchbares ergeben unknown mit kurzem Grund ohne Geheimnisse", async () => {
  const cases: [() => Promise<any>, RegExp][] = [
    [async () => { throw new Error("gh api: HTTP 403: Resource not accessible by integration (token ghp_SECRET123)"); }, /403/],
    [async () => { throw new RunnerNotFoundError(); }, /not found/],
    [async () => { throw new Error("gh api: connect ECONNREFUSED ghp_SECRET123"); }, /error/],
    [async () => ({ status: "weird", busy: "x" }), /invalid/],
  ];
  for (const [fetch, reason] of cases) {
    const source = createRunnerSource({ config: () => RUNNER_CFG, fetch, now: () => T0 });
    const r: any = await source();
    assert.equal(r.state, "unknown");
    assert.equal(r.name, "ico-runner-1");
    assert.equal(r.checkedAt, "2026-12-26T10:00:00.000Z");
    assert.match(r.reason, reason);
    assert.doesNotMatch(JSON.stringify(r), /SECRET|ghp_/);
    assert.ok(r.reason.length <= 80);
  }
});

test("Runner: hängt die Quelle, kommt nach dem Zeitlimit unknown/timeout", async () => {
  const source = createRunnerSource({ config: () => RUNNER_CFG, fetch: () => new Promise(() => {}), timeoutMs: 20 });
  const r: any = await source();
  assert.equal(r.state, "unknown");
  assert.match(r.reason, /timeout/);
});

test("Runner: das Ergebnis wird kurz zwischengespeichert, gleichzeitige Abfragen teilen sich einen GitHub-Aufruf", async () => {
  let t = T0, calls = 0;
  const source = createRunnerSource({
    config: () => RUNNER_CFG, now: () => t, cacheMs: 30_000,
    fetch: async () => { calls++; return { status: "online", busy: calls > 1 }; },
  });
  await Promise.all([source(), source()]);
  assert.equal(calls, 1);
  t += 29_000;
  assert.equal(((await source()) as any).busy, false);
  assert.equal(calls, 1);
  t += 2_000;
  assert.equal(((await source()) as any).busy, true);
  assert.equal(calls, 2);
});

test("Runner: fehlerhafte Ergebnisse werden ebenfalls nur kurz gehalten", async () => {
  let t = T0, calls = 0;
  const source = createRunnerSource({ config: () => RUNNER_CFG, now: () => t, cacheMs: 10_000, fetch: async () => { calls++; throw new Error("x"); } });
  await source(); await source();
  assert.equal(calls, 1);
  t += 10_000;
  await source();
  assert.equal(calls, 2);
});

test("Runner: Fehler werden als status:runner-error geloggt, gleiche Meldung nur einmal und ohne Geheimnisse", async () => {
  let t = T0, fail = true;
  const logged: [string, Record<string, unknown> | undefined][] = [];
  const source = createRunnerSource({
    config: () => RUNNER_CFG, now: () => t, cacheMs: 1_000, log: (event, data) => { logged.push([event, data]); },
    fetch: async () => { if (fail) throw new Error("gh api: HTTP 403 (token ghp_SECRET123)"); return { status: "online", busy: false }; },
  });
  await source(); t += 1_000; await source();
  assert.deepEqual(logged.map(([e]) => e), ["status:runner-error"]);
  assert.equal(logged[0][1]?.org, RUNNER_CFG.org);
  assert.equal(logged[0][1]?.name, RUNNER_CFG.name);
  assert.doesNotMatch(JSON.stringify(logged), /SECRET|ghp_/);
  fail = false; t += 1_000; await source();
  fail = true; t += 1_000; await source();
  assert.equal(logged.length, 2, "nach Erfolg wird derselbe Fehler wieder gemeldet");
});

test("fetchOrgRunner: fragt orgs/{org}/actions/runners und sucht den Runner mit exaktem Namen", async () => {
  let args: string[] = [];
  const gh = async (a: string[]) => {
    args = a;
    return JSON.stringify({ total_count: 2, runners: [
      { name: "ico-runner-10", status: "offline", busy: false },
      { name: "ico-runner-1", status: "online", busy: true, labels: [] },
    ] });
  };
  assert.deepEqual(await fetchOrgRunner(gh, RUNNER_CFG.org, RUNNER_CFG.name), { status: "online", busy: true });
  assert.equal(args[0], "api");
  assert.match(args[1], /^orgs\/International-Certification-Org\/actions\/runners\?/);
  await assert.rejects(fetchOrgRunner(gh, RUNNER_CFG.org, "fehlt"), RunnerNotFoundError);
});

test("Server: /runner.json liefert JSON, alle anderen Pfade weiter die HTML-Statusseite", async () => {
  const server = startStatusServer({
    port: 0, render: async () => "<p>seite</p>", log: () => {},
    runner: createRunnerSource({ config: () => RUNNER_CFG, fetch: async () => ({ status: "online", busy: false }), now: () => T0 }),
  });
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/runner.json`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), { state: "online", busy: false, name: "ico-runner-1", org: "International-Certification-Org", checkedAt: "2026-12-26T10:00:00.000Z" });
    for (const path of ["/", "/?lang=en", "/runner", "/runner.json/x"]) {
      const page = await fetch(`http://127.0.0.1:${port}${path}`);
      assert.match(page.headers.get("content-type") ?? "", /text\/html/, path);
      assert.equal(await page.text(), "<p>seite</p>");
    }
  } finally {
    server.close();
  }
});

test("Server: /runner.json ohne Runner-Quelle oder Config meldet not-configured", async () => {
  for (const runner of [undefined, createRunnerSource({ config: () => undefined, fetch: async () => { throw new Error("nie"); } })]) {
    const server = startStatusServer({ port: 0, render: async () => "x", log: () => {}, runner });
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/runner.json?x=1`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { state: "not-configured" });
    } finally {
      server.close();
    }
  }
});

// SF-14.1 (#65): Orga aus dem Repo-String und Kürzel im Kartenkopf.
test("orgaOf: Teil vor dem ersten „/“, ohne „/“ der ganze String (EC-3)", () => {
  assert.equal(orgaOf("BPMspaceUG/bpm-software-factory"), "BPMspaceUG");
  assert.equal(orgaOf("International-Certification-Org/ico-web"), "International-Certification-Org");
  assert.equal(orgaOf("acme/shop/extra"), "acme");
  assert.equal(orgaOf("lonely"), "lonely");
  assert.equal(orgaOf(""), "");
});

test("ORGAS/repoLabel: BPM und ICO gekürzt, unbekannte Orga und Repo ohne „/“ unverändert (AK-1–AK-3)", () => {
  assert.deepEqual(ORGAS.map((o) => [o.key, o.abbr, o.owner]), [
    ["ico", "ICO", "International-Certification-Org"], ["mitsm", "MITSM", null], ["bpm", "BPM", "BPMspaceUG"],
  ]);
  assert.equal(repoLabel("BPMspaceUG/bpm-software-factory"), "BPM/bpm-software-factory");
  assert.equal(repoLabel("International-Certification-Org/ico-web"), "ICO/ico-web");
  assert.equal(repoLabel("acme/shop"), "acme/shop");
  assert.equal(repoLabel("lonely"), "lonely");
  assert.equal(repoLabel("constructor/x"), "constructor/x", "kein Treffer über Object.prototype");
});

test("Seite: Kartenkopf zeigt BPM/…, ICO/…, unbekannte Orga voll; data-repo bleibt der volle Name (AK-1–AK-3)", () => {
  const html = page({
    prCards: [
      { repo: "BPMspaceUG/bpm-software-factory", status: "ok", prs: [] },
      { repo: "International-Certification-Org/ico-web", status: "pending" },
      { repo: "acme/shop", status: "error", error: "x" },
      { repo: "lonely", status: "ok", prs: [] },
    ],
  });
  const h4 = (repo: string) => card(html, repo).match(/<h4[^>]*>([^<]*)<\/h4>/)?.[1];
  assert.equal(h4("BPMspaceUG/bpm-software-factory"), "BPM/bpm-software-factory");
  assert.equal(h4("International-Certification-Org/ico-web"), "ICO/ico-web");
  assert.equal(h4("acme/shop"), "acme/shop");
  assert.equal(h4("lonely"), "lonely");
  assert.match(card(html, "BPMspaceUG/bpm-software-factory"), /<h4 title="BPMspaceUG\/bpm-software-factory">/, "voller Name als Tooltip");
  assert.doesNotMatch(card(html, "acme/shop"), /<h3/, "Kartentitel eine Ebene unter der Reihen-Überschrift (h3)");
});

test("Seite: Kartenkopf auf einer Zeile, Überlänge mit Ellipse (AK-4)", () => {
  const h4 = rule(styleOf(page()), ".pr-card h4");
  assert.match(h4, /white-space:\s*nowrap/);
  assert.match(h4, /text-overflow:\s*ellipsis/);
  assert.match(h4, /overflow:\s*hidden/);
  assert.match(h4, /min-width:\s*0/);
  assert.doesNotMatch(h4, /overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(rule(styleOf(page()), ".pr-card header"), /flex-wrap:\s*wrap/, "Kopf bricht nicht um");
});

const badge = (cardHtml: string) => cardHtml.match(/<span class="badge-count"[^>]*>([^<]*)<\/span>/);

test("Seite: Karte „ok“ zeigt oben rechts einen Badge mit der nackten Zahl (auch 0) statt „N offen“ (AK-5)", () => {
  const prs = (n: number) => Array.from({ length: n }, (_, i) => pr(i + 1));
  const html = page({
    prCards: [
      { repo: "acme/zero", status: "ok", prs: [] },
      { repo: "acme/one", status: "ok", prs: prs(1) },
      { repo: "acme/many", status: "ok", prs: prs(12) },
    ],
  });
  assert.equal(badge(card(html, "acme/zero"))?.[1], "0");
  assert.equal(badge(card(html, "acme/one"))?.[1], "1");
  assert.equal(badge(card(html, "acme/many"))?.[1], "12");
  for (const repo of ["acme/zero", "acme/one", "acme/many"]) {
    const c = card(html, repo);
    assert.doesNotMatch(c.replace(/<span class="badge-count"[^>]*>/, ""), /\d+ offen/, "kein Fließtext „N offen“ mehr");
    assert.match(c, /<header>[\s\S]*<span class="badge-count"[^>]*>\d+<\/span><\/header>/, "Badge ist letztes Element im Kopf (rechts)");
  }
  assert.match(badge(card(html, "acme/one"))?.[0] ?? "", /aria-label="1 offen"/, "Screenreader hört weiter „N offen“");
  const en = renderStatusPage({ jobs: [], board: null, updatedAt: NOW, stale: false, recent: [], prCards: [{ repo: "acme/one", status: "ok", prs: prs(1) }] }, { lang: "en" });
  assert.match(badge(card(en, "acme/one"))?.[0] ?? "", /aria-label="1 open"/);
});

test("Seite: Karten „pending“ und „error“ zeigen keinen Badge (AK-6)", () => {
  const html = page({
    prCards: [
      { repo: "acme/new", status: "pending" },
      { repo: "acme/bad", status: "error", error: "rate limit" },
    ],
  });
  assert.equal(badge(card(html, "acme/new")), null);
  assert.equal(badge(card(html, "acme/bad")), null);
  assert.match(card(html, "acme/bad"), /<article class="pr-card error"/, "Fehlerrahmen bleibt");
});

test("CSS: Badge rund, wächst mit der Zahl, Hintergrund aus SF-8-Akzent statt Ampelfarben (EC-4)", () => {
  const css = styleOf(page());
  const b = rule(css, ".pr-card .badge-count");
  assert.match(b, /background:\s*var\(--accent\)/);
  assert.doesNotMatch(b, /--(good|warn)/);
  assert.match(b, /border-radius:\s*999px/);
  assert.match(b, /min-width:\s*[\d.]+(rem|em)/, "einstellig rund");
  assert.match(b, /white-space:\s*nowrap/);
  assert.doesNotMatch(b, /(?<![-\w])width:|overflow:\s*hidden/, "keine feste Breite, nichts abgeschnitten");
  assert.match(b, /flex-shrink:\s*0/, "Badge wird von langem Namen nicht gequetscht");
});

// SF-14.2 (#66): Karten in festen Orga-Reihen ICO, MITSM, BPM, danach Zusatz-Orgas in Erstauftritts-Reihenfolge.
const okCard = (repo: string) => ({ repo, status: "ok" as const, prs: [] });
const rowSummary = (cards: Parameters<typeof orgaRows>[0]) =>
  orgaRows(cards).map((r) => [r.key, r.heading, r.cards.map((c) => c.repo)]);

test("orgaRows: feste Reihen ico, mitsm, bpm in dieser Reihenfolge, leere Reihe bleibt erhalten (AK-7, EC-1)", () => {
  assert.deepEqual(ORGA_KEYS, ["ico", "mitsm", "bpm"]);
  assert.deepEqual(rowSummary([
    okCard("BPMspaceUG/bpm-software-factory"),
    okCard("International-Certification-Org/ico-web"),
    okCard("BPMspaceUG/taildash"),
  ]), [
    ["ico", "ICO", ["International-Certification-Org/ico-web"]],
    ["mitsm", "MITSM", []],
    ["bpm", "BPM", ["BPMspaceUG/bpm-software-factory", "BPMspaceUG/taildash"]],
  ]);
  assert.deepEqual(rowSummary([]), [["ico", "ICO", []], ["mitsm", "MITSM", []], ["bpm", "BPM", []]]);
});

test("orgaRows: Zusatz-Orgas als eigene Reihen nach den dreien, in Erstauftritts-Reihenfolge; Repo ohne „/“ eigene Reihe (AK-8, EC-3)", () => {
  assert.deepEqual(rowSummary([
    okCard("zeta/a"),
    okCard("BPMspaceUG/x"),
    okCard("lonely"),
    okCard("acme/b"),
    okCard("zeta/c"),
  ]), [
    ["ico", "ICO", []],
    ["mitsm", "MITSM", []],
    ["bpm", "BPM", ["BPMspaceUG/x"]],
    [null, "zeta", ["zeta/a", "zeta/c"]],
    [null, "lonely", ["lonely"]],
    [null, "acme", ["acme/b"]],
  ]);
});

test("orgaRows: unbekannte Orga namens bpm/ico/mitsm (jede Schreibweise) landet nicht in der festen Reihe, sondern in einer eigenen", () => {
  assert.deepEqual(rowSummary([okCard("bpm/a"), okCard("BPMspaceUG/x"), okCard("ICO/b"), okCard("mitsm"), okCard("bpm/c")]), [
    ["ico", "ICO", []],
    ["mitsm", "MITSM", []],
    ["bpm", "BPM", ["BPMspaceUG/x"]],
    [null, "bpm", ["bpm/a", "bpm/c"]],
    [null, "ICO", ["ICO/b"]],
    [null, "mitsm", ["mitsm"]],
  ]);
  const html = renderStatusPage({ jobs: [], board: null, updatedAt: NOW, stale: false, recent: [], prCards: [okCard("bpm/a"), okCard("BPMspaceUG/x")] }, { orga: "bpm" });
  assert.deepEqual([...html.matchAll(/data-repo="([^"]*)"/g)].map((m) => m[1]), ["BPMspaceUG/x"], "Filter bpm trifft nur die feste Reihe");
});

test("orgaRows: Karten-Objekte unverändert durchgereicht, Eingabe nicht verändert", () => {
  const cards = [okCard("acme/b"), okCard("BPMspaceUG/x")];
  const rows = orgaRows(cards);
  assert.equal(rows.find((r) => r.heading === "acme")?.cards[0], cards[0]);
  assert.deepEqual(cards.map((c) => c.repo), ["acme/b", "BPMspaceUG/x"]);
});

const orgaRowHtml = (html: string, key: string) =>
  html.match(new RegExp(`<section class="orga-row" data-(?:orga|owner)="${key}">[\\s\\S]*?</section>`))?.[0] ?? "";

test("Seite: Karten stehen in Reihen ICO, MITSM, BPM mit eigener Überschrift, Zusatz-Orga danach (AK-7, AK-8)", () => {
  const html = page({ prCards: [okCard("BPMspaceUG/a"), okCard("acme/shop"), okCard("International-Certification-Org/b"), okCard("BPMspaceUG/c")] });
  const order = [...html.matchAll(/<section class="orga-row" data-(?:orga|owner)="([^"]*)">\n<h3 class="orga-heading">([^<]*)<\/h3>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(order, [["ico", "ICO"], ["mitsm", "MITSM"], ["bpm", "BPM"], ["acme", "acme"]]);
  const repos = (key: string) => [...orgaRowHtml(html, key).matchAll(/data-repo="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(repos("bpm"), ["BPMspaceUG/a", "BPMspaceUG/c"]);
  assert.deepEqual(repos("ico"), ["International-Certification-Org/b"]);
  assert.deepEqual(repos("acme"), ["acme/shop"]);
  assert.match(orgaRowHtml(html, "bpm"), /<div class="pr-cards">/, "Karten-Raster pro Reihe");
});

test("Seite: Orga ohne Repo zeigt Überschrift und „Noch keine Repos“ (DE/EN) (EC-1)", () => {
  const de = orgaRowHtml(page({ prCards: [okCard("BPMspaceUG/a")] }), "mitsm");
  assert.match(de, /<h3 class="orga-heading">MITSM<\/h3>\n<p class="empty">Noch keine Repos\.<\/p>/);
  assert.doesNotMatch(de, /pr-card/);
  const en = renderStatusPage({ jobs: [], board: null, updatedAt: NOW, stale: false, recent: [], prCards: [] }, { lang: "en" });
  assert.match(orgaRowHtml(en, "ico"), /<p class="empty">No repos yet\.<\/p>/);
});

test("Seite: ohne prCards kein PR-Abschnitt und keine Orga-Reihen", () => {
  const html = bodyOf(page());
  assert.doesNotMatch(html, /class="orga-row"/);
  assert.doesNotMatch(html, /Offene Pull Requests/);
});

// Orga-Filter per ?orga= (SF-14.3, #67).

test("parseOrgaFilter: ico/mitsm/bpm in beliebiger Schreibweise, sonst null = alle (AK-10, AK-11)", () => {
  assert.equal(parseOrgaFilter("bpm"), "bpm");
  assert.equal(parseOrgaFilter("ICO"), "ico");
  assert.equal(parseOrgaFilter("MitSM"), "mitsm");
  for (const v of ["", "acme", "BPMspaceUG", " bpm", "bpm,ico", null, undefined, 3, ["bpm"]]) assert.equal(parseOrgaFilter(v), null, String(v));
});

test("orgaFilterFromUrl: liest ?orga= aus der Request-URL, wirft nie", () => {
  assert.equal(orgaFilterFromUrl("/?orga=Bpm&lang=en"), "bpm");
  assert.equal(orgaFilterFromUrl("/?lang=en&orga=mitsm"), "mitsm");
  assert.equal(orgaFilterFromUrl("/?orga=xx"), null);
  assert.equal(orgaFilterFromUrl("/"), null);
  assert.equal(orgaFilterFromUrl(undefined), null);
  assert.equal(orgaFilterFromUrl("//%%"), null);
});

test("Server: übergibt den Orga-Filter aus ?orga= an render, ungültig oder fehlend ergibt null", async () => {
  const server = startStatusServer({ port: 0, render: async (lang, orga) => `${lang}:${orga}`, log: () => {} });
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const get = async (q: string) => (await fetch(`http://127.0.0.1:${port}/${q}`)).text();
  try {
    assert.equal(await get("?orga=BPM&lang=en"), "en:bpm");
    assert.equal(await get("?orga=acme"), "de:null");
    assert.equal(await get(""), "de:null");
  } finally {
    server.close();
  }
});

const filterCards = [okCard("BPMspaceUG/a"), okCard("International-Certification-Org/b"), okCard("acme/shop")];
const filterView = { jobs: [], board: null, updatedAt: NOW, stale: false, recent: [], prCards: filterCards };
const orgaKeys = (html: string) => [...html.matchAll(/<section class="orga-row" data-(?:orga|owner)="([^"]*)">/g)].map((m) => m[1]);

test("Seite: Orga-Filter zeigt nur die gewählte Reihe, ohne Filter alle Reihen (AK-9, AK-10)", () => {
  assert.deepEqual(orgaKeys(renderStatusPage(filterView)), ["ico", "mitsm", "bpm", "acme"]);
  assert.deepEqual(orgaKeys(renderStatusPage(filterView, { orga: "bpm" })), ["bpm"]);
  assert.deepEqual(orgaKeys(renderStatusPage(filterView, { orga: "ico" })), ["ico"]);
  assert.deepEqual(orgaKeys(renderStatusPage(filterView, { orga: null })), ["ico", "mitsm", "bpm", "acme"]);
});

test("Seite: ?orga=mitsm ohne MITSM-Repos zeigt die MITSM-Reihe mit „Noch keine Repos“ (EC-2)", () => {
  const html = renderStatusPage(filterView, { orga: "mitsm" });
  assert.deepEqual(orgaKeys(html), ["mitsm"]);
  assert.match(orgaRowHtml(html, "mitsm"), /<p class="empty">Noch keine Repos\.<\/p>/);
});

test("Seite: Orga-Filter lässt Laufende Jobs und Kürzlich beendet ungefiltert", () => {
  const jobs = [{ repo: "acme/shop", issue: "1", issueUrl: null, phase: "build", mode: "auto", runtimeMs: 0 }];
  const recent = [{ repo: "acme/shop", issue: "2", issueUrl: null, phase: "build", mode: "auto", status: "done", durationMs: 0, endedAt: "z" }];
  const html = renderStatusPage({ ...filterView, jobs, recent }, { orga: "bpm" });
  assert.equal(bodyOf(html).match(/<td>acme\/shop<\/td>/g)?.length, 2);
});

const filterBar = (html: string) => html.match(/<nav class="orga-filter"[^>]*>[\s\S]*?<\/nav>/)?.[0] ?? "";
const filterLinks = (html: string) =>
  [...filterBar(html).matchAll(/<a href="([^"]*)"( aria-current="true")?>([^<]*)<\/a>/g)].map((m) => [m[3], m[1], !!m[2]]);

test("Seite: Filter-Links Alle/ICO/MITSM/BPM in der Leiste von „Jetzt neu laden“, ohne Filter „Alle“ aktiv (AK-9, AK-12)", () => {
  const html = bodyOf(renderStatusPage(filterView));
  assert.match(html, /<div class="refresh-bar">(?:(?!<\/div>)[\s\S])*?<button type="button" id="refresh-now"(?:(?!<\/div>)[\s\S])*?<nav class="orga-filter"/);
  assert.match(filterBar(html), /<nav class="orga-filter" aria-label="Orga-Filter">/);
  assert.doesNotMatch(filterBar(html), /hidden/, "ohne JavaScript sichtbar");
  assert.deepEqual(filterLinks(html), [
    ["Alle", "?", true], ["ICO", "?orga=ico", false], ["MITSM", "?orga=mitsm", false], ["BPM", "?orga=bpm", false],
  ]);
  assert.deepEqual(filterLinks(renderStatusPage(filterView, { lang: "de" })).map((l) => l[1]),
    ["?lang=de", "?lang=de&amp;orga=ico", "?lang=de&amp;orga=mitsm", "?lang=de&amp;orga=bpm"], "gewählte Sprache bleibt erhalten");
  assert.equal(filterLinks(renderStatusPage(filterView, { lang: "en" }))[0][0], "All");
  assert.match(filterBar(renderStatusPage(filterView, { lang: "en" })), /aria-label="Organisation filter"/);
});

test("Seite: mit ?orga= ist nur dessen Link aktiv, Links behalten die gewählte Sprache, keine Links für Zusatz-Orgas (AK-10)", () => {
  assert.deepEqual(filterLinks(renderStatusPage(filterView, { lang: "en", orga: "mitsm" })), [
    ["All", "?lang=en", false], ["ICO", "?lang=en&amp;orga=ico", false], ["MITSM", "?lang=en&amp;orga=mitsm", true], ["BPM", "?lang=en&amp;orga=bpm", false],
  ]);
});

test("Seite: Sprachumschalter, Meta-Refresh, Countdown und „Jetzt neu laden“ behalten den gewählten Filter", () => {
  const html = renderStatusPage(filterView, { lang: "en", orga: "bpm" });
  assert.ok(html.includes(`<a href="?lang=de&amp;orga=bpm" lang="de"`), "Sprachumschalter");
  assert.ok(html.includes(`<noscript><meta http-equiv="refresh" content="30; url=?lang=en&amp;orga=bpm"></noscript>`), "Meta-Refresh");
  const run = runCountdown(html);
  run.button.click?.();
  assert.equal(decodeAttr(run.state.goneTo ?? ""), "?lang=en&orga=bpm", "Button");
  const timed = runCountdown(html);
  for (let i = 0; i < STATUS_REFRESH_SECONDS; i++) timed.tick();
  assert.equal(decodeAttr(timed.state.goneTo ?? ""), "?lang=en&orga=bpm", "Countdown");
  // Filter ohne gewählte Sprache: Ziel nur ?orga=…
  const noLang = renderStatusPage(filterView, { orga: "ico" });
  assert.ok(noLang.includes(`content="30; url=?orga=ico"`));
  const r = runCountdown(noLang); r.button.click?.();
  assert.equal(r.state.goneTo, "?orga=ico");
  assert.ok(noLang.includes(`<a href="?lang=en&amp;orga=ico" lang="en"`));
  assert.deepEqual(filterLinks(noLang).map((l) => l[1]), ["?", "?orga=ico", "?orga=mitsm", "?orga=bpm"], "Filter-Links ohne lang");
});

test("Seite: ohne PR-Abschnitt (keine prCards) keine Orga-Filter-Leiste", () => {
  for (const opts of [{}, { lang: "en" as const }, { orga: "bpm" as const }]) {
    const html = renderStatusPage({ jobs: [], board: null, updatedAt: NOW, stale: false, recent: [] }, opts);
    assert.doesNotMatch(html, /class="orga-filter"/);
    assert.match(html, /<div class="refresh-bar">/, "Countdown-Leiste bleibt");
  }
  assert.match(renderStatusPage(filterView), /<nav class="orga-filter"/);
});
