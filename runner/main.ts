// Software Factory – Runner
// Läuft dauerhaft auf dem Server. Holt GitHub Issues mit dem Label "factory",
// startet pro Issue einen Docker-Container mit Claude Code und hält Labels und Board aktuell.
// Er schreibt selbst nie Code. Das macht der Agent im Container.

import {
  appendFileSync, closeSync, constants, existsSync, fchownSync, fstatSync, mkdirSync, openSync, readFileSync, readSync,
  lstatSync, realpathSync, rmSync, statSync, writeFileSync, writeSync, chownSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  boardUrl, createJobSource, createOwnerType, createPrSource, createRunnerSource, fetchOrgRunner, RUNNER_FETCH_TIMEOUT_MS, fetchOpenPrs, inspectFactoryContainers, PR_FETCH_TIMEOUT_MS, METRICS_TAIL_BYTES, readBuildInfo, readDevLinks, readTail, recentRuns, renderStatusPage, type SelfHostedRunnerConfig, startStatusServer, STATUS_DOCKER_TIMEOUT_MS, statusPort,
} from "./status.ts";
import { createSidecar, retireTailscaleNode, SIDECAR_NAME, startTailscaleNode, type TailscaleNode } from "./sidecar.ts";
// Auswertung der stream-json-Ausgabe nach einem Sub-Agent-Stopp; liegt im Job-Image, weil auch factory-claude sie nutzt
// und dieselbe Schwärzung von Zugangsdaten
import { redact as redactCredentials, stuckCalls, stuckCauseText } from "../image/bin/factory-stuck-call.mjs";

export type Config = {
  repos: string[];
  label: string;
  /** Wie viele Agent-Läufe gleichzeitig, über alle Phasen und Repos (Prüfung, Bau, Abnahme, Verbesserung) */
  maxParallel: number;
  model: string;
  workflow: string;
  pollSeconds: number;
  jobTimeoutMinutes: number;
  image: string;
  dataDir: string;
  containerMemory: string;
  /** CPU-Grenze pro Agent-Container (docker --cpus, z. B. 1.5). Lässt Reserve für CI-Jobs auf einem self-hosted Runner.
   *  Standard: keine Grenze (wie bisher). Ungültige Werte werden mit Log-Eintrag ignoriert. */
  containerCpus?: number;
  /** Wie viele factory-verify-Läufe gleichzeitig ihre Checks ausführen, hostweit über alle Job-Container und Repos (#81).
   *  Weitere Läufe warten auf einen freien Verify-Slot. Standard: aus den Kernen des Hosts und containerCpus abgeleitet
   *  (defaultVerifySlots). Ungültige Werte werden mit Log-Eintrag ignoriert. */
  maxParallelVerify?: number;
  /** Zeitlimit des Build-Gates (#93) in Minuten: so lange darf der Build der Docker-Images auf dem PR-Commit dauern.
   *  Überschritten zählt als fehlgeschlagener Build. Standard: GATE_TIMEOUT_MINUTES. */
  buildGateTimeoutMinutes?: number;
  /** Wie oft die Abnahme zurück in die Entwicklung geben darf. Danach entscheidet der Mensch. */
  maxReworks: number;
  /** GitHub-Nutzer, deren Kommentare die Factory als Antwort oder Änderungswunsch annimmt (zusätzlich zum eigenen Login) */
  allowedUsers?: string[];
  project?: { owner: string; number: number };
  /** Factory-Repo, in dem der Verbesserungs-Lauf Vorschläge als Pull Request öffnet */
  factoryRepo?: string;
  /** Verbesserungs-Lauf automatisch alle X Tage (zusätzlich zu `factory-improve`). Standard: aus */
  improve?: { everyDays?: number };
  /** Vorschau pro PR. Mit domain über HTTPS, sonst http://<host>:<4000+slot>.
   *  password ist optional: gesetzt → Login mit Nutzer "factory"; leer ("") oder fehlend → kein Login. */
  preview?: { host: string; domain?: string; password?: string; max?: number; memory?: string };
  /** Port der Statusseite, nur an 127.0.0.1 gebunden. Standard: 3900 (außerhalb der Vorschau-Ports 4000+Slot) */
  statusPort?: number;
  /** Hostname der Statusseite im Tailnet (eigener Tailscale-Node, nur mit TS_AUTHKEY in secrets.env). Standard: bpm-software-factory.
   *  Muss im Tailnet eindeutig sein: Der Standard gilt nur für den Einzelbetrieb, jede weitere Factory braucht einen eigenen Wert. */
  statusHost?: string;
  /** Eigener Tailnet-Hostname des Servers (z. B. factory-1.tail1234.ts.net, setup.sh füllt ihn). Das Suffix nach dem ersten Punkt
   *  ergibt mit TS_AUTHKEY die Vorschau-Links http://<repo>-<issue>-dev.<tailnet>.ts.net (#74). */
  tailnetHost?: string;
  /** Self-hosted GitHub Actions Runner, dessen Zustand die Statusseite unter /runner.json meldet (SF-15, #63).
   *  Ohne Angabe: "state": "not-configured". */
  selfHostedRunner?: SelfHostedRunnerConfig;
};

type Comment = { author: { login: string } | null; body: string; createdAt: string; url?: string };
type Issue = { number: number; title: string; body: string; url: string; labels: { name: string }[]; comments: Comment[]; parent?: { number: number } | null };
type Container = { name: string; repo: string; issue: number; phase: Phase; mode: string; running: boolean; startedAt: string; finishedAt: string; exitCode: number };
type Phase = "check" | "build" | "accept";
type Mode = "new" | "answer" | "change-request" | "retry" | "rework";

const CONFIG_PATH = process.env.FACTORY_CONFIG ?? "/etc/software-factory/config.json";
const MARK = "<!-- software-factory:";
// Status eines Issues (Label factory:<status>) und die Spalte dazu auf dem Board
const STATUS: Record<string, { name: string; color: string; description: string }> = {
  new: { name: "Neu", color: "GRAY", description: "Angelegt, die Factory hat es noch nicht geprüft" },
  checking: { name: "In Prüfung", color: "BLUE", description: "Die Factory prüft Spec bzw. Bug-Beschreibung" },
  question: { name: "Rückfrage", color: "YELLOW", description: "Die Factory braucht eine Antwort von dir" },
  rejected: { name: "Abgelehnt", color: "RED", description: "So nicht baubar, die Spec muss überarbeitet werden" },
  approved: { name: "Freigegeben", color: "PURPLE", description: "Prüfung bestanden, wartet auf einen freien Platz" },
  working: { name: "In Arbeit", color: "ORANGE", description: "Architektur, Umsetzung, Tests" },
  accepting: { name: "Abnahme", color: "BLUE", description: "Ein unabhängiger Agent testet den Pull Request" },
  review: { name: "Review", color: "PINK", description: "PR und Vorschau sind bereit, du bist dran" },
  done: { name: "Fertig", color: "GREEN", description: "Gemergt" },
  failed: { name: "Fehlgeschlagen", color: "RED", description: "Technisch hängen geblieben, Kommentar startet neuen Versuch" },
};
const STEPS: Record<string, string> = { architecture: "Architektur", implementing: "Umsetzung", verifying: "Tests" };
// Alte Labels (vor dem neuen Status-Modell) → neue
const LEGACY: Record<string, string> = {
  queued: "new", triage: "checking", investigating: "working", implementing: "working",
  verifying: "working", pr: "review", waiting: "question",
};
let CONTAINER_UID = 1001; // Nutzer im Job-Image, wird beim Start aus dem Image gelesen
/** GitHub-Login, unter dem die Factory kommentiert. Nur Marker dieses Logins zählen als Factory-Zustand. */
let FACTORY_LOGIN = "";
export const setFactoryLogin = (login: string) => { FACTORY_LOGIN = login; };

function log(event: string, data: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
}

/** Zuletzt geloggter ungültiger Wert pro Config-Schlüssel. loadConfig läuft bei jedem Takt, gemeldet wird nur eine Änderung. */
const lastInvalid = new Map<string, string>();

/** Entfernt einen ungültigen Schlüssel aus der Config und loggt ihn, wenn der Wert neu ist. */
function dropInvalid(c: Record<string, unknown>, key: string, hint: string) {
  const value = JSON.stringify(c[key]);
  if (lastInvalid.get(key) !== value) log("config:invalid", { key, value: c[key], hint });
  lastInvalid.set(key, value);
  delete c[key];
}

const nonEmpty = (v: unknown) => typeof v === "string" && v.trim() !== "";

export function loadConfig(path = CONFIG_PATH): Config {
  const c = JSON.parse(readFileSync(path, "utf8"));
  if ("containerCpus" in c) {
    const cpus = typeof c.containerCpus === "number" || (typeof c.containerCpus === "string" && c.containerCpus.trim()) ? Number(c.containerCpus) : NaN;
    if (Number.isFinite(cpus) && cpus > 0) { c.containerCpus = cpus; lastInvalid.delete("containerCpus"); }
    else dropInvalid(c, "containerCpus", "Positive Zahl erwartet, z. B. 1.5. Agent-Container laufen ohne CPU-Grenze.");
  }
  if ("maxParallelVerify" in c) {
    const v = c.maxParallelVerify;
    const n = typeof v === "number" || (typeof v === "string" && v.trim()) ? Number(v) : NaN;
    if (Number.isInteger(n) && n > 0) { c.maxParallelVerify = n; lastInvalid.delete("maxParallelVerify"); }
    else dropInvalid(c, "maxParallelVerify", "Ganze Zahl ab 1 erwartet, z. B. 2. Es gilt der vom Rechner abgeleitete Standard.");
  }
  if ("buildGateTimeoutMinutes" in c) {
    const v = c.buildGateTimeoutMinutes;
    const n = typeof v === "number" || (typeof v === "string" && v.trim()) ? Number(v) : NaN;
    if (Number.isFinite(n) && n > 0) { c.buildGateTimeoutMinutes = n; lastInvalid.delete("buildGateTimeoutMinutes"); }
    else dropInvalid(c, "buildGateTimeoutMinutes", `Positive Zahl (Minuten) erwartet, z. B. 20. Es gilt der Standard von ${GATE_TIMEOUT_MINUTES} Minuten.`);
  }
  if ("selfHostedRunner" in c) {
    const r = c.selfHostedRunner;
    if (r && typeof r === "object" && !Array.isArray(r) && nonEmpty(r.org) && nonEmpty(r.name)) lastInvalid.delete("selfHostedRunner");
    else dropInvalid(c, "selfHostedRunner", 'Erwartet { "org": "<GitHub-Organisation>", "name": "<Runner-Name>" }. /runner.json meldet not-configured.');
  }
  return {
    label: "factory", maxParallel: 2, model: "opus", workflow: "starter-kit", pollSeconds: 60,
    jobTimeoutMinutes: 90, image: "software-factory-job:latest", dataDir: "/var/lib/software-factory",
    containerMemory: "3g", maxReworks: 2, ...c,
  };
}

async function run(cmd: string[], opts: { input?: string; env?: Record<string, string>; timeoutMs?: number } = {}): Promise<string> {
  const proc = Bun.spawn(cmd, {
    stdin: opts.input !== undefined ? new Blob([opts.input]) : "ignore",
    stdout: "pipe", stderr: "pipe",
    env: { ...process.env, ...opts.env },
  });
  // Kein Aufruf darf den Runner dauerhaft blockieren
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; proc.kill(); }, opts.timeoutMs ?? 5 * 60_000);
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
  ]).finally(() => clearTimeout(timer));
  if (timedOut) throw new Error(`${cmd.slice(0, 3).join(" ")}: Zeitlimit überschritten`);
  if (code !== 0) throw new Error(`${cmd.slice(0, 3).join(" ")}: ${err.trim() || out.trim()}`);
  return out;
}
const gh = (args: string[], input?: string) => run(["gh", ...args], { input });
const docker = (args: string[], env?: Record<string, string>, timeoutMs?: number) => run(["docker", ...args], { env, timeoutMs });

// ---------- Dateien aus Job-Ordnern ----------
// Der Container kann in seinem Job-Ordner beliebige Dateien anlegen, auch Symlinks auf Dateien des Servers.
// Der Runner läuft als root: Er liest und schreibt dort deshalb nur normale Dateien und folgt keinen Links.

/** Liest eine normale Datei (keine Symlinks, keine Geräte oder Pipes). Bei großen Dateien das Ende. */
export function readJobFile(path: string, maxBytes = 1_000_000): string | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    const len = Math.min(st.size, maxBytes);
    const start = st.size - len;
    const buf = Buffer.alloc(len);
    let off = 0;
    while (off < len) {
      const n = readSync(fd, buf, off, len - off, start + off);
      if (n <= 0) break;
      off += n;
    }
    return buf.subarray(0, off).toString("utf8");
  } finally { closeSync(fd); }
}

/** Legt eine Datei neu an (ein vorhandener Link wird entfernt, nicht verfolgt) und übergibt sie dem Container-Nutzer. */
export function writeJobFile(path: string, content: string, uid = CONTAINER_UID, gid = uid) {
  rmSync(path, { force: true });
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  try { writeSync(fd, content); fchownSync(fd, uid, gid); } finally { closeSync(fd); }
}

const readJobJson = (path: string, maxBytes = 200_000): any => {
  try { return JSON.parse(readJobFile(path, maxBytes) ?? ""); } catch { return null; }
};

/** Entfernt Zugangsdaten aus Texten, bevor sie öffentlich in GitHub landen. */
export function redact(text: string): string {
  return redactCredentials(text);
}

// ---------- Dauerhafter Zustand pro Issue (nur für den Runner) ----------

type IssueState = { lostRetries?: number };
const stateFile = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "state", `${repo.replace("/", "__")}__${n}.json`);
function getState(cfg: Config, repo: string, n: number): IssueState {
  try { return JSON.parse(readFileSync(stateFile(cfg, repo, n), "utf8")); } catch { return {}; }
}
function setState(cfg: Config, repo: string, n: number, s: IssueState) {
  mkdirSync(join(cfg.dataDir, "state"), { recursive: true });
  writeFileSync(stateFile(cfg, repo, n), JSON.stringify(s));
}

// ---------- GitHub ----------

const stageOf = (issue: { labels: { name: string }[] }) =>
  issue.labels.map((l) => l.name).find((n) => n.startsWith("factory:"))?.slice("factory:".length);

async function setStage(repo: string, issue: Issue, stage: string) {
  const args = ["issue", "edit", String(issue.number), "-R", repo, "--add-label", `factory:${stage}`];
  for (const l of issue.labels) if (l.name.startsWith("factory:") && l.name !== `factory:${stage}`) args.push("--remove-label", l.name);
  await gh(args);
  issue.labels = issue.labels.filter((l) => !l.name.startsWith("factory:")).concat({ name: `factory:${stage}` });
}

async function comment(repo: string, n: number, stage: string, text: string) {
  await gh(["issue", "comment", String(n), "-R", repo, "--body-file", "-"], `${MARK}${stage} -->\n${text}`);
}

const loginOf = (c: Comment) => c.author?.login ?? "";
/** Kommentar der Factory selbst: Marker zählen nur, wenn sie vom Login der Factory stammen. */
export const isFactoryComment = (c: Comment) => !!FACTORY_LOGIN && loginOf(c) === FACTORY_LOGIN && c.body.includes(MARK);
/** Darf diese Person der Factory antworten oder Änderungen wünschen? */
export const isTrusted = (cfg: Config, login: string) =>
  !!login && (login === FACTORY_LOGIN || (cfg.allowedUsers ?? []).some((u) => u.toLowerCase() === login.toLowerCase()));

/** Letzter Kommentar der Factory: Status und Phase aus dem Marker. */
export function lastFactoryMarker(issue: Issue): { status: string; phase?: Phase } | null {
  for (let i = issue.comments.length - 1; i >= 0; i--) {
    if (!isFactoryComment(issue.comments[i])) continue;
    const m = issue.comments[i].body.match(/<!-- software-factory:(\w+)(?::(\w+))? -->/);
    if (m) return { status: m[1], phase: m[2] as Phase | undefined };
  }
  return null;
}

/** Rückgaben in den Bau seit der letzten Freigabe bzw. dem letzten Review: aus der Abnahme (rework:accept) und aus dem
 *  Build-Gate (rework:gate, #94) zusammen. Grundlage für maxReworks. */
export function reworksSinceApproval(issue: Issue): number {
  let n = 0;
  for (const c of issue.comments.filter(isFactoryComment)) {
    if (c.body.includes(`${MARK}approved:`) || c.body.includes(`${MARK}review:`)) n = 0;
    else if (c.body.includes(`${MARK}rework:`)) n++;
  }
  return n;
}

/** Kommentare berechtigter Menschen nach dem letzten Kommentar der Factory. */
export function humanCommentsSinceFactory(cfg: Config, issue: Issue): Comment[] {
  let last = -1;
  issue.comments.forEach((c, i) => { if (isFactoryComment(c)) last = i; });
  return issue.comments.slice(last + 1).filter((c) => !c.body.includes(MARK) && isTrusted(cfg, loginOf(c)));
}

async function listOpenIssues(cfg: Config, repo: string): Promise<Issue[]> {
  const args = ["issue", "list", "-R", repo, "--label", cfg.label, "--state", "open", "--limit", "100", "--json"];
  try { return JSON.parse(await gh([...args, "number,title,body,url,labels,comments,parent"])); }
  catch (e) {
    // Ältere GitHub CLI kennt das Feld "parent" noch nicht
    if (!String(e).includes("parent")) throw e;
    log("gh:no-parent-field", { hint: "GitHub CLI aktualisieren (ab 2.94), sonst werden Sub-Issues nicht erkannt" });
    return JSON.parse(await gh([...args, "number,title,body,url,labels,comments"]));
  }
}

async function findPr(repo: string, n: number, state: "open" | "merged" | "all") {
  const prs = JSON.parse(await gh(["pr", "list", "-R", repo, "--head", `factory/${n}`, "--state", state, "--json", "number,url,state"]));
  return prs[0] as { number: number; url: string; state: string } | undefined;
}

// ---------- Board (GitHub Projects, optional) ----------
// Spalten = Standardfeld "Status" des Boards. Zusatzfeld "Schritt" zeigt bei "In Arbeit" den genauen Schritt.

type BoardField = { id: string; options: Record<string, string> };
let board: { id: string; status: BoardField; step: BoardField } | null = null;
const boardItems = new Map<string, { itemId: string; key?: string }>();

async function fieldList(owner: string, number: number) {
  return JSON.parse(await gh(["project", "field-list", String(number), "--owner", owner, "--format", "json"])).fields as any[];
}
const toField = (f: any): BoardField => ({ id: f.id, options: Object.fromEntries((f.options ?? []).map((o: any) => [o.name, o.id])) });

async function initBoard(cfg: Config) {
  if (!cfg.project) return;
  const { owner, number } = cfg.project;
  try {
    const project = JSON.parse(await gh(["project", "view", String(number), "--owner", owner, "--format", "json"]));
    let fields = await fieldList(owner, number);

    // Spalten im Standardfeld "Status" einrichten (ersetzt Todo / In Progress / Done)
    const status = fields.find((f) => f.name === "Status");
    const have = new Set((status?.options ?? []).map((o: any) => o.name));
    if (status && Object.values(STATUS).some((s) => !have.has(s.name))) {
      const options = Object.values(STATUS).map((s) => `{name: ${JSON.stringify(s.name)}, color: ${s.color}, description: ${JSON.stringify(s.description)}}`).join(", ");
      await gh(["api", "graphql", "-f", `query=mutation { updateProjectV2Field(input: {fieldId: "${status.id}", singleSelectOptions: [${options}]}) { clientMutationId } }`]);
      log("board:columns", { columns: Object.values(STATUS).map((s) => s.name) });
    }
    if (!fields.find((f) => f.name === "Schritt")) {
      await gh(["project", "field-create", String(number), "--owner", owner, "--name", "Schritt",
        "--data-type", "SINGLE_SELECT", "--single-select-options", Object.values(STEPS).join(",")]);
    }
    // Altes Zusatzfeld aus der ersten Version entfernen
    const legacy = fields.find((f) => f.name === "Factory");
    if (legacy) await gh(["project", "field-delete", "--id", legacy.id]);

    fields = await fieldList(owner, number);
    board = { id: project.id, status: toField(fields.find((f) => f.name === "Status")), step: toField(fields.find((f) => f.name === "Schritt")) };
    log("board:ready", { project: project.title });
  } catch (e) {
    log("board:error", { error: String(e) });
  }
}

async function syncBoard(cfg: Config, url: string, status: string, step?: string) {
  if (!board || !cfg.project) return;
  const optionId = board.status.options[STATUS[status]?.name];
  if (!optionId) return;
  const key = `${status}:${step ?? ""}`;
  let entry = boardItems.get(url);
  if (entry?.key === key) return;
  try {
    if (!entry) {
      const item = JSON.parse(await gh(["project", "item-add", String(cfg.project.number), "--owner", cfg.project.owner, "--url", url, "--format", "json"]));
      entry = { itemId: item.id };
      boardItems.set(url, entry);
    }
    await gh(["project", "item-edit", "--id", entry.itemId, "--project-id", board.id, "--field-id", board.status.id, "--single-select-option-id", optionId]);
    const stepId = status === "working" && step ? board.step.options[STEPS[step]] : undefined;
    if (stepId) await gh(["project", "item-edit", "--id", entry.itemId, "--project-id", board.id, "--field-id", board.step.id, "--single-select-option-id", stepId]);
    else await gh(["project", "item-edit", "--id", entry.itemId, "--project-id", board.id, "--field-id", board.step.id, "--clear"]);
    entry.key = key;
  } catch (e) {
    log("board:sync-error", { url, error: String(e) });
  }
}

// ---------- Jobs ----------

/** Repo als Teil von Container- und Image-Namen: nur [a-z0-9-] (Owner und Name, Sonderzeichen → "-"). */
const repoSlug = (repo: string) => repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase();
const containerName = (repo: string, n: number) => `sf-${repoSlug(repo)}-${n}`;
const jobDir = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "jobs", `${repo.replace("/", "__")}__${n}`);
const scenarioDir = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "scenarios", `${repo.replace("/", "__")}__${n}`);
const agentLimits = (cfg: Config) => ["--memory", cfg.containerMemory, "--memory-swap", cfg.containerMemory,
  ...(cfg.containerCpus ? ["--cpus", String(cfg.containerCpus)] : []), "--pids-limit", "4096", "--shm-size", "1g"];

// ---------- Verify-Slots (#81) ----------
// Hostweite Grenze für gleichzeitige factory-verify-Läufe. Jeder Job-Container bekommt denselben Host-Ordner,
// darin eine flock-Sperrdatei pro Slot (siehe image/bin/factory-verify-slots).

/** Standard-Slotzahl: Ohne CPU-Grenze kann ein Prüflauf alle Kerne belegen, also ein Slot.
 *  Mit CPU-Grenze so viele Läufe, wie Kerne dafür reichen. Nie weniger als ein Slot. */
export function defaultVerifySlots(hostCpus: number, containerCpus?: number): number {
  if (!containerCpus) return 1;
  return Math.max(1, Math.floor(hostCpus / containerCpus));
}

const VERIFY_SLOTS_MOUNT = "/verify-slots";

/** Mount und Umgebung für die Verify-Slots eines Job-Containers. Legt den Slot-Ordner an. */
function verifySlotArgs(cfg: Config): string[] {
  const dir = join(cfg.dataDir, "verify-slots");
  mkdirSync(dir, { recursive: true });
  chownSync(dir, CONTAINER_UID, CONTAINER_UID);
  const hostCpus = availableParallelism();
  const slots = cfg.maxParallelVerify ?? defaultVerifySlots(hostCpus, cfg.containerCpus);
  return ["-v", `${dir}:${VERIFY_SLOTS_MOUNT}`, "-e", `FACTORY_VERIFY_SLOTS_DIR=${VERIFY_SLOTS_MOUNT}`,
    "-e", `FACTORY_VERIFY_SLOTS=${slots}`, "-e", `FACTORY_HOST_CPUS=${hostCpus}`];
}

async function listContainers(): Promise<Container[]> {
  const names = (await docker(["ps", "-a", "--filter", "label=software-factory=1", "--format", "{{.Names}}"])).split("\n").filter(Boolean);
  const result: Container[] = [];
  for (const name of names) {
    const info = JSON.parse(await docker(["inspect", name]))[0];
    result.push({
      name, repo: info.Config.Labels["sf.repo"], issue: Number(info.Config.Labels["sf.issue"]),
      phase: (info.Config.Labels["sf.phase"] ?? "build") as Phase,
      mode: info.Config.Labels["sf.mode"] ?? "new",
      finishedAt: info.State.FinishedAt,
      running: info.State.Running, startedAt: info.State.StartedAt, exitCode: info.State.ExitCode,
    });
  }
  return result;
}

export function buildPrompt(cfg: Config, repo: string, issue: Issue, phase: Phase, mode: Mode, prUrl?: string, extra?: string): string {
  // Rückgabe aus dem Build-Gate (#93) statt aus der Abnahme: der letzte Factory-Kommentar trägt GATE_MARKER
  const marker = lastFactoryMarker(issue);
  const fromGate = !!marker && `${marker.status}:${marker.phase}` === GATE_MARKER;
  // failed am Limit aus dem Build-Gate (#94): gleicher Marker wie ein normaler Bau-Fehler, erkennbar an der Überschrift
  const lastFactory = [...issue.comments].reverse().find((c) => isFactoryComment(c) && /<!-- software-factory:\w+(?::\w+)? -->/.test(c.body));
  const gateFailed = !!marker && `${marker.status}:${marker.phase}` === GATE_FAILED_MARKER && !!lastFactory?.body.includes(GATE_FAILED_TITLE);
  const modeText: Record<Mode, string> = {
    new: "Neuer Lauf",
    answer: "Fortsetzung nach einer Antwort des Menschen (siehe letzte Kommentare)",
    "change-request": `Änderungswunsch zum offenen PR ${prUrl ?? ""} (siehe letzte Kommentare). Arbeite auf demselben Branch weiter, keinen neuen PR öffnen.`,
    retry: gateFailed
      ? `Erneuter Versuch nach dem Build-Gate: Das Docker-Image baute auf dem Stand des PR ${prUrl ?? ""} nicht. Behebe die Befunde aus dem letzten Kommentar „${GATE_FAILED_TITLE}“ (Grund und Ende des Build-Logs) auf demselben Branch und beachte die Hinweise danach.`
      : "Erneuter Versuch nach einem Fehler (siehe letzte Kommentare für Hinweise)",
    rework: fromGate
      ? `Rückgabe aus dem Build-Gate: Das Docker-Image baut auf dem Stand des PR ${prUrl ?? ""} nicht. Behebe die Befunde aus dem letzten Kommentar „Build-Gate: Docker-Image baut nicht“ (Grund und Ende des Build-Logs) auf demselben Branch.`
      : `Rückgabe aus der Abnahme: Behebe die Befunde aus dem letzten Kommentar „Abnahme nicht bestanden“ am offenen PR ${prUrl ?? ""}.`,
  };
  // Kommentare von nicht berechtigten Personen bekommt der Agent nicht zu sehen
  const comments = issue.comments.map((c) => {
    const who = loginOf(c) || "unbekannt";
    if (isFactoryComment(c)) return `### Factory · ${c.createdAt}\n${c.body.replace(/<!-- software-factory:[\w:]+ -->\n?/g, "")}`;
    if (!isTrusted(cfg, who)) return `### ${who} · ${c.createdAt}\n_(Kommentar ausgeblendet: ${who} ist für die Factory nicht berechtigt. Nicht beachten.)_`;
    return `### ${who} · ${c.createdAt}\n${c.body.replace(/<!-- software-factory:[\w:]+ -->\n?/g, "")}`;
  }).join("\n\n");
  const start = phase === "check"
    ? `Phase **Prüfung**: Prüfe nur, entwickle nichts. Beginne mit \`factory-report checking "..."\` und ende mit approved (vorher Testszenarien nach /scenarios/scenarios.md), question oder rejected.`
    : phase === "build"
      ? cfg.workflow === "pocock"
        ? `Phase **Bau**: Die Prüfung ist bestanden (siehe Verlauf). Die Factory steuert die Schritte; was jetzt zu tun ist, steht in den Anweisungen zu diesem Schritt.`
        : `Phase **Bau**: Die Prüfung ist bestanden (siehe Verlauf). Beginne mit \`factory-report architecture "..."\` (bei Änderungswunsch oder Rückgabe aus der Abnahme direkt mit implementing). Ende mit built.`
      : `Phase **Abnahme**: Du bist der unabhängige Prüfer für den PR ${prUrl ?? ""}. Ende mit accepted, rework oder (nur in der letzten Runde) unresolved.`;
  return [
    `# Auftrag`,
    `- Repo: ${repo}`, `- Issue: #${issue.number} (${issue.url})`, `- Branch: factory/${issue.number}`,
    `- Workflow: ${cfg.workflow} (Beschreibung: /factory/workflows/${cfg.workflow}/workflow.md)`,
    `- Phase: ${phase === "check" ? "Prüfung" : phase === "build" ? "Bau" : "Abnahme"}`,
    `- Modus: ${modeText[mode]}`,
    ...(extra ? [`- ${extra}`] : []),
    ``, `## Issue: ${issue.title}`, ``, issue.body || "_(kein Text)_",
    ``, `## Verlauf`, ``, comments || "_(keine Kommentare)_",
    ``, `Folge dem Factory-Playbook aus deinem System-Prompt. ${start}`,
  ].join("\n");
}

/** Job-Image für ein Repo: Standard-Image oder, falls das Repo .factory/Dockerfile hat, ein darauf aufbauendes eigenes. */
async function imageFor(cfg: Config, repo: string): Promise<string> {
  let file: { sha: string; content: string };
  try { file = JSON.parse(await gh(["api", `repos/${repo}/contents/.factory/Dockerfile`])); } catch { return cfg.image; }
  const base = (await docker(["image", "inspect", cfg.image, "--format", "{{.Id}}"])).trim().replace("sha256:", "").slice(0, 12);
  const tag = `sf-job-${repoSlug(repo)}:${file.sha.slice(0, 12)}-${base}`;
  const exists = await docker(["image", "inspect", tag]).then(() => true).catch(() => false);
  if (!exists) {
    const dir = join(cfg.dataDir, "images", repo.replace("/", "__"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Dockerfile"), Buffer.from(file.content, "base64").toString("utf8"));
    log("image:building", { repo, tag });
    await docker(["build", "-q", "-t", tag, dir], undefined, 45 * 60_000);
    log("image:built", { repo, tag });
  }
  return tag;
}

async function launch(cfg: Config, repo: string, issue: Issue, phase: Phase, mode: Mode, prUrl?: string, extra?: string) {
  const name = containerName(repo, issue.number);
  const dir = jobDir(cfg, repo, issue.number);
  mkdirSync(dir, { recursive: true });
  chownSync(dir, CONTAINER_UID, CONTAINER_UID);
  for (const f of ["status.json", "verify.json", "verify.md", "subagent-stop.json", "subagent-stops.jsonl", "subagent-stop-check", "subagent-stop-check.log"]) {
    rmSync(join(dir, f), { force: true, recursive: true });
  }
  writeJobFile(join(dir, "prompt.md"), buildPrompt(cfg, repo, issue, phase, mode, prUrl, extra));

  if (phase === "check" && !issue.comments.some((c) => isFactoryComment(c) && c.body.includes(`${MARK}claimed`))) {
    await comment(repo, issue.number, "claimed",
      `🏭 Die Factory hat das Issue übernommen und prüft es jetzt. Den Fortschritt siehst du am Status (Label bzw. Board).`);
  }
  const status = phase === "check" ? "checking" : phase === "build" ? "working" : "accepting";
  // Testszenarien liegen außerhalb des Repos: Prüfung schreibt sie, Abnahme liest sie, der Bau sieht sie nie
  const scen = scenarioDir(cfg, repo, issue.number);
  mkdirSync(scen, { recursive: true });
  chownSync(scen, CONTAINER_UID, CONTAINER_UID);
  const scenarioMount = phase === "check" ? ["-v", `${scen}:/scenarios`] : phase === "accept" ? ["-v", `${scen}:/scenarios:ro`] : [];
  await setStage(repo, issue, status);
  await syncBoard(cfg, issue.url, status);

  const ghToken = (await gh(["auth", "token"])).trim();
  const authVar = process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
  await docker(["rm", "-f", name]).catch(() => {});
  await docker([
    "run", "-d", "--name", name,
    "--label", "software-factory=1", "--label", `sf.repo=${repo}`, "--label", `sf.issue=${issue.number}`, "--label", `sf.phase=${phase}`, "--label", `sf.mode=${mode}`,
    ...agentLimits(cfg),
    "-e", `REPO=${repo}`, "-e", `ISSUE=${issue.number}`, "-e", `BRANCH=factory/${issue.number}`,
    "-e", `MODEL=${cfg.model}`, "-e", `WORKFLOW=${cfg.workflow}`, "-e", `PHASE=${phase}`, "-e", `MODE=${mode}`,
    "-e", "GH_TOKEN", "-e", authVar, // Werte kommen aus der Umgebung, nicht aus der Kommandozeile
    "-v", `${dir}:/work`, ...scenarioMount, ...verifySlotArgs(cfg),
    await imageFor(cfg, repo),
  ], { GH_TOKEN: ghToken });
  log("job:started", { repo, issue: issue.number, phase, mode, container: name });
}

/** Nach einem Bau-Lauf: Sind die Pflicht-Checks auf genau dem gepushten Stand grün und ist die Spec unverändert? */
async function checkBuild(repo: string, issue: number, dir: string, prUrl?: string): Promise<string | null> {
  const verify = readJobJson(join(dir, "verify.json"));
  if (!verify || verify.ok !== true || !Array.isArray(verify.results) || verify.results.length === 0) {
    return "Die Pflicht-Checks wurden nicht ausgeführt oder sind nicht grün (`factory-verify`).";
  }
  let head = "";
  try { head = (await gh(["api", `repos/${repo}/git/ref/heads/factory/${issue}`, "--jq", ".object.sha"])).trim(); } catch {}
  if (!head) return `Der Branch \`factory/${issue}\` wurde nicht gepusht.`;
  if (verify.sha !== head) return `Die Checks liefen auf \`${String(verify.sha).slice(0, 7)}\`, gepusht ist aber \`${head.slice(0, 7)}\`. Nach dem letzten Commit muss \`factory-verify\` erneut laufen.`;
  if (prUrl) {
    try {
      const files = (await gh(["pr", "diff", prUrl, "--name-only"])).split("\n");
      const spec = files.find((f) => /^features\/[^/]+\/spec\.md$/.test(f.trim()));
      if (spec) return `Der Pull Request ändert die Spec \`${spec.trim()}\`. Die Spec ist der Vertrag und darf nur vom Menschen geändert werden.`;
    } catch {}
  }
  return null;
}

// ---------- Build-Gate (#93) ----------
// Nach einem gültigen "built" baut der Runner die Docker-Images des Repos auf genau dem gepushten Commit.
// Das Gate läuft im Hintergrund (siehe startBuildGate), die Hauptschleife wartet nicht darauf.
// Baut das Image nicht, geht das Issue als Rückgabe zurück in den Bau, nie in die Abnahme oder auf review.

export const GATE_COMPOSE_FILE = "docker-compose.FACTORY.yml";
/** Marker des Gate-Kommentars. Status "rework" wie bei der Abnahme: Der nächste Bau läuft im Modus rework. */
export const GATE_MARKER = "rework:gate";
/** Standard-Zeitlimit des Gates in Minuten (Config: buildGateTimeoutMinutes) */
export const GATE_TIMEOUT_MINUTES = 20;

export type GatePlan = { kind: "compose" | "dockerfile"; file: string; project: string; build: string[]; cleanup: string[][] };

/** Was das Gate baut: docker-compose.FACTORY.yml, sonst Dockerfile, sonst nichts (null = Gate übersprungen).
 *  Eigenes Compose-Projekt bzw. eigener Image-Tag pro Issue, damit parallele Läufe nicht kollidieren. */
export function buildGatePlan(repo: string, issue: number, sha: string, has: (file: string) => boolean): GatePlan | null {
  const project = `sf-gate-${repoSlug(repo)}-${issue}`;
  if (has(GATE_COMPOSE_FILE)) {
    const compose = ["docker", "compose", "-p", project, "-f", GATE_COMPOSE_FILE];
    return { kind: "compose", file: GATE_COMPOSE_FILE, project, build: [...compose, "build"],
      cleanup: [[...compose, "down", "--volumes", "--remove-orphans"]] };
  }
  if (has("Dockerfile")) {
    const tag = `${project}:${sha.slice(0, 12)}`;
    return { kind: "dockerfile", file: "Dockerfile", project, build: ["docker", "build", "-t", tag, "-f", "Dockerfile", "."],
      cleanup: [["docker", "image", "rm", "-f", tag]] };
  }
  return null;
}

/** Compose-Plan mit Override-Datei (`overrideFile`, Inhalt `override`): Jeder Dienst mit build wird unter einem eigenen
 *  Tag des Gates gebaut (sf-gate-<repo>-<issue>-<dienst>:<sha12>), egal was in `image:` steht. So kann der PR kein Image
 *  des Servers (z. B. das Job-Image oder postgres:16) mit seinem Stand überschreiben. Aufräumen entfernt genau diese Tags.
 *  `config` = Ausgabe von `docker compose config --format json`. */
export function composeGateOverride(plan: GatePlan, config: any, sha: string, overrideFile: string): GatePlan & { override: { services: Record<string, { image: string }> } } {
  const services: Record<string, { image: string }> = {};
  const used = new Set<string>();
  for (const [name, svc] of Object.entries<any>(config?.services ?? {})) {
    if (!svc?.build) continue;
    const base = `${plan.project}-${repoSlug(name).replace(/^-+|-+$/g, "") || "service"}`;
    let repoName = base;
    for (let i = 2; used.has(repoName); i++) repoName = `${base}-${i}`;
    used.add(repoName);
    services[name] = { image: `${repoName}:${sha.slice(0, 12)}` };
  }
  const compose = ["docker", "compose", "-p", plan.project, "-f", plan.file, "-f", overrideFile];
  const tags = Object.values(services).map((s) => s.image);
  return { ...plan, override: { services }, build: [...compose, "build"],
    cleanup: [[...compose, "down", "--volumes", "--remove-orphans"], ...(tags.length ? [["docker", "image", "rm", "-f", ...tags]] : [])] };
}

/** Ergebnis des Gate-Builds. timedOut: vom Runner nach dem Zeitlimit abgebrochen.
 *  refused: nicht gebaut, weil die Compose-Datei unzulässig ist (Grund, siehe composeGateViolation). */
export type GateResult = { exitCode: number; timedOut: boolean; output: string; refused?: string };
/** Marker des Gate-Kommentars, wenn maxReworks aufgebraucht ist (#94): Neuversuch nach Hinweis startet wieder einen Bau. */
export const GATE_FAILED_MARKER = "failed:build";
/** Überschrift des Gate-Kommentars bei failed am Limit: unterscheidet ihn vom normalen Bau-Fehler (gleicher Marker). */
export const GATE_FAILED_TITLE = "Build-Gate: Docker-Image baut nicht, Rückgaben aufgebraucht";
/** Was nach dem Gate passiert. Rein und ohne Docker testbar. */
export type GateDecision =
  | { next: "continue" }
  | { next: "rework"; status: "working"; marker: typeof GATE_MARKER; comment: string }
  | { next: "failed"; status: "failed"; marker: typeof GATE_FAILED_MARKER; comment: string };
/** reworks = Rückgaben seit der letzten Freigabe bzw. dem letzten Review (Gate und Abnahme zusammen, reworksSinceApproval). */
export type GateOpts = { sha: string; timeoutMinutes: number; reworks: number; maxReworks: number };

/** Letzte Zeilen des Build-Logs für den öffentlichen Kommentar: geschwärzt, gekürzt, ohne Codeblock-Zäune. */
export function gateLogTail(output: string, maxLines = 60, maxChars = 3000): string {
  const tail = output.trimEnd().split("\n").slice(-maxLines).join("\n").slice(-maxChars);
  return redact(tail).replace(/```/g, "'''").trim();
}

/** Entscheidung nach dem Gate: erfolgreich oder übersprungen → weiter; fehlgeschlagen oder Zeitlimit → Rückgabe in den Bau,
 *  bei aufgebrauchtem maxReworks → failed (#94). Nie review mit einem Image, das nicht baut. */
export function buildGateDecision(plan: GatePlan | null, result: GateResult | null, opts: GateOpts): GateDecision {
  if (!plan || !result || (result.exitCode === 0 && !result.timedOut)) return { next: "continue" };
  const cmd = plan.kind === "compose" ? `docker compose -f ${plan.file} build` : `docker build -f ${plan.file} .`;
  const at = `auf dem Commit \`${opts.sha.slice(0, 7)}\` des Pull Requests`;
  const reason = result.refused
    ? `\`${cmd}\` wurde ${at} nicht ausgeführt: ${result.refused}`
    : result.timedOut
    ? `\`${cmd}\` hat ${at} das Zeitlimit von ${opts.timeoutMinutes} Minuten überschritten und wurde abgebrochen. Das zählt als fehlgeschlagener Build.`
    : `\`${cmd}\` ist ${at} fehlgeschlagen (Exit-Code ${result.exitCode}).`;
  const tail = gateLogTail(result.output);
  const log = tail ? "Ende des Build-Logs:\n```\n" + tail + "\n```\n\n" : "";
  if (opts.reworks >= opts.maxReworks) {
    return {
      next: "failed", status: "failed", marker: GATE_FAILED_MARKER,
      comment: `### 🧱 ${GATE_FAILED_TITLE}\n\n**Grund:** ${reason}\n\n` + log +
        `Seit der letzten Freigabe gab es bereits ${opts.reworks} Rückgaben aus Build-Gate und Abnahme (Limit \`maxReworks\`: ${opts.maxReworks}). ` +
        `Die Factory gibt deshalb nicht noch einmal in den Bau zurück, und ohne baubares Image geht der Pull Request nicht ins Review.\n\n` +
        `_Schreib einen Kommentar mit einem Hinweis (z. B. was am Build zu ändern ist), dann versucht die Factory es erneut: ` +
        `neuer Bau auf demselben Branch, danach wieder das Build-Gate._`,
    };
  }
  return {
    next: "rework", status: "working", marker: GATE_MARKER,
    comment: `### 🧱 Build-Gate: Docker-Image baut nicht\n\n**Grund:** ${reason}\n\n` +
      log +
      `Das Issue geht zurück in den Bau. Sorge dafür, dass \`${cmd}\` auf dem Stand des Pull Requests durchläuft ` +
      `(z. B. \`.dockerignore\`, \`COPY\`-Pfade, Abhängigkeiten), dann \`factory-verify\` und erneut pushen. ` +
      `In die Abnahme geht der Pull Request erst, wenn das Image baut.`,
  };
}

/** Der Runner baut als root mit Zugangsdaten in seiner Umgebung. Eine Compose-Datei aus dem PR darf deshalb nichts
 *  außerhalb des Klons in den Build holen (Kontexte, Dockerfile, Secrets) und keine Host-Rechte bekommen.
 *  `config` = Ausgabe von `docker compose config --format json` (Pfade absolut). null = zulässig, sonst der Grund. */
export function composeGateViolation(config: any, root: string): string | null {
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const top = real(root);
  const inside = (p: string) => { const r = real(p); return r === top || r.startsWith(top + sep); };
  const remote = (p: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(p) || p.startsWith("git@");
  for (const [name, svc] of Object.entries<any>(config?.services ?? {})) {
    const b = svc?.build;
    if (!b) continue;
    const context = typeof b === "string" ? b : String(b.context ?? ".");
    const ctx = isAbsolute(context) ? context : join(root, context);
    if (!remote(context) && !inside(ctx)) return `Der Build-Kontext von \`${name}\` liegt außerhalb des Repos.`;
    if (typeof b !== "object") continue;
    if (typeof b.dockerfile === "string" && !remote(context) && !inside(isAbsolute(b.dockerfile) ? b.dockerfile : join(ctx, b.dockerfile))) {
      return `Das Dockerfile von \`${name}\` liegt außerhalb des Repos.`;
    }
    for (const [k, v] of Object.entries<any>(b.additional_contexts ?? {})) {
      const p = String(v);
      if (!remote(p) && !/^(docker-image|service|oci-layout|target):/.test(p) && !inside(isAbsolute(p) ? p : join(root, p))) {
        return `Der zusätzliche Build-Kontext \`${k}\` von \`${name}\` liegt außerhalb des Repos.`;
      }
    }
    if (b.ssh) return `Der Build von \`${name}\` verlangt ssh, das gibt das Gate nicht frei.`;
    if (b.network === "host") return `Der Build von \`${name}\` verlangt network: host, das gibt das Gate nicht frei.`;
    if (b.privileged || (Array.isArray(b.entitlements) && b.entitlements.length)) return `Der Build von \`${name}\` verlangt privileged bzw. entitlements, das gibt das Gate nicht frei.`;
    // cache_to schreibt (lokal: beliebige Pfade des Servers, Registry: mit den Zugangsdaten des Runners)
    if (b.cache_to !== undefined && (!Array.isArray(b.cache_to) || b.cache_to.length)) return `Der Build von \`${name}\` verlangt cache_to, das gibt das Gate nicht frei.`;
    // cache_from vom Typ local liest beliebige Pfade des Servers
    if ([b.cache_from ?? []].flat().some((x: unknown) => /(^|,)\s*type\s*=\s*local\b/i.test(String(x)))) return `Der Build von \`${name}\` verlangt ein lokales cache_from, das gibt das Gate nicht frei.`;
    // tags würden Images des Servers (z. B. das Job-Image) mit dem Stand des PR überschreiben
    if (b.tags !== undefined && (!Array.isArray(b.tags) || b.tags.length)) return `Der Build von \`${name}\` setzt tags, das gibt das Gate nicht frei (es baut unter eigenen Tags).`;
  }
  for (const [k, v] of Object.entries<any>(config?.secrets ?? {})) {
    if (typeof v?.file === "string" && !inside(isAbsolute(v.file) ? v.file : join(root, v.file))) return `Das Secret \`${k}\` liegt außerhalb des Repos.`;
  }
  return null;
}

/** Nur das Nötigste aus der Umgebung des Runners: Build-Argumente aus der Compose-Datei können Variablen einsetzen. */
function gateEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_CERT_PATH", "DOCKER_TLS_VERIFY"]) {
    if (process.env[k]) env[k] = process.env[k]!;
  }
  return env;
}

/** Führt einen Gate-Befehl im Klon aus. Anders als run(): Ausgabe auch bei Fehler und Zeitüberschreitung, eigene Umgebung.
 *  Nach dem Zeitlimit SIGTERM, nach `graceMs` SIGKILL; danach kehrt es zurück, auch wenn Enkelprozesse die Pipes offen halten.
 *  stdout = nur die Standardausgabe (z. B. JSON von `docker compose config`), output = stdout und stderr für das Log. */
export async function gateExec(cmd: string[], cwd: string, timeoutMs: number, graceMs = 10_000): Promise<GateResult & { stdout: string }> {
  const proc = Bun.spawn(cmd, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: gateEnv() });
  const out: string[] = [], err: string[] = [];
  const collect = async (stream: ReadableStream<Uint8Array>, into: string[]) => {
    const dec = new TextDecoder();
    try { for await (const chunk of stream as any) into.push(dec.decode(chunk, { stream: true })); } catch {}
  };
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined, killTimer: ReturnType<typeof setTimeout> | undefined;
  const done = Promise.all([collect(proc.stdout, out), collect(proc.stderr, err), proc.exited]).then(([, , code]) => code as number);
  const expired = new Promise<number>((res) => {
    timer = setTimeout(() => {
      timedOut = true;
      try { proc.kill("SIGTERM"); } catch {}
      killTimer = setTimeout(() => { try { proc.kill("SIGKILL"); } catch {} res(137); }, graceMs);
    }, timeoutMs);
  });
  const code = await Promise.race([done, expired]).finally(() => { clearTimeout(timer); clearTimeout(killTimer); });
  const stdout = out.join(""), stderr = err.join("");
  return { exitCode: code, timedOut, stdout, output: [stdout, stderr].filter((t) => t.trim()).join("\n") };
}

/** Wertet `docker compose config --format json` aus: Zeitlimit, ungültige Datei oder unzulässiger Inhalt → refused,
 *  sonst die ausgewertete Konfiguration. Gelesen wird nur stdout, Warnungen auf stderr stören nicht. */
export function composeConfigCheck(exec: GateResult & { stdout: string }, root: string, timeoutMinutes: number): { config: any } | { refused: string } {
  if (exec.timedOut) return { refused: `\`docker compose config\` hat das Zeitlimit von ${timeoutMinutes} Minuten überschritten und wurde abgebrochen.` };
  if (exec.exitCode !== 0) return { refused: "Die Compose-Datei ist ungültig (`docker compose config` schlägt fehl)." };
  let config: any = null;
  try { config = JSON.parse(exec.stdout); } catch {}
  if (!config || typeof config !== "object") return { refused: "Die Compose-Datei ließ sich nicht auswerten." };
  const violation = composeGateViolation(config, root);
  return violation ? { refused: violation } : { config };
}

/** Baut die Images des Repos auf dem Commit `sha` (frischer Klon des Branches factory/<issue>) und räumt danach auf.
 *  Wirft nur, wenn das Gate selbst nicht laufen konnte (z. B. Klon fehlgeschlagen). */
async function runBuildGate(cfg: Config, repo: string, issue: number, sha: string, reworks: number): Promise<GateDecision> {
  const dir = join(cfg.dataDir, "gate", `${repo.replace("/", "__")}__${issue}`);
  const override = `${dir}.override.yml`;
  rmSync(dir, { recursive: true, force: true });
  rmSync(override, { force: true });
  mkdirSync(dirname(dir), { recursive: true });
  const opts: GateOpts = { sha, timeoutMinutes: cfg.buildGateTimeoutMinutes ?? GATE_TIMEOUT_MINUTES, reworks, maxReworks: cfg.maxReworks };
  let plan: GatePlan | null = null;
  try {
    await run(["gh", "repo", "clone", repo, dir, "--", "--quiet", "--depth", "50", "--single-branch", "--branch", `factory/${issue}`], { timeoutMs: 10 * 60_000 });
    await run(["git", "-C", dir, "checkout", "--quiet", "--detach", sha]);
    // Nur normale Dateien, keine Symlinks auf Dateien des Servers
    plan = buildGatePlan(repo, issue, sha, (f) => { try { return lstatSync(join(dir, f)).isFile(); } catch { return false; } });
    if (!plan) { log("gate:skipped", { repo, issue, sha }); return buildGateDecision(null, null, opts); }
    log("gate:building", { repo, issue, sha, kind: plan.kind, project: plan.project });
    let result: GateResult | null = null;
    if (plan.kind === "compose") {
      const CONFIG_MINUTES = 2;
      const config = await gateExec(["docker", "compose", "-p", plan.project, "-f", plan.file, "config", "--format", "json"], dir, CONFIG_MINUTES * 60_000);
      const check = composeConfigCheck(config, dir, CONFIG_MINUTES);
      if ("refused" in check) result = { exitCode: config.exitCode || 1, timedOut: config.timedOut, output: config.exitCode !== 0 ? config.output : "", refused: check.refused };
      else {
        // Eigene Tags für alle gebauten Images; die Override-Datei liegt außerhalb des Klons
        const gated = composeGateOverride(plan, check.config, sha, override);
        writeFileSync(override, JSON.stringify(gated.override, null, 2));
        plan = gated;
      }
    }
    result ??= await gateExec(plan.build, dir, opts.timeoutMinutes * 60_000);
    log("gate:finished", { repo, issue, sha, kind: plan.kind, exitCode: result.exitCode, timedOut: result.timedOut, refused: result.refused ?? null });
    return buildGateDecision(plan, result, opts);
  } finally {
    for (const cmd of plan?.cleanup ?? []) await gateExec(cmd, dir, 5 * 60_000).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
    rmSync(override, { force: true });
  }
}

// Das Gate läuft neben der Hauptschleife (Abnahme-Befund S-11): finish() startet es und kehrt sofort zurück, der
// beendete Bau-Container bleibt bis zum Ergebnis liegen. tick() ruft finish() in jedem Durchlauf erneut auf und wertet
// das Ergebnis aus, sobald es da ist. Andere Issues und Repos laufen währenddessen normal weiter.
// Nach einem Neustart des Runners ist die Liste leer, das Gate startet dann für den liegenden Container neu.
type GateOutcome = { issue: Issue; decision: GateDecision } | { error: string };
type GateTask = { sha: string; done: Promise<void>; outcome?: GateOutcome };
const gates = new Map<string, GateTask>(); // Schlüssel: crashKey(repo, issue)

/** Laufende Gates (noch ohne Ergebnis): belegen je einen Platz aus maxParallel. */
const runningGates = () => [...gates.values()].filter((t) => !t.outcome).length;

/** Startet das Gate im Hintergrund. Wirft nie; Fehler landen als { error } im Ergebnis. */
function startBuildGate(cfg: Config, repo: string, issue: number, sha: string): void {
  const task: GateTask = { sha, done: Promise.resolve() };
  task.done = (async () => {
    try {
      // Rückgaben aus Gate und Abnahme seit der letzten Freigabe zählen gemeinsam gegen maxReworks (#94)
      const gateIssue = JSON.parse(await gh(["issue", "view", String(issue), "-R", repo, "--json", "number,title,body,url,labels,comments"])) as Issue;
      task.outcome = { issue: gateIssue, decision: await runBuildGate(cfg, repo, issue, sha, reworksSinceApproval(gateIssue)) };
    } catch (e) {
      task.outcome = { error: redact(`Das Build-Gate konnte nicht laufen: ${String(e).slice(0, 500)}`) };
    }
  })();
  gates.set(crashKey(repo, issue), task);
  log("gate:started", { repo, issue, sha });
}

/** Für Tests: wartet, bis alle laufenden Gates ein Ergebnis haben. */
export const settleBuildGates = () => Promise.all([...gates.values()].map((t) => t.done));

/** Exit-Code von factory-claude/factory-implement-spec: Claude-Aufruf nach Sub-Agent-Stopp ohne Erfolg beendet */
export const STOP_EXIT = 75;

/** Von factory-claude festgehaltener Stopp eines Hintergrund-Sub-Agents (`subagent-stop.json` im Job-Ordner). */
export type SubagentStop = {
  subagent?: string | null; ticket?: number | null; message?: string; killed?: boolean; grace_seconds?: number; step?: string | null;
  /** Claude Code hat sich nach der Meldung selbst beendet (killed: false): dessen Exit-Code */
  exit?: number;
  /** Von factory-claude zum Zeitpunkt des Stopps ermittelt (factory-stuck-call.mjs) */
  cause?: { calls?: { tool?: unknown; command?: unknown; background?: unknown }[]; text?: string } | null;
  /** Von factory-subagent-stop: Ergebnis der Übernahme (red = Checks rot, failed = Namen der roten Checks) */
  salvage?: { result?: string; failed?: unknown[] } | null;
  /** Von factory-implement-spec: der einmalige Neuversuch eines Tickets ist gescheitert (#85) */
  retried?: boolean;
  /** Das neu versuchte Ticket (fehlt in älteren Akten, dann `ticket`) */
  retried_ticket?: number | null;
  /** Neuversuch ohne Stopp gescheitert: dessen Exit-Code; die Akte ist dann der rote Stopp davor */
  retry_exit?: number;
};

/** Grund für den Fehlerkommentar, wenn ein Claude-Aufruf nach der Stopp-Meldung ohne Erfolg endete: vom Job beendet
 *  (hing weiter, killed: true) oder von Claude Code selbst (killed: false, z. B. mit Fehler). */
export function subagentStopProblem(stop: SubagentStop): string {
  const who = stop.subagent ? `Der Sub-Agent „${stop.subagent}“${stop.ticket ? ` (Ticket #${stop.ticket})` : ""}` : "Ein Sub-Agent";
  const grace = stop.grace_seconds ? ` ${stop.grace_seconds} Sekunden` : "";
  const exit = typeof stop.exit === "number" && stop.exit !== 0 ? ` (Exit-Code ${stop.exit})` : "";
  const after = stop.killed === true
    ? `Danach hat sich der Claude-Aufruf nicht beendet, der Job hat ihn nach${grace} Wartezeit abgebrochen.`
    : `Danach hat sich der Claude-Aufruf selbst beendet${exit}, ohne dass der Schritt fertig war.`;
  const text = `${who} lief nach dem letzten Turn im Hintergrund weiter und wurde von Claude Code nach 10 Minuten gestoppt. ${after}`;
  if (!stop.retried) return text;
  // Gescheiterter einmaliger Neuversuch eines Tickets mit roten Checks (factory-implement-spec, #85)
  const failed = Array.isArray(stop.salvage?.failed) ? stop.salvage.failed.map((n) => "`" + String(n).replace(/`/g, "'") + "`").join(", ") : "";
  const retriedTicket = stop.retried_ticket ?? stop.ticket;
  const ticket = retriedTicket ? `Ticket #${retriedTicket}` : "Das Ticket";
  const why = `${ticket} wurde einmal neu versucht, weil die Checks aus \`.factory/setup.json\` auf seinem Stand nicht grün waren`;
  const end = ` Einen weiteren Versuch gibt es in diesem Lauf nicht.`;
  // Neuversuch ohne Stopp gescheitert: die Akte ist der rote Stopp von vorher
  if (typeof stop.retry_exit === "number") {
    return `${text} ${why}${failed ? ` (${failed})` : ""}; der Neuversuch endete ohne gültiges Ergebnis (Exit-Code ${stop.retry_exit}).${end}`;
  }
  // Im Neuversuch ein anderer Sub-Agent gestoppt (z. B. ohne Ticketnummer im Namen)
  if (stop.ticket !== retriedTicket) return `${text} ${why}; dieser Stopp geschah im Neuversuch.${end}`;
  return `${text} ${why}; auch der Neuversuch wurde so gestoppt` +
    (stop.salvage?.result === "red" ? `, und die Checks blieben rot${failed ? ` (${failed})` : ""}.` : ".") + end;
}

/** Woran der gestoppte Sub-Agent hing (#86): offene Aufrufe aus der stream-json-Ausgabe des Jobs (`stream`, claude.jsonl).
 *  Findet der Runner dort nichts (z. B. Anfang der Datei abgeschnitten), nimmt er die von factory-claude festgehaltenen
 *  Aufrufe. Ergebnis ist ein Satz für den Fehlerkommentar, noch ungeschwärzt. */
export function subagentStopCause(stop: SubagentStop, stream: string): string {
  let calls = stuckCalls(stream, stop.subagent);
  if (!calls.length && Array.isArray(stop.cause?.calls)) {
    calls = stop.cause.calls.filter((c) => c && typeof c.command === "string")
      .map((c) => ({ tool: String(c.tool ?? "?"), command: String(c.command), background: c.background === true }));
  }
  return stuckCauseText(stop.subagent, calls);
}

/** Wertet einen beendeten Container aus und räumt ihn weg. `reason` = Grund, warum der Runner ihn beendet hat. */
async function finish(cfg: Config, c: Container, reason?: string) {
  const gateKey = crashKey(c.repo, c.issue);
  // Build-Gate läuft noch: Container liegen lassen, nächster Durchlauf schaut wieder
  const pendingGate = gates.get(gateKey);
  if (!reason && pendingGate && !pendingGate.outcome) return;
  const dir = jobDir(cfg, c.repo, c.issue);
  const status: { status?: string; step?: string; pr?: string; unresolved?: boolean } = readJobJson(join(dir, "status.json")) ?? {};
  let result: any = {};
  const tail = readJobFile(join(dir, "claude.jsonl"), 500_000) ?? "";
  try { result = JSON.parse(tail.trim().split("\n").pop() ?? ""); } catch {}

  const endStates: Record<Phase, string[]> = {
    check: ["approved", "question", "rejected", "failed"],
    build: ["accepting", "question", "failed"],
    accept: ["review", "working", "question", "failed"], // working = Rückgabe an die Entwicklung
  };
  // Claude-Aufruf nach Sub-Agent-Stopp ohne Erfolg beendet (factory-claude bzw. factory-implement-spec, Exit-Code 75):
  // vom Job beendet, weil er hing (killed: true), oder von Claude Code selbst
  const stop: SubagentStop | null = readJobJson(join(dir, "subagent-stop.json"), 20_000);
  const stopped = !reason && c.exitCode !== 0 && !!stop && (stop.killed === true || c.exitCode === STOP_EXIT || typeof stop.retry_exit === "number");
  let problem = reason ?? (stopped ? redact(subagentStopProblem(stop)) : null);
  const cause = stopped ? redact(subagentStopCause(stop, tail)).replace(/\n/g, " ") : null;
  if (!problem && !(status.status && endStates[c.phase].includes(status.status))) problem = "Der Lauf hat kein Ergebnis gemeldet.";
  if (!problem && (c.exitCode !== 0 || result.is_error)) problem = `Claude Code wurde mit einem Fehler beendet (Exit-Code ${c.exitCode}).`;
  if (!problem && c.phase === "build" && status.status === "accepting") problem = await checkBuild(c.repo, c.issue, dir, status.pr);
  // Build-Gate (#93): erst wenn das Image auf dem gepushten Commit baut, geht es in die Abnahme
  let gate: GateDecision = { next: "continue" };
  let gateIssue: Issue | null = null; // für die Rückgabe unten wiederverwendet, kein zweites gh issue view
  if (!problem && c.phase === "build" && status.status === "accepting") {
    const sha = String(readJobJson(join(dir, "verify.json"))?.sha ?? "");
    const task = gates.get(gateKey);
    // Noch kein Gate für diesen Stand: im Hintergrund starten, Auswertung in einem späteren Durchlauf
    if (!task || task.sha !== sha) { startBuildGate(cfg, c.repo, c.issue, sha); return; }
    gates.delete(gateKey);
    const outcome = task.outcome!;
    if ("error" in outcome) problem = outcome.error;
    else { gate = outcome.decision; gateIssue = outcome.issue; }
  }
  else if (gates.get(gateKey)?.outcome) gates.delete(gateKey); // fertiges Gate eines überholten Stands verwerfen
  const ended = !problem;
  const metricStatus = !ended ? "failed" : gate.next !== "continue" ? gate.status
    : status.status === "review" && status.unresolved ? "unresolved" : status.status;

  log("job:finished", {
    repo: c.repo, issue: c.issue, phase: c.phase, exitCode: c.exitCode, status: metricStatus, problem,
    minutes: result.duration_ms ? Math.round(result.duration_ms / 60000) : null,
    turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null,
  });
  const errTail = redact(readJobFile(join(dir, "claude.err"), 1500) ?? "");
  // Kurze Zusammenfassung des Laufs dauerhaft festhalten: Grundlage für den Verbesserungs-Lauf
  try {
    const runsDir = join(cfg.dataDir, "runs");
    mkdirSync(runsDir, { recursive: true });
    writeFileSync(join(runsDir, `${new Date().toISOString().replace(/[:.]/g, "-")}__${c.repo.replace("/", "__")}__${c.issue}__${c.phase}.json`), JSON.stringify({
      repo: c.repo, issue: c.issue, phase: c.phase, mode: c.mode, exitCode: c.exitCode,
      status: metricStatus, problem, reported: status,
      result: typeof result.result === "string" ? redact(result.result.slice(0, 4000)) : null,
      turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null, errTail,
    }, null, 2));
  } catch (e) { log("runs:error", { error: String(e) }); }
  // Dauerhaft festhalten, auch nach dem Aufräumen: Grundlage für factory-stats
  const seconds = Math.max(0, Math.round((Date.parse(c.finishedAt) - Date.parse(c.startedAt)) / 1000));
  appendFileSync(join(cfg.dataDir, "metrics.jsonl"), JSON.stringify({
    t: new Date().toISOString(), repo: c.repo, issue: c.issue, phase: c.phase, mode: c.mode,
    status: metricStatus, exitCode: c.exitCode, seconds: Number.isFinite(seconds) ? seconds : null,
    turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null, model: cfg.model,
  }) + "\n");

  if (ended) {
    setState(cfg, c.repo, c.issue, {});
    if (gate.next !== "continue") { // Rückgabe in den Bau oder, bei aufgebrauchtem maxReworks, failed
      const issue = gateIssue!;
      await setStage(c.repo, issue, gate.status);
      await syncBoard(cfg, issue.url, gate.status);
      await comment(c.repo, c.issue, gate.marker, gate.comment);
    }
  } else {
    let detail = stopped ? String(stop.message ?? "").slice(-1500) : typeof result.result === "string" ? result.result.slice(-1500) : "";
    if (!detail) detail = errTail.slice(-800);
    detail = redact(detail).replace(/```/g, "'''").trim();
    const issue = JSON.parse(await gh(["issue", "view", String(c.issue), "-R", c.repo, "--json", "number,title,body,url,labels,comments"]));
    await setStage(c.repo, issue, "failed");
    await syncBoard(cfg, issue.url, "failed");
    await comment(c.repo, c.issue, `failed:${c.phase}`,
      `### ⚠️ Der Lauf wurde ohne gültiges Ergebnis beendet\n\n**Grund:** ${problem}\n\n` +
      (cause ? `**Woran er hing:** ${cause}\n\n` : "") +
      (detail ? "Letzte Ausgabe:\n```\n" + detail + "\n```\n\n" : "") +
      `_Schreib einen Kommentar mit einem Hinweis, dann versucht die Factory es erneut._`);
  }
  await docker(["rm", "-f", c.name]).catch(() => {});
}

// ---------- Vorschau pro Pull Request (optional) ----------

const CADDYFILE = "/etc/software-factory/Caddyfile";
const STATUS_SERVE_FILE = "/etc/software-factory/status-serve.json"; // Serve-Konfiguration des Tailscale-Sidecars
const PREVIEW_PORT = (slot: number) => 4000 + slot; // von außen erreichbar (mit Passwort, falls gesetzt)
const INTERNAL_PORT = (slot: number) => 5000 + slot; // nur lokal, dahinter läuft die App
// Nur lokal, reines HTTP mit demselben Login wie PREVIEW_PORT: Ziel des Tailscale-Nodes einer Vorschau.
// Eigener Port, weil PREVIEW_PORT mit Domain TLS spricht und dort nach Hostname zuordnet.
const TAILNET_PORT = (slot: number) => 4500 + slot;
let caddyWrittenTailnet: boolean | undefined; // Tailnet-Modus, mit dem das Caddyfile zuletzt geschrieben wurde
let tailnetHinted: string | null = null; // zuletzt geloggter Grund für den Rückfall auf IP:Port
let caddyHash: { password: string; hash: string } | null = null; // Hash gilt nur für das Passwort, aus dem er berechnet wurde
let caddyFresh = false; // Caddy einmal pro Runner-Start neu aufsetzen (Konfiguration kann sich geändert haben)
let caddyWrittenFor: string | null | undefined; // Passwort (null = ohne Login), mit dem das Caddyfile zuletzt geschrieben wurde
const previewNoticeLink = new Map<string, string>(); // repo#pr → Link, mit dem der Vorschau-Kommentar zuletzt abgeglichen wurde
const previewCrashes = new Map<string, CrashState>(); // Schlüssel: crashKey(repo, issue)
const crashKey = (repo: string, issue: number) => JSON.stringify([repo, issue]);
const crashKeyParts = (key: string) => JSON.parse(key) as [string, number];

export type Preview = { name: string; repo: string; issue: number; sha: string; slot: number; running: boolean; startedAt: string };

/** Vorschauen, deren Repo nicht mehr in der Konfiguration steht (laufend oder beendet). */
export const orphanPreviews = (previews: Preview[], repos: string[]) =>
  previews.filter((p) => !repos.includes(p.repo));

/** Absturz-Zähler einer Vorschau (pro Repo + Issue, nur im Speicher). */
export type CrashState = { sha: string; failures: number; failed: boolean };
export const MAX_PREVIEW_CRASHES = 3;
/** Erst nach so langer Laufzeit gilt ein Start als "läuft durch" (npm ci + Build + Start dauern Minuten). */
export const PREVIEW_STABLE_MINUTES = 10;
export type CrashAction = "keep" | "start" | "restart" | "give-up" | "skip";

/**
 * Entscheidet pro Zyklus über eine gewünschte Vorschau mit Stand `sha`.
 * `observed` ist der vorhandene Container mit diesem Stand (oder keiner).
 * keep = läuft (Zähler erst nach PREVIEW_STABLE_MINUTES Laufzeit zurückgesetzt), start = neu anlegen, restart = abgestürzt, wegräumen und neu starten,
 * give-up = zu oft abgestürzt, wegräumen und für diesen Stand nicht mehr starten, skip = bereits aufgegeben.
 */
export function previewCrashStep(state: CrashState | undefined, observed: { sha: string; running: boolean; startedAt: string } | undefined,
  sha: string, now = Date.now()): { action: CrashAction; state: CrashState } {
  // Neuer Stand: frischer Zähler
  const s = state?.sha === sha ? state : { sha, failures: 0, failed: false };
  if (!observed || observed.sha !== sha) return { action: s.failed ? "skip" : "start", state: s };
  if (observed.running) {
    // Erst ein stabiler Lauf unterbricht die Absturzserie; ein junger Container kann noch abstürzen
    const stable = now - Date.parse(observed.startedAt) >= PREVIEW_STABLE_MINUTES * 60_000;
    return { action: "keep", state: stable ? { sha, failures: 0, failed: false } : s };
  }
  const failures = s.failures + 1;
  if (failures >= MAX_PREVIEW_CRASHES) return { action: "give-up", state: { sha, failures, failed: true } };
  return { action: "restart", state: { sha, failures, failed: false } };
}

async function listPreviews(): Promise<Preview[]> {
  const names = (await docker(["ps", "-a", "--filter", "label=sf.preview=1", "--format", "{{.Names}}"])).split("\n").filter(Boolean);
  const result: Preview[] = [];
  for (const name of names) {
    const info = JSON.parse(await docker(["inspect", name]))[0];
    const l = info.Config.Labels;
    result.push({ name, repo: l["sf.repo"], issue: Number(l["sf.issue"]), sha: l["sf.sha"], slot: Number(l["sf.slot"]), running: info.State.Running, startedAt: info.State.StartedAt });
  }
  return result;
}

/** Tailnet-Name einer Vorschau (#74): Repo-Name (ohne Owner) + Issue + `-dev`, nur [a-z0-9-], ein gültiges DNS-Label
 *  (max. 63 Zeichen). Gekürzt wird nur der Repo-Teil, `-<issue>-dev` bleibt immer erhalten. */
export function previewTailnetName(repo: string, issue: number): string {
  const suffix = `-${issue}-dev`;
  const base = (repo.split("/").pop() ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const prefix = base.slice(0, 63 - suffix.length).replace(/-+$/, "");
  return prefix ? prefix + suffix : suffix.slice(1);
}

/** Tailnet-Suffix aus `tailnetHost` (alles nach dem ersten Punkt, ohne Schlusspunkt). Kein Punkt, leer oder "AUTO" → null. */
export function tailnetSuffix(tailnetHost: string | undefined): string | null {
  const host = (tailnetHost ?? "").trim().replace(/\.$/, "");
  const dot = host.indexOf(".");
  return dot > 0 && dot < host.length - 1 ? host.slice(dot + 1) : null;
}

export const previewLink = (cfg: Config, slot: number) =>
  cfg.preview?.domain ? `https://${cfg.preview.domain}:${PREVIEW_PORT(slot)}` : `http://${cfg.preview?.host}:${PREVIEW_PORT(slot)}`;

/** Vorschau-Passwort, falls gesetzt. Leerstring oder fehlend = kein Passwort (Vorschau ohne Login). */
export const previewPassword = (cfg: Config): string | null => cfg.preview?.password || null;

/** Text des Vorschau-Kommentars im PR. Login-Hinweis nur, wenn ein Passwort gesetzt ist (gleiche Regel wie im Caddyfile). */
export const previewNotice = (cfg: Config, link: string) =>
  `${MARK}preview -->\n### 🔍 Vorschau zum Durchklicken\n\n${link}\n\n` +
  (previewPassword(cfg)
    ? `Login: \`factory\` · Passwort: steht in \`/etc/software-factory/config.json\` auf dem Server.\n\n`
    : `Die Vorschau ist ohne Login direkt über den Link erreichbar.\n\n`) +
  `_Die Vorschau braucht nach jedem neuen Stand 1–2 Minuten zum Starten. Nach Merge oder Schließen des PRs wird sie entfernt._`;

/** Passwort-Hash für Caddy; ohne Passwort null (kein hash-password-Aufruf). Bei Passwortwechsel neu berechnet. */
export async function previewHash(cfg: Config, hashPassword = (pw: string) =>
  docker(["run", "--rm", "caddy:2-alpine", "caddy", "hash-password", "--plaintext", pw])): Promise<string | null> {
  const password = previewPassword(cfg);
  if (password === null) return null;
  if (caddyHash?.password !== password) caddyHash = { password, hash: (await hashPassword(password)).trim() };
  return caddyHash.hash;
}

export function caddyConfig(cfg: Config, slots: number[], hash: string | null, tailnet = false): string {
  const domain = cfg.preview?.domain;
  // Mit Domain holt Caddy selbst ein Zertifikat (Ports 80 und 443 müssen erreichbar sein). Ohne Domain nur HTTP.
  const global = domain ? `{\n  admin localhost:2019\n}` : `{\n  auto_https off\n  admin localhost:2019\n}`;
  // Ohne Passwort kein basic_auth: der Port leitet direkt an die App weiter. Passwort ohne Hash: fail-closed
  if (previewPassword(cfg) && !hash) throw new Error("Vorschau-Passwort gesetzt, aber kein Hash: Caddyfile wird nicht ohne Schutz geschrieben");
  const auth = previewPassword(cfg) ? `  basic_auth {\n    factory ${hash}\n  }\n` : "";
  const blocks = slots.map((slot) =>
    `${domain ? `${domain}:${PREVIEW_PORT(slot)}` : `:${PREVIEW_PORT(slot)}`} {\n${auth}  reverse_proxy 127.0.0.1:${INTERNAL_PORT(slot)}\n}`);
  // Tailnet-Vorschau (#74): pro Slot ein nur lokaler HTTP-Port mit demselben Login, Ziel des Tailscale-Nodes
  if (tailnet) for (const slot of slots) blocks.push(`http://:${TAILNET_PORT(slot)} {\n  bind 127.0.0.1\n${auth}  reverse_proxy 127.0.0.1:${INTERNAL_PORT(slot)}\n}`);
  if (domain) blocks.unshift(`${domain} {\n  respond "Software Factory: Vorschauen laufen auf eigenen Ports." 200\n}`);
  return `${global}\n\n${blocks.join("\n\n")}\n`;
}

/** Muss das Caddyfile wegen des Passworts neu geschrieben werden? (leer↔gesetzt oder anderes Passwort; undefined = noch nie geschrieben) */
export const caddyAuthChanged = (cfg: Config, writtenFor: string | null | undefined) => previewPassword(cfg) !== writtenFor;

async function writeCaddy(cfg: Config, previews: Preview[]) {
  if (!cfg.preview) return;
  // Passwort bei jedem Schreiben neu auswerten, damit ein Wechsel alle Slots erfasst
  const tailnet = previewTailnet(cfg) !== null;
  writeFileSync(CADDYFILE, caddyConfig(cfg, previews.map((p) => p.slot), await previewHash(cfg), tailnet));
  caddyWrittenFor = previewPassword(cfg);
  caddyWrittenTailnet = tailnet;
  const running = (await docker(["ps", "--filter", "name=^sf-caddy$", "--format", "{{.Names}}"])).trim();
  if (!running || !caddyFresh) {
    await docker(["rm", "-f", "sf-caddy"]).catch(() => {});
    // Zertifikate liegen im Volume sf-caddy-data und überleben Neustarts
    await docker(["run", "-d", "--name", "sf-caddy", "--network", "host", "--restart", "unless-stopped",
      "-v", `${CADDYFILE}:/etc/caddy/Caddyfile:ro`, "-v", "sf-caddy-data:/data", "caddy:2-alpine"]);
    caddyFresh = true;
  } else {
    await docker(["exec", "sf-caddy", "caddy", "reload", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]);
  }
}

const previewDir = (cfg: Config, name: string) => join(cfg.dataDir, "previews", name);

/** Tailnet-Suffix für Vorschau-Links, wenn Vorschauen eigene Tailscale-Nodes bekommen: nur mit TS_AUTHKEY
 *  (aus secrets.env, wie beim Status-Sidecar) und verwertbarem `tailnetHost`. Sonst null → Link mit IP/Domain und Port. */
export const previewTailnet = (cfg: Config, env: Record<string, string | undefined> = process.env) =>
  env.TS_AUTHKEY ? tailnetSuffix(cfg.tailnetHost) : null;

/** Präfix der Node-Container. Mit Unterstrichen, damit es nie mit Vorschau-Containern `sf-preview-<slug>-<issue>`
 *  kollidiert (der Slug enthält nur [a-z0-9-]; sonst hieße der Node für `o/x` wie die Vorschau von `ts/o-x`). */
const PREVIEW_NODE_PREFIX = "sf_preview_ts_";

/** State-Volume und Serve-Datei eines Node-Containers, allein aus seinem Namen (auch für verwaiste Nodes). */
const previewNodeFiles = (cfg: Config, name: string) =>
  ({ stateVolume: `${name}-state`, serveFile: join(cfg.dataDir, "preview-ts", `${name}.json`) });

/** Tailscale-Node einer Vorschau. Labels `sf.preview-ts`, `sf.repo`, `sf.issue` (bewusst ohne `software-factory` und
 *  `sf.preview`, damit Jobliste, Statusseite und Vorschau-Liste ihn nicht mitzählen). Eigenes State-Volume pro Vorschau;
 *  beim Entfernen wird der Node abgemeldet und das Volume gelöscht, der Name ist danach wieder frei (#75). */
export function previewNode(cfg: Config, repo: string, issue: number): TailscaleNode {
  const name = `${PREVIEW_NODE_PREFIX}${repoSlug(repo)}-${issue}`;
  const host = previewTailnetName(repo, issue);
  return {
    name, host, ...previewNodeFiles(cfg, name),
    labels: { "sf.preview-ts": "1", "sf.repo": repo, "sf.issue": String(issue), "sf.tailnet-host": host },
  };
}

/** Meldet einen Vorschau-Node ab, löscht Container, State-Volume und Serve-Datei (#75). Fehler werden nur geloggt. */
async function retirePreviewNode(node: TailscaleNode) {
  await retireTailscaleNode({
    docker,
    onLogoutError: (e) => log("preview:tailnet-logout-failed", { node: node.name, error: String(e) }),
    onVolumeError: (e) => log("preview:tailnet-volume-failed", { node: node.name, volume: node.stateVolume, error: String(e) }),
  }, node).catch((e) => log("preview:tailnet-error", { node: node.name, error: String(e) }));
  rmSync(node.serveFile, { force: true });
}

/** Startet den Node einer Vorschau: Port 80 im Tailnet → lokaler Caddy-Port (Login greift weiter), kein Funnel.
 *  Liefert den Tailnet-Link oder null, wenn der Start scheitert (dann neuer Versuch im nächsten Zyklus). */
async function startPreviewNode(cfg: Config, tailnet: string, repo: string, issue: number, slot: number): Promise<string | null> {
  const node = previewNode(cfg, repo, issue);
  try {
    mkdirSync(dirname(node.serveFile), { recursive: true });
    await startTailscaleNode({ docker, writeFile: writeFileSync }, { ...node, port: TAILNET_PORT(slot) });
    return `http://${node.host}.${tailnet}`;
  } catch (e) {
    log("preview:tailnet-error", { repo, issue, error: String(e) });
    return null;
  }
}

/** Vorschau-Nodes ohne zugehörige Vorschau (gleiches Repo und Issue mit `sf.preview=1`), z. B. nach Runner-Absturz oder
 *  wenn das Repo nicht mehr konfiguriert ist. Nur Container mit dem Node-Präfix, die Statusseiten-Sidecar ist so nie dabei. */
export function orphanPreviewNodes(nodes: { name: string; repo: string; issue: number }[], previews: Pick<Preview, "repo" | "issue">[]) {
  const live = new Set(previews.map((p) => `${p.repo}#${p.issue}`));
  return nodes.filter((n) => n.name !== SIDECAR_NAME && n.name.startsWith(PREVIEW_NODE_PREFIX) && !live.has(`${n.repo}#${n.issue}`));
}

/** Node-Container (Label `sf.preview-ts=1` und Node-Präfix im Namen). */
async function listPreviewNodes() {
  const out = await docker(["ps", "-a", "--filter", "label=sf.preview-ts=1", "--format", '{{.Names}}\t{{.Label "sf.repo"}}\t{{.Label "sf.issue"}}']);
  return out.split("\n").filter(Boolean).map((line) => {
    const [name, repo, issue] = line.split("\t");
    return { name, repo, issue: Number(issue) };
  }).filter((n) => n.name.startsWith(PREVIEW_NODE_PREFIX));
}

/** Postet den Vorschau-Kommentar eines PRs einmal. Steht im vorhandenen Kommentar noch ein anderer Link und ist der neue
 *  ein Tailnet-Link (Node kam später dazu), wird er auf den neuen Link aktualisiert: Kein IP:Port-Link bleibt stehen. */
async function syncPreviewNotice(cfg: Config, repo: string, pr: number, link: string, tailnetLink: boolean) {
  const key = `${repo}#${pr}`;
  if (previewNoticeLink.get(key) === link) return;
  const comments = JSON.parse(await gh(["pr", "view", String(pr), "-R", repo, "--json", "comments"])).comments as Comment[];
  const existing = comments.find((c) => isFactoryComment(c) && c.body.includes(`${MARK}preview -->`));
  if (!existing) {
    await gh(["pr", "comment", String(pr), "-R", repo, "--body-file", "-"], previewNotice(cfg, link));
  } else if (tailnetLink && !existing.body.includes(`\n${link}\n`)) {
    const id = existing.url?.match(/#issuecomment-(\d+)$/)?.[1];
    if (!id) { log("preview:notice-edit-failed", { repo, pr, error: "Kommentar-ID fehlt" }); return; }
    await gh(["api", "-X", "PATCH", `repos/${repo}/issues/comments/${id}`, "--input", "-"], JSON.stringify({ body: previewNotice(cfg, link) }));
    log("preview:notice-updated", { repo, pr, url: link });
  }
  previewNoticeLink.set(key, link);
}

/** Entfernt Container, Tailscale-Node und Quellordner einer Vorschau und loggt den Grund. */
async function removePreview(cfg: Config, p: Preview, event: "preview:stopped" | "preview:failed", reason: string) {
  await docker(["rm", "-f", p.name]).catch(() => {});
  // Node mit entfernen, auch wenn der Tailnet-Modus inzwischen aus ist (sonst bliebe er verwaist stehen).
  // Ohne Node-Container (Fallback-Modus) nichts abmelden: sonst stünde bei jedem Entfernen ein falscher Fehler im Log.
  const node = previewNode(cfg, p.repo, p.issue);
  if ((await listPreviewNodes()).some((n) => n.name === node.name)) await retirePreviewNode(node);
  rmSync(previewDir(cfg, p.name), { recursive: true, force: true });
  log(event, { repo: p.repo, issue: p.issue, sha: p.sha, reason });
}

/** Startet/aktualisiert Vorschauen für offene Factory-PRs und räumt alte weg. */
async function syncPreviews(cfg: Config, repo: string, issues: Issue[]) {
  if (!cfg.preview) return;
  const max = cfg.preview.max ?? 1;
  let previews = (await listPreviews()).filter((p) => p.repo === repo);
  const wanted = new Map<number, { url: string; number: number; sha: string }>();
  for (const issue of issues.filter((i) => stageOf(i) === "review")) {
    const pr = JSON.parse(await gh(["pr", "list", "-R", repo, "--head", `factory/${issue.number}`, "--state", "open", "--json", "number,url,headRefOid"]))[0];
    if (pr) wanted.set(issue.number, { url: pr.url, number: pr.number, sha: pr.headRefOid });
  }

  // Absturz-Zähler von Issues ohne offenen PR vergessen
  for (const key of previewCrashes.keys()) {
    const [r, nr] = crashKeyParts(key);
    if (r === repo && !wanted.has(nr)) previewCrashes.delete(key);
  }

  // Auch ein reiner Passwortwechsel in der Config schreibt das Caddyfile neu (Container bleiben stehen)
  const tailnet = previewTailnet(cfg);
  if (tailnet) tailnetHinted = null;
  else {
    const reason = process.env.TS_AUTHKEY ? "tailnetHost" : "TS_AUTHKEY";
    if (tailnetHinted !== reason) log("preview:tailnet-skipped", { reason, hint: reason === "TS_AUTHKEY"
      ? "TS_AUTHKEY in /etc/software-factory/secrets.env eintragen, damit Vorschauen eigene Tailnet-Namen bekommen"
      : "tailnetHost in /etc/software-factory/config.json setzen (z. B. factory-1.tail1234.ts.net), damit Vorschauen eigene Tailnet-Namen bekommen" });
    tailnetHinted = reason;
  }
  // Auch ein Wechsel des Tailnet-Modus (tailnetHost geändert) schreibt das Caddyfile neu
  let changed = !caddyFresh || caddyAuthChanged(cfg, caddyWrittenFor) || caddyWrittenTailnet !== (tailnet !== null);
  // Weg mit Vorschauen ohne offenen PR, mit altem Stand oder abgestürzt
  for (const p of previews) {
    const w = wanted.get(p.issue);
    let action: CrashAction = "keep";
    if (w && w.sha === p.sha) {
      const d = previewCrashStep(previewCrashes.get(crashKey(repo, p.issue)), p, w.sha);
      previewCrashes.set(crashKey(repo, p.issue), d.state);
      action = d.action;
    }
    if (!w || w.sha !== p.sha || action === "restart" || action === "give-up") {
      if (action === "give-up") await removePreview(cfg, p, "preview:failed", `${MAX_PREVIEW_CRASHES} Abstürze in Folge, kein Neustart bis zum nächsten Stand`);
      else await removePreview(cfg, p, "preview:stopped", !w ? "kein offener PR" : w.sha !== p.sha ? "neuer Stand" : "abgestürzt");
      changed = true;
    }
  }
  const all = await listPreviews();
  previews = all.filter((p) => p.repo === repo);
  const usedSlots = new Set(all.map((p) => p.slot));

  for (const [issueNr, pr] of wanted) {
    if (previews.some((p) => p.issue === issueNr)) continue;
    // Für diesen Stand aufgegeben: kein Start, kein Slot
    const d = previewCrashStep(previewCrashes.get(crashKey(repo, issueNr)), undefined, pr.sha);
    previewCrashes.set(crashKey(repo, issueNr), d.state);
    if (d.action === "skip") continue;
    const slot = Array.from({ length: max }, (_, i) => i + 1).find((s) => !usedSlots.has(s));
    if (!slot) { log("preview:no-slot", { repo, issue: issueNr }); continue; }
    usedSlots.add(slot);
    const name = `sf-preview-${repoSlug(repo)}-${issueNr}`;
    const image = await imageFor(cfg, repo);

    // 1. Quellcode in einem kurzen Container mit GitHub-Zugang holen …
    const src = previewDir(cfg, name);
    rmSync(src, { recursive: true, force: true });
    mkdirSync(src, { recursive: true });
    chownSync(src, CONTAINER_UID, CONTAINER_UID);
    const ghToken = (await gh(["auth", "token"])).trim();
    await docker(["run", "--rm", "-e", `REPO=${repo}`, "-e", `BRANCH=factory/${issueNr}`, "-e", "GH_TOKEN",
      "-v", `${src}:/src`, "--entrypoint", "bash", image, "-c",
      `gh auth setup-git >/dev/null && gh repo clone "$REPO" /src/app -- --quiet --depth 1 --branch "$BRANCH"`], { GH_TOKEN: ghToken });

    // 2. … und die App ohne jegliche Zugangsdaten starten
    await docker(["run", "-d", "--name", name,
      "--label", "sf.preview=1", "--label", `sf.repo=${repo}`, "--label", `sf.issue=${issueNr}`,
      "--label", `sf.sha=${pr.sha}`, "--label", `sf.slot=${slot}`,
      "-p", `127.0.0.1:${INTERNAL_PORT(slot)}:3000`,
      "--memory", cfg.preview.memory ?? "1500m", "--pids-limit", "2048",
      "-v", `${src}/app:/app`, "--entrypoint", "/factory/preview.sh", image]);
    changed = true;
    log("preview:started", { repo, issue: issueNr, pr: pr.number });
  }

  // 3. Mit Tailnet: jede Vorschau ohne Node bekommt einen (neu gestartet, früherer Start gescheitert oder Tailnet-Modus
  //    erst später an). Dann Kommentar posten bzw. auf den Tailnet-Link aktualisieren.
  const nodes = tailnet ? new Set((await listPreviewNodes()).map((n) => n.name)) : new Set<string>();
  for (const p of (await listPreviews()).filter((x) => x.repo === repo)) {
    const pr = wanted.get(p.issue);
    if (!pr || pr.sha !== p.sha) continue;
    let link: string | null = null;
    if (tailnet) {
      link = nodes.has(previewNode(cfg, repo, p.issue).name)
        ? `http://${previewTailnetName(repo, p.issue)}.${tailnet}`
        : await startPreviewNode(cfg, tailnet, repo, p.issue, p.slot);
    }
    await syncPreviewNotice(cfg, repo, pr.number, link ?? previewLink(cfg, p.slot), link !== null);
  }
  if (changed) await writeCaddy(cfg, await listPreviews());
}

/** Räumt einmal pro Zyklus Vorschauen von Repos weg, die aus `repos` entfernt wurden, und gibt ihre Slots frei. */
async function cleanupOrphanPreviews(cfg: Config) {
  // Absturz-Zähler entfernter Repos vergessen
  for (const key of previewCrashes.keys()) if (!cfg.repos.includes(crashKeyParts(key)[0])) previewCrashes.delete(key);
  if (cfg.preview) {
    const orphans = orphanPreviews(await listPreviews(), cfg.repos);
    for (const p of orphans) await removePreview(cfg, p, "preview:stopped", "Repo nicht mehr konfiguriert");
    if (orphans.length) await writeCaddy(cfg, await listPreviews());
  }
  // Verwaiste Vorschau-Nodes (#75), auch wenn `preview` inzwischen aus der Config entfernt wurde
  const previews = await listPreviews();
  for (const n of orphanPreviewNodes(await listPreviewNodes(), previews)) {
    // Name aus dem Container (nicht neu berechnet), Volume und Serve-Datei folgen daraus wie bei previewNode
    await retirePreviewNode({ ...previewNode(cfg, n.repo, n.issue), name: n.name, ...previewNodeFiles(cfg, n.name) });
    log("preview:tailnet-orphan-removed", { node: n.name, repo: n.repo, issue: n.issue });
  }
}

// ---------- Verbesserungs-Lauf ----------
// Wertet alle bisherigen Läufe aus und schlägt Änderungen an Playbook/Skills als PR im Factory-Repo vor.
// Auslöser: `factory-improve` (legt eine Anforderungs-Datei an) oder automatisch alle improve.everyDays Tage.
// Belegt einen Agent-Platz wie jeder andere Lauf.

async function improveRunning(cfg: Config): Promise<boolean> {
  const lines = (await docker(["ps", "-a", "--filter", "label=sf.improve=1", "--format", "{{.Names}}|{{.State}}|{{.RunningFor}}"])).trim().split("\n").filter(Boolean);
  let running = false;
  for (const line of lines) {
    const [name, state] = line.split("|");
    if (state === "running") {
      const started = JSON.parse(await docker(["inspect", name]))[0].State.StartedAt;
      if ((Date.now() - Date.parse(started)) / 60000 <= cfg.jobTimeoutMinutes) { running = true; continue; }
      log("improve:timeout", { container: name });
      await docker(["kill", name]).catch(() => {});
    }
    const out = await docker(["logs", "--tail", "5", name]).catch(() => "");
    log("improve:finished", { container: name, tail: redact(out.trim().slice(-600)) });
    await docker(["rm", "-f", name]).catch(() => {});
  }
  return running;
}

async function maybeImprove(cfg: Config, freeSlots: number) {
  if (freeSlots <= 0) return;
  const requested = join(cfg.dataDir, "improve-requested");
  const lastRun = join(cfg.dataDir, "improve-last");
  const days = cfg.improve?.everyDays;
  const due = !!days && (!existsSync(lastRun) || Date.now() - statSync(lastRun).mtimeMs > days * 86400000);
  if (!existsSync(requested) && !due) return;
  rmSync(requested, { force: true });
  if (!cfg.factoryRepo) { log("improve:error", { error: "factoryRepo fehlt in der Config" }); return; }
  writeFileSync(lastRun, new Date().toISOString());

  const work = join(cfg.dataDir, "improve-work");
  const runs = join(cfg.dataDir, "runs");
  const metrics = join(cfg.dataDir, "metrics.jsonl");
  mkdirSync(work, { recursive: true }); mkdirSync(runs, { recursive: true });
  if (!existsSync(metrics)) writeFileSync(metrics, "");
  chownSync(work, CONTAINER_UID, CONTAINER_UID);
  const ghToken = (await gh(["auth", "token"])).trim();
  const authVar = process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
  await docker(["run", "-d", "--name", "sf-improve", "--label", "sf.improve=1",
    ...agentLimits(cfg),
    "-e", `REPO=${cfg.factoryRepo}`, "-e", `MODEL=${cfg.model}`, "-e", "GH_TOKEN", "-e", authVar,
    "-v", `${work}:/work`, "-v", `${runs}:/data/runs:ro`, "-v", `${metrics}:/data/metrics.jsonl:ro`,
    "--entrypoint", "/factory/improve.sh", cfg.image], { GH_TOKEN: ghToken });
  log("improve:started", { repo: cfg.factoryRepo });
}

// ---------- Hauptschleife ----------

/** Ein Lauf ging verloren (z. B. Server-Neustart): einmal automatisch neu starten, danach entscheidet der Mensch. */
async function lostJob(cfg: Config, repo: string, issue: Issue): Promise<boolean> {
  const s = getState(cfg, repo, issue.number);
  if ((s.lostRetries ?? 0) < 1) { setState(cfg, repo, issue.number, { ...s, lostRetries: (s.lostRetries ?? 0) + 1 }); return true; }
  await setStage(repo, issue, "failed");
  await syncBoard(cfg, issue.url, "failed");
  await comment(repo, issue.number, `failed:${lastFactoryMarker(issue)?.phase ?? "build"}`,
    `### ⚠️ Der Lauf ist wiederholt verloren gegangen\n\nDie Factory startet ihn nicht noch einmal automatisch, damit keine Endlosschleife entsteht.\n\n_Schreib einen Kommentar, dann versucht sie es erneut._`);
  setState(cfg, repo, issue.number, {});
  return false;
}

async function tickRepo(cfg: Config, repo: string, containers: Container[], slots: { free: number }) {
  const issues: Issue[] = (await listOpenIssues(cfg, repo))
    // Sub-Issues (z. B. Tickets aus /to-tickets) sind Teil ihrer Spec und keine eigenen Aufgaben
    .filter((i) => !i.parent);
  issues.sort((a, b) => a.number - b.number); // älteste zuerst
  const openNumbers = new Set(issues.map((i) => i.number));

  // Label entfernt oder Issue geschlossen → laufenden Job stoppen und als beendet erfassen
  for (const c of containers.filter((c) => c.repo === repo && !openNumbers.has(c.issue))) {
    log("job:stopped", { repo, issue: c.issue, reason: "Label entfernt oder Issue geschlossen" });
    await docker(["kill", c.name]).catch(() => {});
    await docker(["rm", "-f", c.name]).catch(() => {});
    slots.free++;
  }

  // Alte Labels aus der ersten Version umstellen
  for (const issue of issues) {
    const legacy = LEGACY[stageOf(issue) ?? ""];
    if (legacy) await setStage(repo, issue, legacy);
  }

  // Review abgeschlossen: PR gemergt → Fertig
  const closed: Issue[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", "factory:review", "--state", "closed",
    "--json", "number,title,body,url,labels,comments", "--limit", "20"]));
  for (const issue of [...closed, ...issues.filter((i) => stageOf(i) === "review")]) {
    if (await findPr(repo, issue.number, "merged")) {
      await setStage(repo, issue, "done");
      await syncBoard(cfg, issue.url, "done");
      rmSync(jobDir(cfg, repo, issue.number), { recursive: true, force: true });
      rmSync(scenarioDir(cfg, repo, issue.number), { recursive: true, force: true });
      rmSync(stateFile(cfg, repo, issue.number), { force: true });
      log("job:done", { repo, issue: issue.number });
    }
  }

  for (const issue of issues) {
    const status = stageOf(issue);
    const running = containers.find((c) => c.repo === repo && c.issue === issue.number && openNumbers.has(c.issue));
    if (running) {
      // Genauen Schritt aus dem laufenden Job aufs Board bringen
      const step = readJobJson(join(jobDir(cfg, repo, issue.number), "status.json"), 10_000)?.step || undefined;
      if (status) await syncBoard(cfg, issue.url, status, step);
      continue;
    }
    // Build-Gate für dieses Issue läuft (oder ist noch nicht ausgewertet): noch keine Abnahme starten
    if (gates.has(crashKey(repo, issue.number))) continue;
    if (!status) { await setStage(repo, issue, "new"); }
    const current = stageOf(issue)!;
    await syncBoard(cfg, issue.url, current);
    if (current === "done") continue;

    // Was als Nächstes zu tun ist
    let phase: Phase | null = null;
    let mode: Mode = "new";
    let prUrl: string | undefined;
    let lost = false;
    const marker = lastFactoryMarker(issue);
    const answered = humanCommentsSinceFactory(cfg, issue).length > 0;
    if (current === "new") phase = "check";
    else if (current === "checking") { phase = "check"; mode = "retry"; lost = true; }          // Prüf-Job verloren
    else if (current === "approved") phase = "build";
    else if (current === "working") {
      phase = "build";
      mode = marker?.status === "rework" ? "rework" : "retry";                                  // Rückgabe aus der Abnahme oder Job verloren
      lost = mode === "retry";
      if (mode === "rework") prUrl = (await findPr(repo, issue.number, "open"))?.url;
    }
    else if (current === "accepting") { phase = "accept"; prUrl = (await findPr(repo, issue.number, "open"))?.url; }
    else if (answered && current === "question") { phase = (marker?.phase as Phase) ?? "check"; mode = "answer"; }
    else if (answered && current === "rejected") { phase = "check"; mode = "answer"; }
    else if (answered && current === "failed") { phase = (marker?.phase as Phase) ?? "build"; mode = "retry"; }
    else if (answered && current === "review") {
      prUrl = (await findPr(repo, issue.number, "open"))?.url;
      if (prUrl) { phase = "build"; mode = "change-request"; }
    }
    if (!phase) continue;
    // Ein gemeinsamer Platz-Pool für alle Phasen. Ohne freien Platz bleibt das Issue in seinem Status und kommt beim nächsten Durchlauf dran.
    if (slots.free <= 0) continue;
    if (lost && !(await lostJob(cfg, repo, issue))) continue;

    if (phase === "accept") {
      if (!prUrl) prUrl = (await findPr(repo, issue.number, "open"))?.url;
      const reworks = reworksSinceApproval(issue);
      const last = reworks >= cfg.maxReworks;
      await launch(cfg, repo, issue, "accept", mode, prUrl,
        `Abnahme-Runde: ${reworks + 1}${last ? " (letzte Runde: keine Rückgabe mehr. Bestanden → accepted, sonst unresolved)" : ""}`);
    } else {
      await launch(cfg, repo, issue, phase, mode, prUrl);
    }
    slots.free--;
  }

  await syncPreviews(cfg, repo, issues).catch((e) => log("preview:error", { repo, error: String(e) }));
}

async function tick(cfg: Config) {
  let containers = await listContainers();

  // 1. Beendete Container auswerten, zu lange laufende stoppen und als Fehlschlag erfassen
  for (const c of containers) {
    try {
      if (!c.running) { await finish(cfg, c); continue; }
      const minutes = (Date.now() - Date.parse(c.startedAt)) / 60000;
      if (minutes > cfg.jobTimeoutMinutes) {
        log("job:timeout", { repo: c.repo, issue: c.issue, minutes: Math.round(minutes) });
        await docker(["kill", c.name]).catch(() => {});
        await finish(cfg, { ...c, running: false, exitCode: 137, finishedAt: new Date().toISOString() },
          `Zeitlimit von ${cfg.jobTimeoutMinutes} Minuten überschritten.`);
      }
    } catch (e) {
      log("finish:error", { repo: c.repo, issue: c.issue, error: String(e) });
    }
  }
  const all = await listContainers();
  // Gate-Ergebnis ohne liegenden Bau-Container (z. B. von Hand entfernt): verwerfen, sonst bliebe das Issue gesperrt
  for (const [key, t] of gates) if (t.outcome && !all.some((c) => crashKey(c.repo, c.issue) === key)) gates.delete(key);
  containers = all.filter((c) => c.running);
  const improving = await improveRunning(cfg);
  // Ein laufendes Build-Gate belegt einen Platz wie ein Job (Docker-Build auf dem Server)
  const slots = { free: cfg.maxParallel - containers.length - runningGates() - (improving ? 1 : 0) };

  // Vorschauen entfernter Repos vor den Repo-Durchläufen wegräumen, damit ihre Slots frei sind
  await cleanupOrphanPreviews(cfg).catch((e) => log("preview:error", { error: String(e) }));

  // Ein fehlerhaftes Repo darf die anderen nicht blockieren
  for (const repo of cfg.repos) {
    try { await tickRepo(cfg, repo, containers, slots); }
    catch (e) { log("repo:error", { repo, error: String(e) }); }
  }

  await maybeImprove(cfg, slots.free).catch((e) => log("improve:error", { error: String(e) }));
}

/** Verzeichnis von main.ts im Git-Checkout des Runners. */
const RUNNER_DIR = dirname(fileURLToPath(import.meta.url));
/** Zuordnung Repo → DEV-URL für die Statusseite (SF-7, #30), liegt neben main.ts im Repo. */
const DEV_LINKS_FILE = join(RUNNER_DIR, "dev-links.json");
/** So oft schaut der Takt der PR-Karten nach fälligen Repos; GitHub fragt createPrSource pro Repo trotzdem höchstens
 *  alle PR_FETCH_INTERVAL_MS. */
const PR_TICK_INTERVAL_MS = 10_000;

async function main() {
  const once = process.argv.includes("--once");
  let cfg = loadConfig();
  if (!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) {
    log("config:error", { error: "Weder CLAUDE_CODE_OAUTH_TOKEN noch ANTHROPIC_API_KEY gesetzt" });
    process.exit(1);
  }
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN && process.env.ANTHROPIC_API_KEY) {
    log("config:warning", { warning: "Beide Login-Arten gesetzt. Es wird nur CLAUDE_CODE_OAUTH_TOKEN an die Jobs gegeben." });
  }
  // Statusseite im selben Prozess. Läuft nebenher und hält die Hauptschleife nicht auf.
  // Der Besitzer-Typ des Boards (User/Organization) bestimmt die Form des Board-Links. Er wird unabhängig von initBoard
  // ermittelt und bei jedem Tick erneut versucht, solange er für den Besitzer aus der Config unbekannt ist.
  const ownerType = once ? null
    : createOwnerType((owner) => run(["gh", "api", `users/${encodeURIComponent(owner)}`, "--jq", ".type"], { timeoutMs: 30_000 }), log);
  void ownerType?.resolve(cfg.project?.owner);
  if (!once) {
    const jobs = createJobSource({ inspect: () => inspectFactoryContainers((args) => docker(args, undefined, STATUS_DOCKER_TIMEOUT_MS)) });
    // Footer der Statusseite: einmal beim Start aus dem Git-Checkout des Runners, Build-Datum = jetzt (SF-7).
    const build = readBuildInfo((args) => execFileSync("git", args, {
      cwd: RUNNER_DIR, encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"],
    }), Date.now());
    // PR-Karten (SF-7, #29): eigener Takt, unabhängig von Seitenaufrufen und Hauptschleife (PR_TICK_INTERVAL_MS).
    // Die Seite liest nur den zuletzt geholten Stand. Das Zeitlimit beendet den gh-Prozess (run), nicht createPrSource.
    const prs = createPrSource({
      repos: () => cfg.repos, log,
      fetch: (repo) => fetchOpenPrs((args) => run(["gh", ...args], { timeoutMs: PR_FETCH_TIMEOUT_MS }), repo),
    });
    const tickPrs = () => { prs.tick().catch((e) => log("status:prs-error", { error: String(e) })); };
    tickPrs();
    setInterval(tickPrs, PR_TICK_INTERVAL_MS);
    // Runner-Health-Check (SF-15, #63): GitHub-API mit dem Host-Token über gh, Ergebnis kurz zwischengespeichert.
    const runner = createRunnerSource({
      config: () => cfg.selfHostedRunner, log,
      fetch: (org, name) => fetchOrgRunner((args) => run(["gh", ...args], { timeoutMs: RUNNER_FETCH_TIMEOUT_MS }), org, name),
    });
    startStatusServer({
      port: statusPort(cfg), log, runner,
      render: async (lang, orga) => renderStatusPage({
        ...(await jobs()), board: boardUrl(cfg.project, ownerType?.current(cfg.project?.owner)),
        recent: recentRuns(readTail(join(cfg.dataDir, "metrics.jsonl"), METRICS_TAIL_BYTES), Date.now()),
        prCards: prs.cards(),
        // DEV-Links (SF-7, #30): bei jedem Aufruf neu gelesen, Änderungen gelten ohne Neustart. Fehlt die Datei oder
        // ist sie kaputt, gibt es nur keine Buttons.
        devLinks: readDevLinks(() => readFileSync(DEV_LINKS_FILE, "utf8")),
      }, { lang, orga, build }),
    });
  }
  CONTAINER_UID = Number((await docker(["run", "--rm", "--entrypoint", "id", cfg.image, "-u"])).trim());
  FACTORY_LOGIN = (await gh(["api", "user", "--jq", ".login"])).trim();
  await initBoard(cfg);
  log("runner:started", {
    login: FACTORY_LOGIN, allowedUsers: cfg.allowedUsers ?? [],
    preview: cfg.preview ? previewLink(cfg, 1).replace(/:4001$/, ":4001…") : "aus",
    containerUid: CONTAINER_UID, repos: cfg.repos, maxParallel: cfg.maxParallel, model: cfg.model, workflow: cfg.workflow,
  });
  // Tailscale-Sidecar für die Statusseite (nur mit TS_AUTHKEY). Fehler hier halten die Factory nicht auf.
  const sidecar = once ? null : createSidecar({ docker: (args) => docker(args), writeFile: writeFileSync, log, serveFile: STATUS_SERVE_FILE });
  while (true) {
    try {
      cfg = loadConfig();
      void ownerType?.resolve(cfg.project?.owner);
      await sidecar?.ensure(cfg);
      await tick(cfg);
    } catch (e) {
      log("tick:error", { error: String(e) });
    }
    if (once) break;
    await Bun.sleep(cfg.pollSeconds * 1000);
  }
}

export { finish, tick }; // für Tests

if ((import.meta as any).main) main();
