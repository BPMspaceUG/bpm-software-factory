#!/usr/bin/env node
// Woran hing ein gestoppter Hintergrund-Sub-Agent? Wertet die stream-json-Ausgabe von Claude Code aus
// (claude -p --output-format stream-json --verbose).
//
//   factory-stuck-call.mjs <stream.jsonl | -> "<Name des Sub-Agents>"
//   → {"calls":[{"tool","command","background"}…],"text":"…"} auf stdout
//
// Genutzt von factory-claude (hält das Ergebnis als "cause" in subagent-stop.json fest, z. B. für einen
// Info-Kommentar im Job) und vom Runner (importiert stuckCalls/stuckCauseText für den Fehlerkommentar).
// Reines JavaScript ohne Abhängigkeiten, damit es im Job-Image (node) und im Runner (bun/node) läuft.
//
// Aufbau von stream-json, auf den sich das stützt:
// - Der Hauptagent startet einen Sub-Agent mit einem tool_use "Task" (neuer: "Agent"); dessen input.description
//   ist der Name, den Claude Code in der Stopp-Meldung nennt (subagent "Implement ticket #93").
// - Nachrichten des Sub-Agents tragen parent_tool_use_id = id dieses tool_use.
// - tool_use-Blöcke haben eine id, tool_result-Blöcke verweisen mit tool_use_id darauf.
// Offen = tool_use des Sub-Agents ohne tool_result (z. B. ein Testlauf im Watch-Modus, ein Dev-Server im Vordergrund).
// Zusätzlich: Bash mit run_in_background, deren Shell (ID aus dem Ergebnis) nie per KillShell beendet wurde
// und laut BashOutput nicht fertig ist.

import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SUBAGENT_TOOLS = new Set(["Task", "Agent"]);
const KILL_TOOLS = new Set(["KillShell", "KillBash"]);
const OUTPUT_TOOLS = new Set(["BashOutput", "TaskOutput"]);
const MAX_COMMAND = 120;

/** Schwärzt Zugangsdaten. Einzige Fassung in JavaScript: der Runner nutzt sie als redact() für alles, was öffentlich
 *  in GitHub landet; die sed-Fassung in factory-subagent-stop hält dieselben Muster in derselben Reihenfolge ein. */
export function redact(text) {
  // Variablen zuerst, damit von "GH_TOKEN=ghp_…" kein Rest des Platzhalters stehen bleibt
  return text
    .replace(/(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|GH_TOKEN|GITHUB_TOKEN)=\S+/g, "$1=[entfernt]")
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, "[Zugangsdaten entfernt]")
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[Zugangsdaten entfernt]");
}

/** Befehl lesbar machen: Zeilenfortsetzungen und Leerraum zusammenfassen, schwärzen, auf MAX_COMMAND Zeichen kürzen. */
function shorten(text) {
  const flat = redact(String(text).replace(/\\\n/g, " ").replace(/\s+/g, " ").trim());
  return flat.length <= MAX_COMMAND ? flat : flat.slice(0, MAX_COMMAND - 1).trimEnd() + "…";
}

/** Was ein Aufruf tat: bei Bash der Befehl, sonst das erste aussagekräftige Feld der Eingabe. */
function describe(name, input = {}) {
  if (typeof input.command === "string") return shorten(input.command);
  for (const k of ["file_path", "path", "pattern", "url", "query", "description", "prompt"]) {
    if (typeof input[k] === "string" && input[k]) return shorten(input[k]);
  }
  return name;
}

const resultText = (content) =>
  typeof content === "string" ? content
    : Array.isArray(content) ? content.map((c) => (typeof c === "string" ? c : c?.text ?? "")).join("\n") : "";

/**
 * Offene Aufrufe des Sub-Agents `subagent` in der stream-json-Ausgabe `stream`: zuerst die ohne Ergebnis,
 * dann weiterlaufende Hintergrund-Shells. Leer, wenn sich nichts feststellen lässt.
 * @param {string} stream
 * @param {string | null | undefined} subagent
 * @returns {{ tool: string, command: string, background: boolean }[]}
 */
export function stuckCalls(stream, subagent) {
  const events = [];
  for (const line of String(stream ?? "").split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    try { events.push(JSON.parse(line)); } catch {}
  }
  const blocks = (e) => (Array.isArray(e?.message?.content) ? e.message.content.filter((b) => b && typeof b === "object") : []);

  // Letzter Start eines Sub-Agents mit diesem Namen (derselbe Name kann in einem Lauf mehrfach vorkommen)
  let parent = null;
  for (const e of events) {
    if (e.type !== "assistant") continue;
    for (const b of blocks(e)) {
      if (b.type === "tool_use" && SUBAGENT_TOOLS.has(b.name) && subagent && b.input?.description === subagent) parent = b.id;
    }
  }
  if (!parent) return [];

  const uses = []; // Aufrufe des Sub-Agents in Reihenfolge
  const results = new Map(); // tool_use_id → Ergebnistext (aus allen Ereignissen)
  for (const e of events) {
    for (const b of blocks(e)) {
      if (e.type === "assistant" && e.parent_tool_use_id === parent && b.type === "tool_use") uses.push(b);
      if (e.type === "user" && b.type === "tool_result") results.set(b.tool_use_id, resultText(b.content));
    }
  }

  // Beendete Hintergrund-Shells: per KillShell beendet oder laut BashOutput fertig
  const done = new Set();
  for (const u of uses) {
    const id = u.input?.shell_id ?? u.input?.bash_id ?? u.input?.task_id;
    if (!id) continue;
    if (KILL_TOOLS.has(u.name)) done.add(id);
    if (OUTPUT_TOOLS.has(u.name) && /<status>\s*(completed|killed|failed)\s*<\/status>/.test(results.get(u.id) ?? "")) done.add(id);
  }

  const open = [];
  const background = [];
  for (const u of uses) {
    if (!results.has(u.id)) open.push({ tool: u.name, command: describe(u.name, u.input), background: false });
    else if (u.name === "Bash" && u.input?.run_in_background) {
      const id = /ID:\s*([\w-]+)/.exec(results.get(u.id))?.[1];
      if (!id || !done.has(id)) background.push({ tool: u.name, command: describe(u.name, u.input), background: true });
    }
  }
  return [...open, ...background];
}

/**
 * Satz für einen Kommentar (Fehlerkommentar des Runners, Info-Kommentar im Job). Nennt höchstens drei Aufrufe.
 * @param {string | null | undefined} subagent
 * @param {{ tool: string, command: string, background: boolean }[]} calls
 */
export function stuckCauseText(subagent, calls) {
  const who = subagent ? `der Sub-Agent „${subagent}“` : "der Sub-Agent";
  if (!calls?.length) return `Woran ${who} hing, ließ sich aus der Ausgabe nicht feststellen.`;
  const list = calls.slice(0, 3).map((c) =>
    "`" + shorten(c.command).replace(/`/g, "'") + "` (" + c.tool + (c.background ? ", im Hintergrund gestartet" : ", ohne Ergebnis") + ")");
  const more = calls.length > 3 ? ` und ${calls.length - 3} weitere` : "";
  return `${who[0].toUpperCase()}${who.slice(1)} hing zuletzt an: ${list.join("; ")}${more}.`;
}

// CLI: nur wenn direkt aufgerufen, nicht beim Import
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [file, subagent] = process.argv.slice(2);
  let stream = "";
  try { stream = readFileSync(!file || file === "-" ? 0 : file, "utf8"); } catch {}
  const calls = stuckCalls(stream, subagent || null);
  process.stdout.write(JSON.stringify({ calls, text: stuckCauseText(subagent || null, calls) }) + "\n");
}
