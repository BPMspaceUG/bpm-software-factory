// Software Factory – Statusseite (SF-1.1, SF-1.2)
// Kleiner HTTP-Server im Runner-Prozess, nur an 127.0.0.1 gebunden. Zeigt die laufenden Factory-Jobs,
// den Link zum Board und lädt sich selbst neu. Die Logik (Container-Daten → Zeilen → HTML) ist ohne Docker testbar.

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { createServer, type Server } from "node:http";

/** Neuladen der Seite (Countdown und Meta-Refresh), 30 s (SF-11 löst die 15-s-Grenze aus SF-1 AK-2 ab). */
export const STATUS_REFRESH_SECONDS = 30;
/** Standard-Port des Statusservers. Vorschauen liegen auf 4000+Slot, Apps intern auf 5000+Slot, Caddy-Admin auf 2019. */
export const DEFAULT_STATUS_PORT = 3900;
/** Wie lange ein Docker-Aufruf für die Statusseite dauern darf, bevor der letzte Stand angezeigt wird. */
export const STATUS_DOCKER_TIMEOUT_MS = 5_000;

// --- Sprache (SF-7, #28) ---
// Alle festen Texte der Seite stehen in TRANSLATIONS. Neue Abschnitte ergänzen dort ihre Schlüssel (erst DE, dann EN;
// der Typ erzwingt, dass EN jeden DE-Schlüssel hat) und holen den Text mit t(lang, key, vars).

export type Lang = "de" | "en";
/** Alle Sprachen, in der Reihenfolge des EN/DE-Umschalters. */
export const LANGS: readonly Lang[] = ["en", "de"];
export const DEFAULT_LANG: Lang = "de";

const DE = {
  "page.title": "Software Factory – Status",
  "header.title": "Software Factory",
  "lang.group": "Sprache / Language",
  "board.link": "Zum Board",
  "stale.notice": "Live-Daten sind gerade nicht aktuell (Docker antwortet nicht). Angezeigt wird der letzte erfolgreiche Stand.",
  "meta.updated": "Stand: {at}",
  "refresh.noscript": "Lädt alle {seconds} s neu.",
  "meta.never": "noch nicht ermittelt",
  "refresh.countdown": "Aktualisierung in {seconds} s",
  "refresh.now": "Jetzt neu laden",
  "jobs.title": "Laufende Jobs",
  "jobs.empty": "Keine laufenden Jobs.",
  "recent.title": "Kürzlich beendet",
  "recent.empty": "Keine beendeten Läufe in den letzten 24 Stunden.",
  "col.repo": "Repo",
  "col.issue": "Issue",
  "col.phase": "Phase",
  "col.mode": "Modus",
  "col.runtime": "Laufzeit",
  "col.result": "Ergebnis",
  "col.duration": "Dauer",
  "col.ended": "Ende",
  "runtime.underMinute": "unter 1 min",
  "footer.copyright": "© BPMspace",
  "footer.version": "Version",
  "footer.commit": "Commit",
  "footer.from": "vom",
  "footer.built": "Gebaut",
  "build.unknown": "unbekannt",
  "prs.title": "Offene Pull Requests",
  "prs.open": "{count} offen",
  "prs.none": "Kein Rückstand – keine offenen PRs.",
  "prs.error": "GitHub-Abfrage fehlgeschlagen, nächster Versuch in Kürze.",
  "prs.pending": "PRs werden geladen …",
  "orga.empty": "Noch keine Repos.",
  "orga.filter": "Orga-Filter",
  "orga.all": "Alle",
  "chip.ready": "bereit zu mergen",
  "chip.conflict": "Konflikt mit main",
  "chip.draft": "Entwurf",
  "chip.checking": "wird geprüft",
  "checks.none": "keine CI-Checks konfiguriert",
  "checks.green": "{passed}/{total} grün",
  "checks.failed": "{count} fehlgeschlagen",
  "checks.running": "{count} laufen",
  "checks.runningOne": "{count} läuft",
  "dev.open": "DEV öffnen",
} as const;

export type TextKey = keyof typeof DE;

export const TRANSLATIONS: Record<Lang, Record<TextKey, string>> = {
  de: DE,
  en: {
    "page.title": "Software Factory – Status",
    "header.title": "Software Factory",
    "lang.group": "Language / Sprache",
    "board.link": "Open board",
    "stale.notice": "Live data is currently out of date (Docker is not responding). Showing the last successful state.",
    "meta.updated": "Updated: {at}",
    "refresh.noscript": "Reloads every {seconds} s.",
    "meta.never": "not determined yet",
    "refresh.countdown": "Refreshing in {seconds} s",
    "refresh.now": "Reload now",
    "jobs.title": "Running jobs",
    "jobs.empty": "No running jobs.",
    "recent.title": "Recently finished",
    "recent.empty": "No finished runs in the last 24 hours.",
    "col.repo": "Repo",
    "col.issue": "Issue",
    "col.phase": "Phase",
    "col.mode": "Mode",
    "col.runtime": "Runtime",
    "col.result": "Result",
    "col.duration": "Duration",
    "col.ended": "Ended",
    "runtime.underMinute": "under 1 min",
    "footer.copyright": "© BPMspace",
    "footer.version": "Version",
    "footer.commit": "Commit",
    "footer.from": "from",
    "footer.built": "Built",
    "build.unknown": "unknown",
    "prs.title": "Open pull requests",
    "prs.open": "{count} open",
    "prs.none": "No backlog – no open PRs.",
    "prs.error": "GitHub request failed, retrying shortly.",
    "prs.pending": "PRs are loading …",
    "orga.empty": "No repos yet.",
    "orga.filter": "Organisation filter",
    "orga.all": "All",
    "chip.ready": "ready to merge",
    "chip.conflict": "conflict with main",
    "chip.draft": "draft",
    "chip.checking": "checking",
    "checks.none": "no CI checks configured",
    "checks.green": "{passed}/{total} passed",
    "checks.failed": "{count} failed",
    "checks.running": "{count} running",
    "checks.runningOne": "{count} running",
    "dev.open": "Open DEV",
  },
};

/** Fester Text in der Sprache; {name} wird durch vars[name] ersetzt (nicht escaped). */
export function t(lang: Lang, key: TextKey, vars: Record<string, string | number> = {}): string {
  return TRANSLATIONS[lang][key].replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}

/** Sprache aus einem Parameterwert (`?lang=`): en/de ohne Rücksicht auf Groß-/Kleinschreibung, alles andere ergibt DE. */
export function parseLang(value: unknown): Lang {
  const v = typeof value === "string" ? value.toLowerCase() : "";
  return (LANGS as readonly string[]).includes(v) ? (v as Lang) : DEFAULT_LANG;
}

/** Sprache aus der Request-URL (Pfad mit Query). Wirft nie. */
export function langFromUrl(url: string | undefined): Lang {
  try { return parseLang(new URL(url ?? "/", "http://x").searchParams.get("lang")); } catch { return DEFAULT_LANG; }
}

export const statusPort = (cfg: { statusPort?: number }) => cfg.statusPort ?? DEFAULT_STATUS_PORT;

/** Art des Board-Besitzers, wie `gh api users/<owner> --jq .type` sie liefert. */
export type OwnerType = "User" | "Organization";

/** Link zum GitHub-Projects-Board. Solange der Besitzer-Typ unbekannt ist, wird eine Organisation angenommen. */
export function boardUrl(project: { owner: string; number: number } | undefined, ownerType?: OwnerType): string | null {
  if (!project?.owner || !project.number) return null;
  const kind = ownerType === "User" ? "users" : "orgs";
  return `https://github.com/${kind}/${encodeURIComponent(project.owner)}/projects/${encodeURIComponent(String(project.number))}`;
}

/** Ermittelt den Besitzer-Typ des Boards unabhängig von der Board-Einrichtung. `resolve(owner)` fragt nur, solange der
 *  Typ für diesen Besitzer noch unbekannt ist (gleichzeitige Aufrufe teilen sich eine Anfrage), und wirft nie. Ändert sich
 *  der Besitzer in der Config, wird neu gefragt. Fehler werden einmal pro Meldung geloggt, der nächste Aufruf versucht es erneut. */
export function createOwnerType(lookup: (owner: string) => Promise<string>, log: Log) {
  let known: { owner: string; type: OwnerType } | null = null;
  let pending: { owner: string; done: Promise<void> } | null = null;
  let lastError: string | null = null;
  return {
    current: (owner: string | undefined): OwnerType | undefined => (known && known.owner === owner ? known.type : undefined),
    resolve(owner: string | undefined): Promise<void> {
      if (!owner || known?.owner === owner) return Promise.resolve();
      if (pending?.owner === owner) return pending.done;
      const done = lookup(owner)
        .then((out) => {
          const type = out.trim();
          if (type !== "User" && type !== "Organization") throw new Error(`unbekannter Besitzer-Typ: ${JSON.stringify(type)}`);
          known = { owner, type };
          lastError = null;
        })
        .catch((e) => {
          const error = String(e);
          if (error !== lastError) log("status:owner-type-error", { owner, error });
          lastError = error;
        })
        .finally(() => { if (pending?.done === done) pending = null; });
      pending = { owner, done };
      return done;
    },
  };
}

/** Container, wie `docker inspect` ihn liefert (nur die Felder, die die Statusseite braucht). */
export type InspectedContainer = {
  Name?: string;
  Config?: { Labels?: Record<string, string> | null };
  State?: { Running?: boolean; StartedAt?: string };
};

/** Rohdaten der laufenden Factory-Container: ein `docker ps`, dann ein `docker inspect` pro Container (parallel).
 *  Ist ein Container zwischen ps und inspect verschwunden (Job gerade beendet), fehlt er einfach. Jeder andere Fehler,
 *  etwa ein nicht erreichbarer Docker-Daemon, wird weitergeworfen. Das Zeitlimit setzt der Aufrufer (docker, createJobSource). */
export async function inspectFactoryContainers(docker: (args: string[]) => Promise<string>): Promise<InspectedContainer[]> {
  const ids = (await docker(["ps", "-q", "--no-trunc", "--filter", "label=software-factory=1"])).split("\n").filter(Boolean);
  const results = await Promise.allSettled(ids.map(async (id) => JSON.parse(await docker(["inspect", id]))[0] as InspectedContainer));
  const containers: InspectedContainer[] = [];
  for (const r of results) {
    if (r.status === "fulfilled") { if (r.value) containers.push(r.value); }
    else if (!/no such (object|container)/i.test(String(r.reason))) throw r.reason;
  }
  return containers;
}

/** Eine Zeile der Tabelle „Laufende Jobs“. Alle Werte sind noch nicht escaped. runtimeMs wird erst beim Rendern
 *  in der Sprache der Seite formatiert (formatRuntime). */
export type JobRow = { repo: string; issue: string; issueUrl: string | null; phase: string; mode: string; runtimeMs: number };

const issueLink = (repo: string, issue: string) =>
  /^[\w.-]+\/[\w.-]+$/.test(repo) && /^\d+$/.test(issue) ? `https://github.com/${repo}/issues/${issue}` : null;
/** Nicht-leerer Text oder endliche Zahl als Text, sonst fallback (Standard „–“). */
const orDash = (v: unknown, fallback = "–") => (typeof v === "string" && v) || (typeof v === "number" && Number.isFinite(v) ? String(v) : fallback);
/** Zeitpunkt als „YYYY-MM-DD HH:MM[:SS] UTC“. */
const utc = (ms: number, withSeconds = false) => `${new Date(ms).toISOString().replace("T", " ").slice(0, withSeconds ? 19 : 16)} UTC`;

/** Laufzeit kurz und lesbar in der Sprache: „unter 1 min“/„under 1 min“, „5 min“, „1 h 30 min“. */
export function formatRuntime(ms: number, lang: Lang): string {
  if (!Number.isFinite(ms) || ms < 60_000) return t(lang, "runtime.underMinute");
  const min = Math.floor(ms / 60_000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** Laufende Factory-Jobs: nur Container mit Label software-factory=1, nie Vorschau, Caddy oder Verbesserungs-Lauf. */
export function jobRows(containers: InspectedContainer[], now: number): JobRow[] {
  return containers
    .filter((c) => {
      const l = c.Config?.Labels ?? {};
      return c.State?.Running === true && l["software-factory"] === "1" && l["sf.preview"] !== "1" && l["sf.improve"] !== "1"
        && c.Name?.replace(/^\//, "") !== "sf-caddy";
    })
    .map((c) => {
      const l = c.Config?.Labels ?? {};
      const repo = l["sf.repo"] ?? "";
      const issue = l["sf.issue"] ?? "";
      return {
        repo, issue, issueUrl: issueLink(repo, issue), phase: orDash(l["sf.phase"]), mode: orDash(l["sf.mode"]),
        runtimeMs: now - Date.parse(c.State?.StartedAt ?? ""),
      };
    });
}

/** Zeitfenster für „Kürzlich beendet“. */
export const RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Höchstens so viele Einträge zeigt „Kürzlich beendet“. */
export const RECENT_MAX_ROWS = 200;
/** Von metrics.jsonl wird höchstens so viel vom Ende gelesen. */
export const METRICS_TAIL_BYTES = 256 * 1024;

/** Eine Zeile der Tabelle „Kürzlich beendet“. Alle Werte sind noch nicht escaped. durationMs: null = unbekannt („–“),
 *  sonst beim Rendern mit formatRuntime formatiert. */
export type RunRow = {
  repo: string; issue: string; issueUrl: string | null; phase: string; mode: string; status: string; durationMs: number | null; endedAt: string;
};

/** So weit darf ein Eintrag in der Zukunft liegen (Uhrabweichung), weiter vorne liegende fallen weg. */
export const RECENT_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/** Beendete Läufe aus dem Inhalt von metrics.jsonl: nur die letzten 24 h, neueste zuerst, höchstens RECENT_MAX_ROWS.
 *  Kaputte oder unvollständige Zeilen und Einträge mehr als RECENT_FUTURE_TOLERANCE_MS in der Zukunft werden übersprungen. */
export function recentRuns(jsonl: string, now: number): RunRow[] {
  const runs: { end: number; row: RunRow }[] = [];
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let m: any;
    try { m = JSON.parse(line); } catch { continue; }
    if (!m || typeof m !== "object" || typeof m.t !== "string" || typeof m.repo !== "string") continue;
    const end = Date.parse(m.t);
    if (!Number.isFinite(end) || now - end > RECENT_WINDOW_MS || end - now > RECENT_FUTURE_TOLERANCE_MS) continue;
    const repo = m.repo;
    const issue = orDash(m.issue, "");
    runs.push({
      end,
      row: {
        repo, issue, issueUrl: issueLink(repo, issue), phase: orDash(m.phase), mode: orDash(m.mode), status: orDash(m.status),
        durationMs: typeof m.seconds === "number" && Number.isFinite(m.seconds) ? m.seconds * 1000 : null,
        endedAt: utc(end),
      },
    });
  }
  return runs.sort((a, b) => b.end - a.end).slice(0, RECENT_MAX_ROWS).map((r) => r.row);
}

/** Liest höchstens maxBytes vom Ende einer Datei. Wurde abgeschnitten, fällt die angeschnittene erste Zeile weg.
 *  Fehlt die Datei oder ist sie nicht lesbar, kommt leerer Text zurück. Wirft nie. */
export function readTail(path: string, maxBytes: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    let read = 0;
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, start + read);
      if (n <= 0) break;
      read += n;
    }
    const content = buf.subarray(0, read).toString("utf8");
    if (start === 0) return content;
    const nl = content.indexOf("\n");
    return nl < 0 ? "" : content.slice(nl + 1);
  } catch {
    return "";
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch {}
  }
}

export type JobSnapshot = Pick<StatusView, "jobs" | "updatedAt" | "stale">;

/** Liefert bei jedem Aufruf den aktuellen Stand der laufenden Jobs. Schlägt Docker fehl oder dauert länger als
 *  timeoutMs, bleibt der letzte erfolgreiche Stand stehen und wird als veraltet markiert (EC-2). Wirft nie. */
export function createJobSource(opts: { inspect: () => Promise<InspectedContainer[]>; timeoutMs?: number; now?: () => number }) {
  const now = opts.now ?? Date.now;
  let last: { jobs: JobRow[]; updatedAt: number } | null = null;
  return async (): Promise<JobSnapshot> => {
    try {
      const containers = await withTimeout(opts.inspect(), opts.timeoutMs ?? STATUS_DOCKER_TIMEOUT_MS);
      const t = now();
      last = { jobs: jobRows(containers, t), updatedAt: t };
      return { ...last, stale: false };
    } catch {
      return { jobs: last?.jobs ?? [], updatedAt: last?.updatedAt ?? null, stale: true };
    }
  };
}

/** Wartet höchstens ms auf p, sonst Fehler "Zeitlimit". Der Timer wird in jedem Fall aufgeräumt. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Zeitlimit")), ms); })])
    .finally(() => clearTimeout(timer));
}

// --- PR-Dashboard (SF-7, #29) ---
// Pro Repo aus `repos` eine Karte mit den offenen PRs. GitHub wird über `gh` im Runner-Prozess gefragt, getrennt von
// den Seitenaufrufen getaktet (createPrSource); die Seite rendert immer nur den zuletzt geholten Stand.

/** Merge-Status-Chip eines offenen PRs: bereit zu mergen / Konflikt mit main / Entwurf / wird geprüft. */
export type PrMergeState = "ready" | "conflict" | "draft" | "checking";

/** CI-Checks des PR-Heads (SF-7, #30). total 0 = keine CI-Checks konfiguriert. passed + failed + running = total. */
export type ChecksSummary = { total: number; passed: number; failed: number; running: number };

/** Ein offener PR, wie die Karte ihn zeigt. Alle Werte sind noch nicht escaped. */
export type OpenPr = { number: number; title: string; url: string; state: PrMergeState; checks: ChecksSummary };

/** Felder für `gh pr list --json`. Neue Angaben pro PR hier ergänzen und in fetchOpenPrs abbilden. */
export const PR_LIST_FIELDS = ["number", "title", "url", "isDraft", "mergeable", "statusCheckRollup"];

/** Abschlüsse eines CheckRuns, die nicht als Fehler zählen (übersprungen/neutral zählt als grün). */
const CHECK_RUN_OK = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);

/** Zusammenfassung aus `statusCheckRollup`. CheckRun: nicht COMPLETED = läuft, sonst SUCCESS/SKIPPED/NEUTRAL = grün,
 *  jeder andere Abschluss = fehlgeschlagen. StatusContext: SUCCESS = grün, PENDING/EXPECTED = läuft, sonst fehlgeschlagen.
 *  Keine Liste = keine Checks. */
export function checksSummary(rollup: unknown): ChecksSummary {
  const sum: ChecksSummary = { total: 0, passed: 0, failed: 0, running: 0 };
  if (!Array.isArray(rollup)) return sum;
  for (const c of rollup) {
    if (!c || typeof c !== "object") continue;
    let kind: "passed" | "failed" | "running";
    const type = (c as any).__typename;
    if (type === "StatusContext" || (type !== "CheckRun" && "state" in c && !("status" in c))) {
      const state = (c as any).state;
      kind = state === "SUCCESS" ? "passed" : state === "PENDING" || state === "EXPECTED" ? "running" : "failed";
    } else {
      const { status, conclusion } = c as any;
      kind = status !== "COMPLETED" ? "running" : CHECK_RUN_OK.has(conclusion) ? "passed" : "failed";
    }
    sum.total++;
    sum[kind]++;
  }
  return sum;
}
/** Höchstens so viele offene PRs pro Repo werden geholt. */
export const PR_LIST_LIMIT = 100;

/** Chip aus den Rohwerten von GitHub. Ein Draft ist immer „Entwurf“; solange GitHub die Mergebarkeit noch berechnet
 *  (UNKNOWN) oder ein unbekannter Wert kommt, „wird geprüft“. */
export function prMergeState(pr: { isDraft?: unknown; mergeable?: unknown }): PrMergeState {
  if (pr.isDraft === true) return "draft";
  if (pr.mergeable === "MERGEABLE") return "ready";
  if (pr.mergeable === "CONFLICTING") return "conflict";
  return "checking";
}

/** Offene PRs (inkl. Drafts) eines Repos über `gh pr list`. `gh(args)` liefert stdout oder wirft (Fehler, Rate-Limit,
 *  Zeitlimit). Eine Antwort, die keine Liste ist, ist ebenfalls ein Fehler. */
export async function fetchOpenPrs(gh: (args: string[]) => Promise<string>, repo: string): Promise<OpenPr[]> {
  const out = await gh(["pr", "list", "--repo", repo, "--state", "open", "--limit", String(PR_LIST_LIMIT), "--json", PR_LIST_FIELDS.join(",")]);
  const list = JSON.parse(out);
  if (!Array.isArray(list)) throw new Error("unerwartete Antwort von GitHub");
  return list.map((p: any) => ({
    number: Number(p?.number), title: String(p?.title ?? ""), url: String(p?.url ?? ""), state: prMergeState(p ?? {}),
    checks: checksSummary(p?.statusCheckRollup),
  }));
}

/** Karte eines Repos: noch nie abgefragt, zuletzt erfolgreich oder zuletzt fehlgeschlagen. */
export type RepoPrCard =
  | { repo: string; status: "pending" }
  | { repo: string; status: "ok"; prs: OpenPr[] }
  | { repo: string; status: "error"; error: string };

/** Mindestabstand zwischen zwei GitHub-Abfragen pro Repo. */
export const PR_FETCH_INTERVAL_MS = 60_000;
/** Zeitlimit einer GitHub-Abfrage für die PR-Karten. Durchgesetzt vom Aufrufer (main.ts beendet den gh-Prozess). */
export const PR_FETCH_TIMEOUT_MS = 30_000;

/** Hält den zuletzt geholten PR-Stand pro Repo. tick() fragt jedes Repo aus repos(), dessen letzter Versuch mindestens
 *  intervalMs zurückliegt und das gerade nicht abgefragt wird (Fehler zählen als Versuch, nächster Versuch im nächsten
 *  Zyklus). Repos, die nicht mehr in repos() stehen, werden vergessen. cards() liest nur den Stand, fragt nie GitHub und
 *  wirft nie. Fehler betreffen nur das eine Repo. Das Zeitlimit liegt bei fetch (PR_FETCH_TIMEOUT_MS): eine hängende
 *  Abfrage blockiert nur ihr eigenes Repo. */
export function createPrSource(opts: {
  repos: () => string[]; fetch: (repo: string) => Promise<OpenPr[]>; log: Log;
  now?: () => number; intervalMs?: number;
}) {
  const now = opts.now ?? Date.now;
  const interval = opts.intervalMs ?? PR_FETCH_INTERVAL_MS;
  const state = new Map<string, { card: RepoPrCard; attemptAt: number | null; busy: boolean }>();
  const entry = (repo: string) => {
    let e = state.get(repo);
    if (!e) state.set(repo, e = { card: { repo, status: "pending" }, attemptAt: null, busy: false });
    return e;
  };

  async function refresh(repo: string) {
    const e = entry(repo);
    e.busy = true;
    e.attemptAt = now();
    try {
      e.card = { repo, status: "ok", prs: await opts.fetch(repo) };
    } catch (err) {
      const error = String(err instanceof Error ? err.message : err).slice(0, 300);
      if (e.card.status !== "error" || e.card.error !== error) opts.log("status:prs-error", { repo, error });
      e.card = { repo, status: "error", error };
    } finally {
      e.busy = false;
    }
  }

  return {
    async tick(): Promise<void> {
      const nowMs = now();
      const repos = opts.repos();
      for (const repo of state.keys()) if (!repos.includes(repo)) state.delete(repo);
      const due = repos.filter((repo) => {
        const e = entry(repo);
        return !e.busy && (e.attemptAt === null || nowMs - e.attemptAt >= interval);
      });
      await Promise.all(due.map(refresh));
    },
    cards: (): RepoPrCard[] => opts.repos().map((repo) => state.get(repo)?.card ?? { repo, status: "pending" }),
  };
}

// --- DEV-Links (SF-7, #30) ---
// Pro Repo optional ein Link auf die DEV-Umgebung, aus runner/dev-links.json (Objekt Repo → URL), nicht aus config.json.

/** Nur absolute http(s)-URLs mit Host werden als Link ausgegeben. */
export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const u = new URL(value);
    return (u.protocol === "http:" || u.protocol === "https:") && !!u.hostname;
  } catch {
    return false;
  }
}

/** DEV-Links aus der Zuordnungsdatei. `read()` liefert den Dateiinhalt oder wirft. Fehlende oder kaputte Datei (kein
 *  JSON-Objekt) ergibt keine Links; Einträge, die keine http(s)-URL sind, fallen weg. Wirft nie. */
export function readDevLinks(read: () => string): Record<string, string> {
  let data: unknown;
  try { data = JSON.parse(read()); } catch { return {}; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const links: Record<string, string> = {};
  for (const [repo, url] of Object.entries(data)) if (isHttpUrl(url)) links[repo] = url;
  return links;
}

/** Escaped Text für HTML-Inhalt und Attributwerte. */
export const escapeHtml = (s: unknown) => String(s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Alles, was die Seite anzeigt: laufende Jobs, Board-Link, Stand der Live-Daten und „Kürzlich beendet“. */
export type StatusView = {
  jobs: JobRow[];
  board: string | null;
  /** Zeitpunkt des angezeigten Stands (ms seit Epoch), null = noch nie erfolgreich ermittelt */
  updatedAt: number | null;
  /** true: Docker hat zuletzt nicht (rechtzeitig) geantwortet, angezeigt wird der letzte erfolgreiche Stand */
  stale: boolean;
  /** Beendete Läufe der letzten 24 h aus metrics.jsonl, neueste zuerst (SF-1.2) */
  recent: RunRow[];
  /** Eine Karte pro Repo aus `repos` mit den offenen PRs, aus createPrSource().cards() (SF-7, #29). Ohne Angabe kein Abschnitt. */
  prCards?: RepoPrCard[];
  /** DEV-Link pro Repo aus readDevLinks() (SF-7, #30). Repos ohne Eintrag zeigen keinen Button. */
  devLinks?: Record<string, string>;
};

const section = (title: string, body: string) => `<section>\n<h2>${escapeHtml(title)}</h2>\n${body}\n</section>`;

/** Links nach außen (GitHub, DEV) öffnen in neuem Tab, damit die Statusseite offen bleibt (SF-10). */
const NEW_TAB = ` target="_blank" rel="noopener noreferrer"`;

const issueCell = (r: { issue: string; issueUrl: string | null }) =>
  r.issueUrl ? `<a href="${escapeHtml(r.issueUrl)}"${NEW_TAB}>#${escapeHtml(r.issue)}</a>` : `#${escapeHtml(r.issue)}`;


const table = (lang: Lang, cols: TextKey[], rows: string[]) =>
  `<div class="scroll"><table>\n<thead><tr>${cols.map((c) => `<th>${escapeHtml(t(lang, c))}</th>`).join("")}</tr></thead>\n<tbody>\n${rows.join("\n")}\n</tbody>\n</table></div>`;

function jobsSection(lang: Lang, jobs: JobRow[]): string {
  const title = t(lang, "jobs.title");
  if (!jobs.length) return section(title, `<p class="empty">${escapeHtml(t(lang, "jobs.empty"))}</p>`);
  const rows = jobs.map((j) =>
    `<tr><td>${escapeHtml(j.repo)}</td><td>${issueCell(j)}</td><td>${escapeHtml(j.phase)}</td><td>${escapeHtml(j.mode)}</td><td>${escapeHtml(formatRuntime(j.runtimeMs, lang))}</td></tr>`);
  return section(title, table(lang, ["col.repo", "col.issue", "col.phase", "col.mode", "col.runtime"], rows));
}

function recentSection(lang: Lang, runs: RunRow[]): string {
  const title = t(lang, "recent.title");
  if (!runs.length) return section(title, `<p class="empty">${escapeHtml(t(lang, "recent.empty"))}</p>`);
  const rows = runs.map((r) =>
    `<tr><td>${escapeHtml(r.repo)}</td><td>${issueCell(r)}</td><td>${escapeHtml(r.phase)}</td><td>${escapeHtml(r.mode)}</td>`
      + `<td>${escapeHtml(r.status)}</td><td>${escapeHtml(r.durationMs === null ? "–" : formatRuntime(r.durationMs, lang))}</td><td>${escapeHtml(r.endedAt)}</td></tr>`);
  return section(title, table(lang, ["col.repo", "col.issue", "col.phase", "col.mode", "col.result", "col.duration", "col.ended"], rows));
}

const CHIP_TEXT: Record<PrMergeState, TextKey> = {
  ready: "chip.ready", conflict: "chip.conflict", draft: "chip.draft", checking: "chip.checking",
};

/** Checks-Zusammenfassung eines PRs: „3/3 grün“, gemischt „1/3 grün · 1 fehlgeschlagen · 1 läuft“ (grün und Gesamtzahl
 *  bleiben sichtbar) oder „keine CI-Checks konfiguriert“. */
function checksBadge(lang: Lang, c: ChecksSummary): string {
  if (!c.total) return `<span class="checks none">${escapeHtml(t(lang, "checks.none"))}</span>`;
  const cls = c.failed ? "failed" : c.running ? "running" : "ok";
  const text = [
    t(lang, "checks.green", { passed: c.passed, total: c.total }),
    c.failed && t(lang, "checks.failed", { count: c.failed }),
    c.running && t(lang, c.running === 1 ? "checks.runningOne" : "checks.running", { count: c.running }),
  ].filter(Boolean).join(" · ");
  return `<span class="checks ${cls}">${escapeHtml(text)}</span>`;
}

/** Organisation eines Repo-Strings `<owner>/<repo>`: Teil vor dem ersten „/“, ohne „/“ der ganze String (SF-14 EC-3). */
export function orgaOf(repo: string): string {
  const i = repo.indexOf("/");
  return i < 0 ? repo : repo.slice(0, i);
}

/** Schlüssel der festen Orga-Reihen (auch Wert von `?orga=`), wie Lang/LANGS. */
export type OrgaKey = "ico" | "mitsm" | "bpm";

/** Eine bekannte Organisation: Reihen-Schlüssel, Kürzel (Kartenkopf und Reihen-Überschrift) und GitHub-Besitzer;
 *  owner null = Besitzer noch unbekannt, die Reihe bleibt dann leer. */
export type Orga = { key: OrgaKey; abbr: string; owner: string | null };

/** Die bekannten Organisationen in der Reihenfolge der festen PR-Reihen (SF-14 AK-1, AK-7). Einzige Quelle für Kürzel und Reihen. */
export const ORGAS: readonly Orga[] = Object.freeze([
  { key: "ico", abbr: "ICO", owner: "International-Certification-Org" },
  { key: "mitsm", abbr: "MITSM", owner: null },
  { key: "bpm", abbr: "BPM", owner: "BPMspaceUG" },
] as const);

/** Schlüssel der festen Orga-Reihen in Reihenfolge. */
export const ORGA_KEYS: readonly OrgaKey[] = Object.freeze(ORGAS.map((o) => o.key));

/** Bekannte Organisation zu einem GitHub-Besitzer (exakter Name), sonst undefined. */
function orgaByOwner(owner: string): Orga | undefined {
  return ORGAS.find((o) => o.owner !== null && o.owner === owner);
}

/** Anzeigename im Kartenkopf: `BPM/<repo>`, `ICO/<repo>`; unbekannte Orga oder Repo ohne „/“ unverändert (SF-14 AK-1–AK-3). */
export function repoLabel(repo: string): string {
  const owner = orgaOf(repo);
  const orga = owner === repo ? undefined : orgaByOwner(owner);
  return orga ? orga.abbr + repo.slice(owner.length) : repo;
}

/** Eine Reihe PR-Karten: key = Schlüssel einer festen Reihe (auch für `?orga=`), null für eine Zusatz-Orga;
 *  heading = Kürzel bzw. Name der Zusatz-Orga; Karten in `repos`-Reihenfolge. */
export type OrgaRow = { key: OrgaKey | null; heading: string; cards: RepoPrCard[] };

/** Gruppiert die Karten in Reihen: zuerst die festen Reihen aus ORGAS (auch leer, EC-1), dann jede weitere Orga
 *  in der Reihenfolge ihres ersten Auftretens (AK-8, EC-3). Feste Reihen erreicht nur die Besitzer-Zuordnung:
 *  eine unbekannte Orga, die z. B. „bpm“ heißt, bekommt eine eigene Reihe. */
export function orgaRows(cards: readonly RepoPrCard[]): OrgaRow[] {
  const fixed = new Map<OrgaKey, OrgaRow>(ORGAS.map((o) => [o.key, { key: o.key, heading: o.abbr, cards: [] }]));
  const extra = new Map<string, OrgaRow>();
  for (const c of cards) {
    const owner = orgaOf(c.repo);
    const known = owner === c.repo ? undefined : orgaByOwner(owner);
    let row = known ? fixed.get(known.key) : extra.get(owner);
    if (!row) extra.set(owner, row = { key: null, heading: owner, cards: [] });
    row.cards.push(c);
  }
  return [...fixed.values(), ...extra.values()];
}

/** Orga-Filter aus einem Parameterwert (`?orga=`, SF-14.3): ein Schlüssel aus ORGA_KEYS ohne Rücksicht auf
 *  Groß-/Kleinschreibung, alles andere ergibt null = alle Reihen (AK-11, analog zu parseLang). */
export function parseOrgaFilter(value: unknown): OrgaKey | null {
  const v = typeof value === "string" ? value.toLowerCase() : "";
  return (ORGA_KEYS as readonly string[]).includes(v) ? (v as OrgaKey) : null;
}

/** Orga-Filter aus der Request-URL (Pfad mit Query). Wirft nie. */
export function orgaFilterFromUrl(url: string | undefined): OrgaKey | null {
  try { return parseOrgaFilter(new URL(url ?? "/", "http://x").searchParams.get("orga")); } catch { return null; }
}

function prCard(lang: Lang, c: RepoPrCard, devLinks: Record<string, string>): string {
  // SF-14 AK-5/AK-6: nur bei „ok“ ein Badge mit der nackten Zahl (auch 0); „N offen“ bleibt als Tooltip/Screenreader-Text.
  const count = c.status === "ok" ? escapeHtml(t(lang, "prs.open", { count: c.prs.length })) : "";
  const open = c.status === "ok"
    ? `<span class="badge-count" aria-label="${count}" title="${count}">${c.prs.length}</span>` : "";
  const dev = Object.hasOwn(devLinks, c.repo) && isHttpUrl(devLinks[c.repo])
    ? `<a class="dev-link" href="${escapeHtml(devLinks[c.repo])}"${NEW_TAB}>${escapeHtml(t(lang, "dev.open"))}</a>` : "";
  const head = `<header><h4 title="${escapeHtml(c.repo)}">${escapeHtml(repoLabel(c.repo))}</h4>${dev}${open}</header>`;
  let body: string;
  if (c.status === "pending") body = `<p class="empty">${escapeHtml(t(lang, "prs.pending"))}</p>`;
  else if (c.status === "error") {
    body = `<p class="pr-error">${escapeHtml(t(lang, "prs.error"))}</p><p class="pr-error-detail"><code>${escapeHtml(c.error)}</code></p>`;
  } else if (!c.prs.length) body = `<p class="calm">${escapeHtml(t(lang, "prs.none"))}</p>`;
  else {
    body = `<ul>\n${c.prs.map((p) =>
      `<li>#${escapeHtml(p.number)} <a href="${escapeHtml(p.url)}"${NEW_TAB}>${escapeHtml(p.title)}</a> `
        + `<span class="chip ${p.state}">${escapeHtml(t(lang, CHIP_TEXT[p.state]))}</span> ${checksBadge(lang, p.checks)}</li>`).join("\n")}\n</ul>`;
  }
  return `<article class="pr-card ${c.status}" data-repo="${escapeHtml(c.repo)}">${head}\n${body}\n</article>`;
}

function prSection(lang: Lang, cards: RepoPrCard[] | undefined, devLinks: Record<string, string>, orga: OrgaKey | null): string {
  if (!cards) return "";
  const rows = orgaRows(cards).filter((r) => !orga || r.key === orga).map((r) => {
    const body = r.cards.length
      ? `<div class="pr-cards">\n${r.cards.map((c) => prCard(lang, c, devLinks)).join("\n")}\n</div>`
      : `<p class="empty">${escapeHtml(t(lang, "orga.empty"))}</p>`;
    const attr = r.key ? `data-orga="${r.key}"` : `data-owner="${escapeHtml(r.heading)}"`;
    return `<section class="orga-row" ${attr}>\n<h3 class="orga-heading">${escapeHtml(r.heading)}</h3>\n${body}\n</section>`;
  });
  return section(t(lang, "prs.title"), rows.join("\n"));
}

/** Logo von bpmspace.com, wie im Taildash-Vertrag (bpm-taildash src/Layout.php). */
export const BPMSPACE_LOGO = "https://www.bpmspace.com/assets/img/bpmspace_weblogo.png";

/** Relative URL dieser Seite mit explizit gewählter Sprache und Orga-Filter (SF-14.3), z. B. `?lang=en&orga=bpm`;
 *  ohne beides leer (= dieselbe URL). Einziger Baustein für Links und Neuladen-Ziele. Nicht escaped. */
function pageUrl(lang: Lang | undefined, orga: OrgaKey | null): string {
  const q = [lang && `lang=${lang}`, orga && `orga=${orga}`].filter(Boolean).join("&");
  return q ? `?${q}` : "";
}

/** EN/DE-Umschalter wie Lang::switcher() in bpm-taildash: Links auf dieselbe Seite mit `?lang=`, aktive Sprache markiert;
 *  ein gewählter Orga-Filter bleibt erhalten. */
function langSwitcher(lang: Lang, orga: OrgaKey | null): string {
  const names: Record<Lang, string> = { en: "English", de: "Deutsch" };
  const links = LANGS.map((l) =>
    `<a href="${escapeHtml(pageUrl(l, orga))}" lang="${l}" hreflang="${l}" title="${names[l]}"${l === lang ? ` aria-current="true"` : ""}>${l.toUpperCase()}</a>`);
  return `<div class="langs" role="group" aria-label="${escapeHtml(t(lang, "lang.group"))}">${links.join("")}</div>`;
}

/** Header nach Layout::header() aus bpm-taildash, ohne Navigation und Viewer-Anzeige. */
function siteHeader(lang: Lang, orga: OrgaKey | null): string {
  return `<header class="site-header">`
    + `<a href="?lang=${lang}"><img src="${BPMSPACE_LOGO}" alt="BPMspace"></a>`
    + `<h1>${escapeHtml(t(lang, "header.title"))}</h1>`
    + langSwitcher(lang, orga)
    + `</header>`;
}

/** Was läuft, für den Footer. null = unbekannt (kein git o. Ä.), angezeigt als t(lang, "build.unknown"). */
export type BuildInfo = { version: string | null; sha: string | null; commitDate: string | null; buildDate: string | null };

/** Build-Info des Runners. Der Runner läuft ohne Build direkt aus dem Git-Checkout: Version, Commit und Commit-Datum
 *  kommen aus git, als Build-Datum gilt der Start (startedAt). Einmal beim Start aufrufen. `git(args)` liefert die
 *  Ausgabe oder wirft; jeder Fehler ergibt für diesen Wert null. Wirft nie. */
export function readBuildInfo(git: (args: string[]) => string, startedAt: number): BuildInfo {
  const ask = (...args: string[]) => { try { return git(args).trim() || null; } catch { return null; } };
  const committed = Date.parse(ask("log", "-1", "--format=%cI") ?? "");
  return {
    version: ask("describe", "--always"),
    sha: ask("rev-parse", "--short", "HEAD"),
    commitDate: Number.isFinite(committed) ? utc(committed) : null,
    buildDate: utc(startedAt),
  };
}

/** Footer nach Layout::footer() aus bpm-taildash. */
function siteFooter(lang: Lang, build: BuildInfo | undefined): string {
  const v = (s: string | null | undefined) => escapeHtml(s ?? t(lang, "build.unknown"));
  return `<footer class="site-footer">`
    + `<img src="${BPMSPACE_LOGO}" alt="BPMspace">`
    + `<span>${escapeHtml(t(lang, "footer.copyright"))}</span>`
    + `<span>${escapeHtml(t(lang, "footer.version"))} <code>${v(build?.version)}</code></span>`
    + `<span>${escapeHtml(t(lang, "footer.commit"))} <code>${v(build?.sha)}</code> ${escapeHtml(t(lang, "footer.from"))} ${v(build?.commitDate)}</span>`
    + `<span>${escapeHtml(t(lang, "footer.built"))} ${v(build?.buildDate)}</span>`
    + `</footer>`;
}

/** Orga-Filter (SF-14.3) in der Leiste von „Jetzt neu laden“: echte Links „Alle“ und je fester Orga-Reihe; `lang`
 *  nur bei explizit gewählter Sprache (wie Countdown und Meta-Refresh), „Alle“ ohne alles ist `?`. Der aktive trägt
 *  aria-current. Ohne JavaScript sichtbar, gefiltert wird serverseitig. */
function orgaFilter(lang: Lang, chosen: Lang | undefined, orga: OrgaKey | null): string {
  const link = (key: OrgaKey | null, label: string) =>
    `<a href="${escapeHtml(pageUrl(chosen, key) || "?")}"${key === orga ? ` aria-current="true"` : ""}>${escapeHtml(label)}</a>`;
  const links = [link(null, t(lang, "orga.all")), ...ORGAS.map((o) => link(o.key, o.abbr))];
  return `<nav class="orga-filter" aria-label="${escapeHtml(t(lang, "orga.filter"))}">${links.join("")}</nav>\n`;
}

/** Sichtbarer Countdown bis zum Neuladen (#31), direkt unter dem Header (SF-11). Ohne JavaScript bleibt er verborgen, dann steht in derselben Leiste ein <noscript>-Hinweis
 *  und der Meta-Refresh in <noscript> lädt neu; mit JavaScript ist der Meta-Refresh wirkungslos, also lädt nur das Skript neu (kein doppeltes Neuladen).
 *  Ziel wie beim Meta-Refresh: mit gewählter Sprache und/oder Orga-Filter `?lang=…&orga=…`, sonst dieselbe URL. Die Seite hat keine CSP, Inline-Skript läuft.
 *  Daneben der Button „Jetzt neu laden“ (SF-11.2): lädt sofort zum selben Ziel neu; ohne JavaScript bleibt er wie der Countdown verborgen.
 *  filterBar: Orga-Filter-Leiste anzeigen, nur wenn es einen PR-Abschnitt gibt. */
function refreshCountdown(lang: Lang, chosen: Lang | undefined, orga: OrgaKey | null, filterBar: boolean): string {
  const target = pageUrl(chosen, orga);
  const url = target ? ` data-url="${escapeHtml(target)}"` : "";
  return `<div class="refresh-bar">\n`
    + `<p id="refresh-countdown" class="meta" hidden data-seconds="${STATUS_REFRESH_SECONDS}" data-text="${escapeHtml(t(lang, "refresh.countdown"))}"${url}>`
    + `${escapeHtml(t(lang, "refresh.countdown", { seconds: STATUS_REFRESH_SECONDS }))}</p>\n`
    + `<button type="button" id="refresh-now" class="refresh-now" hidden>${escapeHtml(t(lang, "refresh.now"))}</button>\n`
    + `<noscript><p class="meta">${escapeHtml(t(lang, "refresh.noscript", { seconds: STATUS_REFRESH_SECONDS }))}</p></noscript>\n`
    + (filterBar ? orgaFilter(lang, chosen, orga) : "")
    + `</div>\n`
    + `<script id="refresh-countdown-script">(function () {
  var el = document.getElementById("refresh-countdown");
  if (!el) return;
  var left = Number(el.getAttribute("data-seconds")), text = el.getAttribute("data-text"), url = el.getAttribute("data-url");
  function show() { el.textContent = text.replace("{seconds}", String(left)); }
  function go() { if (url) location.assign(url); else location.reload(); }
  show();
  el.hidden = false;
  var btn = document.getElementById("refresh-now");
  if (btn) { btn.hidden = false; btn.addEventListener("click", function () { btn.disabled = true; clearInterval(timer); go(); }); }
  var timer = setInterval(function () {
    left--;
    if (left > 0) { show(); return; }
    clearInterval(timer);
    go();
  }, 1000);
})();</script>`;
}

/** Optionen der Seite. lang: ohne Angabe DE, der Meta-Refresh lädt dann einfach dieselbe URL neu.
 *  build: aus readBuildInfo, ohne Angabe zeigt der Footer überall „unbekannt“.
 *  orga: Orga-Filter aus parseOrgaFilter (SF-14.3), zeigt nur diese PR-Reihe; null/ohne Angabe = alle Reihen. */
export type PageOptions = { lang?: Lang; build?: BuildInfo; orga?: OrgaKey | null };

export function renderStatusPage(view: StatusView, opts: PageOptions = {}): string {
  const lang = opts.lang ?? DEFAULT_LANG;
  const updated = view.updatedAt === null ? t(lang, "meta.never") : utc(view.updatedAt, true);
  const notice = view.stale ? `<p class="stale">${escapeHtml(t(lang, "stale.notice"))}</p>` : "";
  const board = view.board ? `<p><a href="${escapeHtml(view.board)}"${NEW_TAB}>${escapeHtml(t(lang, "board.link"))}</a></p>` : "";
  const orga = opts.orga ?? null;
  const target = pageUrl(opts.lang, orga);
  const refresh = target ? `${STATUS_REFRESH_SECONDS}; url=${escapeHtml(target)}` : String(STATUS_REFRESH_SECONDS);
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<noscript><meta http-equiv="refresh" content="${refresh}"></noscript>
<title>${escapeHtml(t(lang, "page.title"))}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@700;800&amp;family=Public+Sans:wght@400;500;600;700&amp;family=IBM+Plex+Mono:wght@400;500;600&amp;display=swap">
<style>
:root {
  color-scheme: dark light;
  --bg: #12171c; --surface: #1a2127; --surface-2: #212830; --line: rgba(255,255,255,.09);
  --ink: #edf1f3; --ink-dim: #93a1ab; --ink-faint: #5c6a74;
  --accent: #52bcc8; --good: #74d183; --good-bg: rgba(116,209,131,.14);
  --warn: #e3ab52; --warn-bg: rgba(227,171,82,.14);
}
@media (prefers-color-scheme: light) {
  :root {
    --bg: #eef1f2; --surface: #ffffff; --surface-2: #f4f6f7; --line: rgba(20,33,38,.1);
    --ink: #16232a; --ink-dim: #55666e; --ink-faint: #8b9aa1;
    --accent: #1b7986; --good: #2f8f49; --good-bg: rgba(47,143,73,.12);
    --warn: #a4680c; --warn-bg: rgba(164,104,12,.12);
  }
}
body { font-family: 'Public Sans', system-ui, sans-serif; margin: 2rem; color: var(--ink); background: var(--bg); }
a { color: var(--accent); }
@media (max-width: 600px) { body { margin: 1rem; } }
.site-header { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem 1.5rem; padding: 0 0 .75rem; margin: 0 0 .75rem; border-bottom: 3px solid var(--accent); }
.site-header > a { min-width: 0; max-width: 100%; }
.site-header img { display: block; max-height: 64px; max-width: 100%; }
.site-header h1 { margin: 0; font-family: 'Big Shoulders Display', system-ui, sans-serif; font-size: 2rem; font-weight: 800; letter-spacing: .01em; line-height: 1.1; }
.langs { margin-left: auto; display: inline-flex; border: 1px solid var(--line); border-radius: 4px; overflow: hidden; }
.langs a { padding: .2rem .55rem; color: var(--ink-dim); font-size: .8rem; font-weight: 600; text-decoration: none; }
.langs a + a { border-left: 1px solid var(--line); }
.langs a:hover { color: var(--ink); background: var(--surface-2); }
.langs a[aria-current="true"] { color: var(--bg); background: var(--accent); }
.site-footer { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem 1rem; margin: 2rem 0 0; padding: .75rem 0 0; border-top: 1px solid var(--line); color: var(--ink-dim); font-size: .8rem; overflow-wrap: anywhere; }
.site-footer img { height: 20px; }
.site-footer code { color: var(--ink); }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; }
th, td { text-align: left; padding: .3rem .8rem; border-bottom: 1px solid var(--line); }
.stale { color: var(--warn); font-size: .9rem; }
.meta, .empty { color: var(--ink-dim); font-size: .9rem; }
.refresh-bar { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem 1rem; margin: 1rem 0; }
.refresh-bar .meta { margin: 0; }
.refresh-now { font: inherit; font-size: .8rem; padding: .2rem .6rem; color: var(--ink); background: var(--surface-2); border: 1px solid var(--ink-dim); border-radius: 4px; cursor: pointer; }
.orga-filter { display: inline-flex; border: 1px solid var(--line); border-radius: 4px; overflow: hidden; }
.orga-filter a { padding: .2rem .55rem; color: var(--ink-dim); font-size: .8rem; font-weight: 600; text-decoration: none; }
.orga-filter a + a { border-left: 1px solid var(--line); }
.orga-filter a:hover { color: var(--ink); background: var(--surface-2); }
.orga-filter a[aria-current="true"] { color: var(--bg); background: var(--accent); }
.orga-row + .orga-row { margin-top: 1.5rem; }
.orga-heading { margin: 0 0 .6rem; font-family: 'Big Shoulders Display', system-ui, sans-serif; font-size: 1.1rem; font-weight: 800; letter-spacing: .06em; color: var(--ink-dim); }
.pr-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 22rem), 1fr)); gap: 1rem; }
.pr-card { border: 1px solid var(--line); border-radius: 12px; padding: 1.15rem 1.2rem 1.3rem; background: var(--surface); min-width: 0; }
.pr-card.error { border-color: var(--warn); background: var(--warn-bg); }
.pr-card header { display: flex; align-items: center; gap: .5rem; }
.pr-card h4 { margin: 0; font-family: 'Big Shoulders Display', system-ui, sans-serif; font-size: 1.35rem; font-weight: 700; letter-spacing: .01em; line-height: 1.15; flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pr-card .badge-count { font-family: 'IBM Plex Mono', system-ui, sans-serif; display: inline-block; flex-shrink: 0; min-width: 1.6rem; padding: .2rem .5rem; box-sizing: border-box; border-radius: 999px; background: var(--accent); color: var(--bg); font-size: .85rem; font-weight: 600; line-height: 1.2; text-align: center; white-space: nowrap; }
.pr-card ul { list-style: none; margin: .5rem 0 0; padding: 0; }
.pr-card li { font-family: 'IBM Plex Mono', system-ui, sans-serif; padding: .3rem 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
.pr-card li:first-child { border-top: 0; }
.pr-card li a { font-family: 'Public Sans', system-ui, sans-serif; }
.calm { color: var(--good); font-size: .9rem; }
.pr-error { color: var(--warn); font-size: .9rem; margin-bottom: .25rem; }
.pr-error-detail { margin-top: 0; font-size: .8rem; color: var(--ink-dim); overflow-wrap: anywhere; }
.chip { font-family: 'IBM Plex Mono', system-ui, sans-serif; display: inline-block; padding: .14rem .5rem; border-radius: 999px; font-size: .75rem; font-weight: 600; white-space: nowrap; }
.chip.ready { background: var(--good-bg); color: var(--good); }
.chip.conflict { background: var(--warn-bg); color: var(--warn); }
.chip.draft { background: var(--surface-2); color: var(--ink-dim); }
.chip.checking { background: var(--warn-bg); color: var(--warn); }
.checks { font-family: 'IBM Plex Mono', system-ui, sans-serif; font-size: .75rem; white-space: nowrap; color: var(--ink-dim); }
.checks.ok { color: var(--good); }
.checks.failed { color: var(--warn); font-weight: 600; }
.checks.running { color: var(--warn); }
.dev-link { display: inline-block; padding: .15rem .6rem; border: 1px solid var(--line); border-radius: 4px; font-size: .8rem; white-space: nowrap; text-decoration: none; }
</style>
</head>
<body>
${siteHeader(lang, orga)}
${refreshCountdown(lang, opts.lang, orga, view.prCards !== undefined)}
${board}
${notice}
${prSection(lang, view.prCards, view.devLinks ?? {}, orga)}
${jobsSection(lang, view.jobs)}
${recentSection(lang, view.recent)}
<p class="meta">${escapeHtml(t(lang, "meta.updated", { at: updated }))}</p>
${siteFooter(lang, opts.build)}
</body>
</html>
`;
}

// --- Runner-Health-Check (SF-15, #63) ---
// Maschinenlesbarer Zustand des self-hosted Runners unter /runner.json (für taildash). Die Quelle ist austauschbar
// (fetch), damit der Endpunkt ohne echten Runner testbar ist. Standard in main.ts: GitHub-API über `gh` mit dem Host-Token.

export type SelfHostedRunnerConfig = { org: string; name: string };
export type OrgRunner = { status: "online" | "offline"; busy: boolean };
export type RunnerStatus =
  | { state: "not-configured" }
  | { state: "online" | "offline"; busy: boolean; name: string; org: string; checkedAt: string }
  | { state: "unknown"; reason: string; name: string; org: string; checkedAt: string };

/** Wie lange ein Ergebnis der Quelle gilt, bevor GitHub erneut gefragt wird. */
export const RUNNER_CACHE_MS = 30_000;
/** Zeitlimit einer Abfrage der Runner-Quelle. */
export const RUNNER_FETCH_TIMEOUT_MS = 10_000;
export const RUNNER_JSON_PATH = "/runner.json";

export class RunnerNotFoundError extends Error {
  constructor() { super("Runner nicht gefunden"); }
}

/** Fragt GET /orgs/{org}/actions/runners und liefert den Runner mit exakt diesem Namen. Wirft RunnerNotFoundError,
 *  wenn es ihn nicht gibt. Fehler von gh (z. B. HTTP 403) werden weitergeworfen. */
export async function fetchOrgRunner(gh: (args: string[]) => Promise<string>, org: string, name: string): Promise<OrgRunner> {
  const data = JSON.parse(await gh(["api", `orgs/${encodeURIComponent(org)}/actions/runners?per_page=100&name=${encodeURIComponent(name)}`]));
  const runner = (Array.isArray(data?.runners) ? data.runners : []).find((r: any) => r?.name === name);
  if (!runner) throw new RunnerNotFoundError();
  return { status: runner.status, busy: runner.busy };
}

/** Kurzer Grund ohne Fehlertext der Quelle, damit nie Token oder andere Geheimnisse in der Antwort landen. */
function unknownReason(err: unknown): string {
  if (err instanceof RunnerNotFoundError) return "runner not found";
  const msg = String(err instanceof Error ? err.message : err);
  if (/Zeitlimit/.test(msg)) return "timeout";
  const http = /HTTP (\d{3})/.exec(msg);
  return http ? `github api error (HTTP ${http[1]})` : "source error";
}

/** Liefert den Runner-Zustand. Ohne Config not-configured, ohne die Quelle zu fragen. Das Ergebnis (auch unknown) gilt
 *  cacheMs, gleichzeitige Aufrufe teilen sich eine Abfrage. Fehler, Zeitlimit oder Unbrauchbares ergeben unknown. Wirft nie. */
export function createRunnerSource(opts: {
  config: () => SelfHostedRunnerConfig | undefined;
  fetch: (org: string, name: string) => Promise<OrgRunner>;
  timeoutMs?: number; cacheMs?: number; now?: () => number; log?: Log;
}) {
  const now = opts.now ?? Date.now;
  const cacheMs = opts.cacheMs ?? RUNNER_CACHE_MS;
  let cached: { key: string; at: number; result: Promise<RunnerStatus> } | null = null;
  let lastError: string | null = null;

  async function query(org: string, name: string): Promise<RunnerStatus> {
    try {
      const r = await withTimeout(opts.fetch(org, name), opts.timeoutMs ?? RUNNER_FETCH_TIMEOUT_MS);
      const checkedAt = new Date(now()).toISOString();
      if ((r?.status !== "online" && r?.status !== "offline") || typeof r.busy !== "boolean") {
        return { state: "unknown", reason: "invalid response", name, org, checkedAt };
      }
      return { state: r.status, busy: r.busy, name, org, checkedAt };
    } catch (err) {
      return { state: "unknown", reason: unknownReason(err), name, org, checkedAt: new Date(now()).toISOString() };
    }
  }

  /** Wie status:prs-error: einmal pro Meldung loggen. Geloggt wird nur der kurze Grund, nie der Fehlertext der Quelle. */
  async function check(org: string, name: string): Promise<RunnerStatus> {
    const status = await query(org, name);
    const error = status.state === "unknown" ? status.reason : null;
    if (error && error !== lastError) opts.log?.("status:runner-error", { org, name, error });
    lastError = error;
    return status;
  }

  return (): Promise<RunnerStatus> => {
    const cfg = opts.config();
    if (!cfg?.org || !cfg?.name) return Promise.resolve({ state: "not-configured" });
    const key = `${cfg.org}/${cfg.name}`;
    const t = now();
    if (!cached || cached.key !== key || t - cached.at >= cacheMs) cached = { key, at: t, result: check(cfg.org, cfg.name) };
    return cached.result;
  };
}

export type Log = (event: string, data?: Record<string, unknown>) => void;

/** Startet den Statusserver, nur an 127.0.0.1. render bekommt die Sprache aus `?lang=` (Standard DE) und den
 *  Orga-Filter aus `?orga=` (null = alle Reihen).
 *  RUNNER_JSON_PATH liefert den Runner-Zustand als JSON (ohne runner: not-configured), alle anderen Pfade die Seite.
 *  Blockiert nicht und wirft nicht: Fehler (z. B. Port belegt) werden geloggt, der Runner arbeitet weiter. */
export function startStatusServer(opts: { port: number; render: (lang: Lang, orga: OrgaKey | null) => Promise<string>; log: Log; runner?: () => Promise<RunnerStatus> }): Server {
  const server = createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405).end(); return; }
    if ((req.url ?? "/").split("?")[0] === RUNNER_JSON_PATH) {
      // createRunnerSource wirft nie, daher kein eigener Fehlerzweig.
      const runner: Promise<RunnerStatus> = opts.runner ? opts.runner() : Promise.resolve({ state: "not-configured" });
      runner.then((status) =>
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(status)));
      return;
    }
    opts.render(langFromUrl(req.url), orgaFilterFromUrl(req.url)).then(
      (html) => res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(html),
      (e) => {
        opts.log("status:render-error", { error: String(e) });
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end("Statusseite gerade nicht verfügbar");
      },
    );
  });
  server.on("error", (e) => opts.log("status:error", { port: opts.port, error: String(e) }));
  server.on("listening", () => opts.log("status:listening", { url: `http://127.0.0.1:${(server.address() as any)?.port ?? opts.port}/` }));
  server.listen(opts.port, "127.0.0.1");
  return server;
}
