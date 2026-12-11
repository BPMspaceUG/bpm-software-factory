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

/** Link zum GitHub-Projects-Board. ownerType kommt von `gh project view` (Organization/User), ohne Angabe Organisation. */
export function boardUrl(project: { owner: string; number: number } | undefined, ownerType?: string): string | null {
  if (!project?.owner || !project.number) return null;
  const kind = ownerType === "User" ? "users" : "orgs";
  return `https://github.com/${kind}/${encodeURIComponent(project.owner)}/projects/${encodeURIComponent(String(project.number))}`;
}

/** Container, wie `docker inspect` ihn liefert (nur die Felder, die die Statusseite braucht). */
export type InspectedContainer = {
  Name?: string;
  Config?: { Labels?: Record<string, string> | null };
  State?: { Running?: boolean; StartedAt?: string };
};

/** Eine Zeile der Tabelle „Laufende Jobs“. Alle Werte sind noch nicht escaped. */
export type JobRow = { repo: string; issue: string; issueUrl: string | null; phase: string; mode: string; runtime: string };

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
      const linkable = /^[\w.-]+\/[\w.-]+$/.test(repo) && /^\d+$/.test(issue);
      return {
        repo, issue, issueUrl: linkable ? `https://github.com/${repo}/issues/${issue}` : null,
        phase: l["sf.phase"] ?? "build", mode: l["sf.mode"] ?? "new",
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

const issueLink = (repo: string, issue: string) =>
  /^[\w.-]+\/[\w.-]+$/.test(repo) && /^\d+$/.test(issue) ? `https://github.com/${repo}/issues/${issue}` : null;
const text = (v: unknown, fallback = "–") => (typeof v === "string" && v) || (typeof v === "number" && Number.isFinite(v) ? String(v) : fallback);

/** Beendete Läufe aus dem Inhalt von metrics.jsonl: nur die letzten 24 h, neueste zuerst, höchstens RECENT_MAX_ROWS.
 *  Kaputte oder unvollständige Zeilen werden übersprungen. */
export function recentRuns(jsonl: string, now: number): RunRow[] {
  const runs: { end: number; row: RunRow }[] = [];
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let m: any;
    try { m = JSON.parse(line); } catch { continue; }
    if (!m || typeof m !== "object" || typeof m.t !== "string" || typeof m.repo !== "string") continue;
    const end = Date.parse(m.t);
    if (!Number.isFinite(end) || now - end > RECENT_WINDOW_MS) continue;
    const repo = m.repo;
    const issue = text(m.issue, "");
    runs.push({
      end,
      row: {
        repo, issue, issueUrl: issueLink(repo, issue), phase: text(m.phase), mode: text(m.mode), status: text(m.status),
        duration: typeof m.seconds === "number" && Number.isFinite(m.seconds) ? formatRuntime(m.seconds * 1000) : "–",
        endedAt: `${new Date(end).toISOString().replace("T", " ").slice(0, 16)} UTC`,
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
    const text = buf.subarray(0, read).toString("utf8");
    if (start === 0) return text;
    const nl = text.indexOf("\n");
    return nl < 0 ? "" : text.slice(nl + 1);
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

/** Alles, was die Seite anzeigt. Weitere Abschnitte (z. B. „Kürzlich beendet“) kommen hier als Felder dazu. */
export type StatusView = {
  jobs: JobRow[];
  board: string | null;
  /** Zeitpunkt des angezeigten Stands (ms seit Epoch), null = noch nie erfolgreich ermittelt */
  updatedAt: number | null;
  /** true: Docker hat zuletzt nicht (rechtzeitig) geantwortet, angezeigt wird der letzte erfolgreiche Stand */
  stale: boolean;
  /** Beendete Läufe der letzten 24 h aus metrics.jsonl, neueste zuerst (SF-1.2) */
  recent?: RunRow[];
};

const section = (title: string, body: string) => `<section>\n<h2>${escapeHtml(title)}</h2>\n${body}\n</section>`;

function jobsSection(jobs: JobRow[]): string {
  if (!jobs.length) return section("Laufende Jobs", `<p class="empty">Keine laufenden Jobs.</p>`);
  const rows = jobs.map((j) => {
    const issue = j.issueUrl ? `<a href="${escapeHtml(j.issueUrl)}">#${escapeHtml(j.issue)}</a>` : `#${escapeHtml(j.issue)}`;
    return `<tr><td>${escapeHtml(j.repo)}</td><td>${issue}</td><td>${escapeHtml(j.phase)}</td><td>${escapeHtml(j.mode)}</td><td>${escapeHtml(j.runtime)}</td></tr>`;
  });
  return section("Laufende Jobs",
    `<table>\n<thead><tr><th>Repo</th><th>Issue</th><th>Phase</th><th>Modus</th><th>Laufzeit</th></tr></thead>\n<tbody>\n${rows.join("\n")}\n</tbody>\n</table>`);
}

function recentSection(runs: RunRow[]): string {
  const title = "Kürzlich beendet";
  if (!runs.length) return section(title, `<p class="empty">Keine beendeten Läufe in den letzten 24 Stunden.</p>`);
  const rows = runs.map((r) => {
    const issue = r.issueUrl ? `<a href="${escapeHtml(r.issueUrl)}">#${escapeHtml(r.issue)}</a>` : `#${escapeHtml(r.issue)}`;
    return `<tr><td>${escapeHtml(r.repo)}</td><td>${issue}</td><td>${escapeHtml(r.phase)}</td><td>${escapeHtml(r.mode)}</td>`
      + `<td>${escapeHtml(r.status)}</td><td>${escapeHtml(r.duration)}</td><td>${escapeHtml(r.endedAt)}</td></tr>`;
  });
  return section(title,
    `<table>\n<thead><tr><th>Repo</th><th>Issue</th><th>Phase</th><th>Modus</th><th>Ergebnis</th><th>Dauer</th><th>Ende</th></tr></thead>\n<tbody>\n${rows.join("\n")}\n</tbody>\n</table>`);
}

export function renderStatusPage(view: StatusView): string {
  const updated = view.updatedAt === null ? "noch nicht ermittelt" : `${new Date(view.updatedAt).toISOString().replace("T", " ").slice(0, 19)} UTC`;
  const notice = view.stale
    ? `<p class="stale">Live-Daten sind gerade nicht aktuell (Docker antwortet nicht). Angezeigt wird der letzte erfolgreiche Stand.</p>` : "";
  const board = view.board ? `<p><a href="${escapeHtml(view.board)}">Zum Board</a></p>` : "";
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="${STATUS_REFRESH_SECONDS}">
<title>Software Factory – Status</title>
<style>
body { font-family: system-ui, sans-serif; margin: 2rem; color: #222; }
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
${recentSection(view.recent ?? [])}
<p class="meta">Stand: ${escapeHtml(updated)} · lädt alle ${STATUS_REFRESH_SECONDS} s neu</p>
</body>
</html>
`;
}

type Log = (event: string, data?: Record<string, unknown>) => void;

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
