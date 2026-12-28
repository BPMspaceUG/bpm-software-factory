// check-orphaned-specs (SF-16): meldet offene Specs aus features/INDEX.md, für die es kein
// `factory`-Issue gibt und die älter als der Schwellwert sind. Läuft auf Abruf, braucht `gh` mit Login.
//
//   node scripts/check-orphaned-specs.ts                       Standard: features/ dieses Repos, 48 h
//   node scripts/check-orphaned-specs.ts --threshold-hours 24  anderer Schwellwert
//   --features-dir <pfad>   anderer features-Ordner (INDEX.md darin)
//   --repo <owner/name>     Repo für `gh -R`; Standard: origin-Remote des Git-Repos um den features-Ordner
//                           (nicht gh's eigene Wahl, die bei einem zusätzlichen `upstream`-Remote den Fork-Ursprung nimmt).
//                           Ohne GitHub-origin und ohne --repo: Exit 2.
//   SF_CHECK_NOW=<ISO-Zeit> "jetzt" fest vorgeben (für Tests)
//
// Exit-Code: 0 = nichts gefunden, 1 = mindestens ein Fund, 2 = Fehler (gh, Aufruf, INDEX.md).

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

type Entry = { id: string; title: string; status: string; folder: string };
type Issue = { title: string; body: string };

function fail(msg: string): never {
  console.error(`Fehler: ${msg}`);
  process.exit(2);
}

function parseArgs(argv: string[]) {
  const opts = { featuresDir: join(import.meta.dirname, "..", "features"), thresholdHours: 48, repo: undefined as string | undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === "--features-dir" && v) { opts.featuresDir = v; i++; }
    else if (a === "--repo" && v) { opts.repo = v; i++; }
    else if (a === "--threshold-hours" && v !== undefined) {
      const n = Number(v);
      if (v.trim() === "" || !Number.isFinite(n) || n < 0) fail(`--threshold-hours braucht eine Zahl >= 0, nicht "${v}"`);
      opts.thresholdHours = n; i++;
    } else fail(`unbekanntes oder unvollständiges Argument "${a}" (erlaubt: --threshold-hours <n>, --features-dir <pfad>, --repo <owner/name>)`);
  }
  return opts;
}

function readIndex(featuresDir: string): Entry[] {
  const file = join(featuresDir, "INDEX.md");
  if (!existsSync(file)) fail(`${file} nicht gefunden`);
  const entries: Entry[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < 4 || !/^SF-\d+$/.test(cells[0])) continue;
    entries.push({ id: cells[0], title: cells[1].replace(/~~/g, ""), status: cells[2], folder: basename(cells[3].replace(/\/+$/, "")) });
  }
  return entries;
}

const isOpen = (status: string) => !(status === "Done" || status.startsWith("Closed") || status.startsWith("Merged into"));

// Ganze ID: SF-1 darf nicht auf SF-14 oder SF-10 passen (und nicht auf XSF-1).
const mentions = (text: string, id: string) => new RegExp(`(?<![A-Za-z0-9-])${id}(?![0-9])`).test(text ?? "");

// Die Vorauswahl ist breit (SF-1 trifft auch SF-10 … SF-19); bei vollem Limit lieber abbrechen als falsch melden.
const SEARCH_LIMIT = 1000;

function findIssues(id: string, repo: string): Issue[] {
  const args = ["issue", "list", "--label", "factory", "--search", `${id} in:title,body`, "--state", "all",
    "--json", "title,body", "--limit", String(SEARCH_LIMIT), "-R", repo];
  let out: string;
  try {
    out = execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e: any) {
    const detail = (e.stderr?.toString() || e.message || "").trim();
    fail(`gh issue list für ${id} fehlgeschlagen (gh eingeloggt? Netzwerk?): ${detail}`);
  }
  try {
    const list = JSON.parse(out);
    if (!Array.isArray(list)) throw new Error("keine Liste");
    if (list.length >= SEARCH_LIMIT) {
      fail(`gh-Suche für ${id} lieferte ${list.length} Treffer = Limit ${SEARCH_LIMIT}; Ergebnis evtl. abgeschnitten, ` +
        `"verwaist" wäre nicht verlässlich — SEARCH_LIMIT in scripts/check-orphaned-specs.ts erhöhen`);
    }
    return list;
  } catch {
    fail(`gh lieferte für ${id} keine gültige JSON-Liste: ${out.slice(0, 200)}`);
  }
}

// Erstes YYYY-MM-DD auf der **Erstellt:**-Zeile; Zusätze wie "(überarbeitet …)" werden ignoriert.
function createdAt(specFile: string): number | null {
  const line = readFileSync(specFile, "utf8").split("\n").find((l) => l.includes("**Erstellt:**"));
  const m = line?.match(/\d{4}-\d{2}-\d{2}/);
  if (!m) return null;
  const t = Date.parse(`${m[0]}T00:00:00Z`);
  return Number.isNaN(t) ? null : t;
}

function formatAge(hours: number) {
  const h = Math.floor(hours);
  return h >= 48 ? `${Math.floor(h / 24)} Tage (${h} h)` : `${h} h`;
}

// owner/name aus der origin-URL (https://github.com/o/n(.git) oder git@github.com:o/n(.git)); null, wenn nicht ermittelbar.
function originRepo(dir: string): string | null {
  try {
    const url = execFileSync("git", ["-C", dir, "remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return url.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/)?.[1] ?? null;
  } catch {
    return null;
  }
}

const opts = parseArgs(process.argv.slice(2));
const repo = opts.repo ?? originRepo(opts.featuresDir)
  ?? fail(`kein GitHub-origin-Remote für ${opts.featuresDir} ermittelbar — bitte --repo <owner/name> angeben`);
const now = process.env.SF_CHECK_NOW ? Date.parse(process.env.SF_CHECK_NOW) : Date.now();
if (Number.isNaN(now)) fail(`SF_CHECK_NOW ist keine gültige Zeit: "${process.env.SF_CHECK_NOW}"`);

const findings: string[] = [];
const notices: string[] = [];
for (const e of readIndex(opts.featuresDir).filter((x) => isOpen(x.status))) {
  const dir = join(opts.featuresDir, e.folder);
  if (!existsSync(dir)) {
    notices.push(`Hinweis: ${e.id} (${e.title}): Ordner ${dir} fehlt — Eintrag in INDEX.md prüfen.`);
    continue;
  }
  if (findIssues(e.id, repo).some((i) => mentions(i.title, e.id) || mentions(i.body, e.id))) continue;
  const specFile = join(dir, "spec.md");
  if (!existsSync(specFile)) { findings.push(`${e.id}  ${e.title}  — Alter unbekannt (keine spec.md)`); continue; }
  const created = createdAt(specFile);
  if (created === null) { findings.push(`${e.id}  ${e.title}  — Alter unbekannt (keine **Erstellt:**-Zeile)`); continue; }
  const hours = (now - created) / 3600000;
  if (hours > opts.thresholdHours) findings.push(`${e.id}  ${e.title}  — ${formatAge(hours)} alt`);
}

for (const n of notices) console.log(n);
if (findings.length === 0) {
  console.log(`OK: keine verwaisten Specs (offen, ohne factory-Issue, älter als ${opts.thresholdHours} h).`);
  process.exit(0);
}
console.log(`${findings.length} verwaiste Spec(s) ohne factory-Issue (älter als ${opts.thresholdHours} h):`);
for (const f of findings) console.log(`  ${f}`);
process.exit(1);
