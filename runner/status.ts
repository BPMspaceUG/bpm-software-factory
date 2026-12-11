// Software Factory – Statusseite (SF-1.1, SF-1.2)
// Kleiner HTTP-Server im Runner-Prozess, nur an 127.0.0.1 gebunden. Zeigt die laufenden Factory-Jobs,
// den Link zum Board und lädt sich selbst neu. Die Logik (Container-Daten → Zeilen → HTML) ist ohne Docker testbar.

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { createServer, type Server } from "node:http";

/** Neuladen der Seite (Meta-Refresh), höchstens 15 s (AK-2). */
export const STATUS_REFRESH_SECONDS = 10;
/** Standard-Port des Statusservers. Vorschauen liegen auf 4000+Slot, Apps intern auf 5000+Slot, Caddy-Admin auf 2019. */
export const DEFAULT_STATUS_PORT = 3900;
/** Wie lange ein Docker-Aufruf für die Statusseite dauern darf, bevor der letzte Stand angezeigt wird. */
export const STATUS_DOCKER_TIMEOUT_MS = 5_000;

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

/** Eine Zeile der Tabelle „Laufende Jobs“. Alle Werte sind noch nicht escaped. */
export type JobRow = { repo: string; issue: string; issueUrl: string | null; phase: string; mode: string; runtime: string };

const issueLink = (repo: string, issue: string) =>
  /^[\w.-]+\/[\w.-]+$/.test(repo) && /^\d+$/.test(issue) ? `https://github.com/${repo}/issues/${issue}` : null;
/** Nicht-leerer Text oder endliche Zahl als Text, sonst fallback (Standard „–“). */
const orDash = (v: unknown, fallback = "–") => (typeof v === "string" && v) || (typeof v === "number" && Number.isFinite(v) ? String(v) : fallback);
/** Zeitpunkt als „YYYY-MM-DD HH:MM[:SS] UTC“. */
const utc = (ms: number, withSeconds = false) => `${new Date(ms).toISOString().replace("T", " ").slice(0, withSeconds ? 19 : 16)} UTC`;

/** Laufzeit kurz und lesbar: „unter 1 min“, „5 min“, „1 h 30 min“. */
export function formatRuntime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return "unter 1 min";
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
        runtime: formatRuntime(now - Date.parse(c.State?.StartedAt ?? "")),
      };
    });
}

/** Zeitfenster für „Kürzlich beendet“. */
export const RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Höchstens so viele Einträge zeigt „Kürzlich beendet“. */
export const RECENT_MAX_ROWS = 200;
/** Von metrics.jsonl wird höchstens so viel vom Ende gelesen. */
export const METRICS_TAIL_BYTES = 256 * 1024;

/** Eine Zeile der Tabelle „Kürzlich beendet“. Alle Werte sind noch nicht escaped. */
export type RunRow = {
  repo: string; issue: string; issueUrl: string | null; phase: string; mode: string; status: string; duration: string; endedAt: string;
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
        duration: typeof m.seconds === "number" && Number.isFinite(m.seconds) ? formatRuntime(m.seconds * 1000) : "–",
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const containers = await Promise.race([
        opts.inspect(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Zeitlimit")), opts.timeoutMs ?? STATUS_DOCKER_TIMEOUT_MS);
        }),
      ]);
      const t = now();
      last = { jobs: jobRows(containers, t), updatedAt: t };
      return { ...last, stale: false };
    } catch {
      return { jobs: last?.jobs ?? [], updatedAt: last?.updatedAt ?? null, stale: true };
    } finally {
      clearTimeout(timer);
    }
  };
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
};

const section = (title: string, body: string) => `<section>\n<h2>${escapeHtml(title)}</h2>\n${body}\n</section>`;

const issueCell = (r: { issue: string; issueUrl: string | null }) =>
  r.issueUrl ? `<a href="${escapeHtml(r.issueUrl)}">#${escapeHtml(r.issue)}</a>` : `#${escapeHtml(r.issue)}`;

function jobsSection(jobs: JobRow[]): string {
  if (!jobs.length) return section("Laufende Jobs", `<p class="empty">Keine laufenden Jobs.</p>`);
  const rows = jobs.map((j) =>
    `<tr><td>${escapeHtml(j.repo)}</td><td>${issueCell(j)}</td><td>${escapeHtml(j.phase)}</td><td>${escapeHtml(j.mode)}</td><td>${escapeHtml(j.runtime)}</td></tr>`);
  return section("Laufende Jobs",
    `<div class="scroll"><table>\n<thead><tr><th>Repo</th><th>Issue</th><th>Phase</th><th>Modus</th><th>Laufzeit</th></tr></thead>\n<tbody>\n${rows.join("\n")}\n</tbody>\n</table></div>`);
}

function recentSection(runs: RunRow[]): string {
  const title = "Kürzlich beendet";
  if (!runs.length) return section(title, `<p class="empty">Keine beendeten Läufe in den letzten 24 Stunden.</p>`);
  const rows = runs.map((r) =>
    `<tr><td>${escapeHtml(r.repo)}</td><td>${issueCell(r)}</td><td>${escapeHtml(r.phase)}</td><td>${escapeHtml(r.mode)}</td>`
      + `<td>${escapeHtml(r.status)}</td><td>${escapeHtml(r.duration)}</td><td>${escapeHtml(r.endedAt)}</td></tr>`);
  return section(title,
    `<div class="scroll"><table>\n<thead><tr><th>Repo</th><th>Issue</th><th>Phase</th><th>Modus</th><th>Ergebnis</th><th>Dauer</th><th>Ende</th></tr></thead>\n<tbody>\n${rows.join("\n")}\n</tbody>\n</table></div>`);
}

export function renderStatusPage(view: StatusView): string {
  const updated = view.updatedAt === null ? "noch nicht ermittelt" : utc(view.updatedAt, true);
  const notice = view.stale
    ? `<p class="stale">Live-Daten sind gerade nicht aktuell (Docker antwortet nicht). Angezeigt wird der letzte erfolgreiche Stand.</p>` : "";
  const board = view.board ? `<p><a href="${escapeHtml(view.board)}">Zum Board</a></p>` : "";
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="${STATUS_REFRESH_SECONDS}">
<title>Software Factory – Status</title>
<style>
body { font-family: system-ui, sans-serif; margin: 2rem; color: #222; }
@media (max-width: 600px) { body { margin: 1rem; } }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; }
th, td { text-align: left; padding: .3rem .8rem; border-bottom: 1px solid #ddd; }
.stale { color: #8a6d00; font-size: .9rem; }
.meta, .empty { color: #666; font-size: .9rem; }
</style>
</head>
<body>
<h1>Software Factory</h1>
${board}
${notice}
${jobsSection(view.jobs)}
${recentSection(view.recent)}
<p class="meta">Stand: ${escapeHtml(updated)} · lädt alle ${STATUS_REFRESH_SECONDS} s neu</p>
</body>
</html>
`;
}

export type Log = (event: string, data?: Record<string, unknown>) => void;

/** Startet den Statusserver, nur an 127.0.0.1. Blockiert nicht und wirft nicht: Fehler (z. B. Port belegt) werden
 *  geloggt, der Runner arbeitet weiter. */
export function startStatusServer(opts: { port: number; render: () => Promise<string>; log: Log }): Server {
  const server = createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405).end(); return; }
    opts.render().then(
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
