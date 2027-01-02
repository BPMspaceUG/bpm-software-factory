// Tests für factory-implement-spec: den Umsetzungsschritt mit Behandlung eines gestoppten Ticket-Sub-Agents (#84), einmaliger Neuversuch bei roten Checks (#85).
// Gefälschtes `claude` und `gh`, Wegwerf-Git-Repo mit einem nackten "origin".
// Ausführen: node --test image/factory-implement-spec.test.ts   (braucht kein GitHub, kein Docker, keine Tokens)

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Läuft dieser Test selbst unter factory-verify, hält der äußere Lauf den Verify-Slot des Hosts.
// Geerbt würden die inneren Läufe auf genau diesen Slot warten (Deadlock bei einem Slot).
delete process.env.FACTORY_VERIFY_SLOTS_DIR;

const BIN = join(import.meta.dirname, "bin");
const STOP = 'Background tasks still running 10m after the last turn (subagent "Implement ticket #93"); stopping them.';
const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null" };

/**
 * Baut /work nach: repo/ (Integrations-Branch factory/79 ausgecheckt, gepusht nach origin.git) mit .factory/setup.json.
 * `calls` = Bash-Skripte für den 1., 2., … Aufruf des gefälschten claude (cwd = repo, $WT = Ticket-Worktree falls angelegt).
 */
function setup(opts: { check: string; calls: string[]; worktree?: boolean }) {
  const work = mkdtempSync(join(tmpdir(), "sf-spec-"));
  const bin = join(work, "bin");
  mkdirSync(bin);
  const git = (args: string[], cwd = join(work, "repo")) => execFileSync("git", args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: "utf8" }).trim();
  git(["init", "-q", "--bare", "-b", "main", join(work, "origin.git")], work);
  mkdirSync(join(work, "repo", ".factory"), { recursive: true });
  git(["init", "-q", "-b", "main"]); git(["remote", "add", "origin", join(work, "origin.git")]);
  writeFileSync(join(work, "repo", ".factory", "setup.json"), JSON.stringify({ install: "true", checks: { test: opts.check } }));
  writeFileSync(join(work, "repo", "a.txt"), "a\n");
  git(["add", "-A"]); git(["commit", "-q", "-m", "init"]); git(["push", "-q", "origin", "HEAD:main"]);
  git(["checkout", "-q", "-b", "factory/79"]); git(["push", "-q", "-u", "origin", "factory/79"]);
  const wt = join(work, "repo", ".claude", "worktrees", "agent-1");
  if (opts.worktree) git(["worktree", "add", "-q", "-b", "ticket/93", wt, "factory/79"]);

  // Gefälschtes claude: zählt die Aufrufe, hält den Prompt fest und führt das Skript für diesen Aufruf aus
  writeFileSync(join(bin, "claude"), `#!/usr/bin/env bash
n=$(( $(cat "${work}/calls" 2>/dev/null || echo 0) + 1 )); echo $n > "${work}/calls"
printf '%s' "$2" > "${work}/prompt.$n"
export WT="${wt}"
case $n in
${opts.calls.map((s, i) => `${i + 1}) ${s} ;;`).join("\n")}
esac
exit 0
`);
  // Gefälschtes gh: hält Argumente und Kommentartext fest
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash\necho "$*" >> "${work}/gh.log"\n[ "$1 $2" = "issue comment" ] && cat >> "${work}/gh.comments"\nexit 0\n`);
  chmodSync(join(bin, "claude"), 0o755); chmodSync(join(bin, "gh"), 0o755);
  writeFileSync(join(work, "playbook.md"), "Regeln");

  const run = () => {
    const r = spawnSync("bash", [join(BIN, "factory-implement-spec"), "/implement-spec https://x/79"], {
      cwd: join(work, "repo"), encoding: "utf8", timeout: 60_000,
      env: { ...process.env, ...GIT_ENV, PATH: `${bin}:${BIN}:${process.env.PATH}`, FACTORY_WORK: work, FACTORY_PLAYBOOK: join(work, "playbook.md"),
        MODEL: "opus", REPO: "o/r", ISSUE: "79", BRANCH: "factory/79", FACTORY_STEP: "implement-spec",
        FACTORY_BG_STOP_GRACE_SECONDS: "1", FACTORY_BG_STOP_POLL_SECONDS: "0.2" },
    });
    const read = (f: string) => (existsSync(join(work, f)) ? readFileSync(join(work, f), "utf8") : "");
    return { code: r.status, out: r.stdout + r.stderr, read, calls: Number(read("calls").trim() || 0),
      origin: (ref = "factory/79") => git(["--git-dir", join(work, "origin.git"), "log", "--format=%H %s", ref], work) };
  };
  return { work, wt, git, run };
}

// Erster Aufruf: Sub-Agent hinterlässt fertige, uncommittete Arbeit, Stopp-Meldung, Aufruf hängt
const STOPPED_IN_WT = `echo fertig > "$WT/feature.txt"; echo '${STOP}' >&2; sleep 60`;

test("Stopp + grüne Checks im Ticket-Worktree: ein Commit für das Ticket auf factory/79, gepusht, Info-Kommentar, frischer Aufruf", () => {
  const s = setup({ check: "test -f feature.txt", worktree: true, calls: [STOPPED_IN_WT, "true"] });
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls, 2);
  const log = r.origin().split("\n");
  assert.equal(log.length, 2, log.join("\n")); // init + Ticket-Commit
  assert.match(log[0], /#93/);
  assert.equal(s.git(["show", "origin/factory/79:feature.txt"]), "fertig");
  const sha = log[0].slice(0, 7);
  assert.match(r.read("gh.log"), /issue comment 79 -R o\/r/);
  assert.match(r.read("gh.comments"), /Implement ticket #93/);
  assert.ok(r.read("gh.comments").includes(sha), r.read("gh.comments"));
  assert.match(r.read("prompt.2"), /^\/implement-spec https:\/\/x\/79/);
  assert.match(r.read("prompt.2"), /#93/);
  // Stopp ist erledigt: kein offener Stopp mehr für den Runner, aber im Verlauf festgehalten
  assert.equal(r.read("subagent-stop.json"), "");
  assert.match(r.read("subagent-stops.jsonl"), /"ticket":93/);
  // Zwischenprüfung überschreibt nicht das Ergebnis von factory-verify für die Abnahme
  assert.equal(r.read("verify.json"), "");
});

// Wie ico-edums-testing#83: Stopp-Meldung, danach beendet sich Claude Code selbst (kein Hänger)
for (const exit of [0, 1]) {
  test(`Stopp + grüne Checks, Claude Code beendet sich danach selbst mit Exit ${exit}: Commit für das Ticket, gepusht, frischer Aufruf`, () => {
    const s = setup({ check: "test -f feature.txt", worktree: true, calls: [`echo fertig > "$WT/feature.txt"; echo '${STOP}' >&2; exit ${exit}`, "true"] });
    const r = s.run();
    assert.equal(r.code, 0, r.out);
    assert.equal(r.calls, 2);
    const log = r.origin().split("\n");
    assert.equal(log.length, 2, log.join("\n"));
    assert.match(log[0], /#93/);
    assert.match(r.read("gh.comments"), /Implement ticket #93/);
    assert.match(r.read("prompt.2"), /Ticket #93 gilt damit als umgesetzt/);
    assert.equal(r.read("subagent-stop.json"), "");
  });
}

test("Stopp + rote Checks, Claude Code beendet sich jedes Mal selbst mit 0: genau ein Neuversuch, dann Exit 75 mit neu versuchter Akte", () => {
  const selfEnd = `echo '${STOP}' >&2; exit 0`;
  const s = setup({ check: "test -f gibt-es-nicht", worktree: true, calls: [`echo x > "$WT/feature.txt"; ${selfEnd}`, selfEnd, "true"] });
  const r = s.run();
  assert.equal(r.code, 75, r.out);
  assert.equal(r.calls, 2);
  assert.match(r.read("prompt.2"), /einzige Neuversuch/);
  assert.equal(r.origin().split("\n").length, 1);
  const stop = JSON.parse(r.read("subagent-stop.json"));
  assert.equal(stop.ticket, 93);
  assert.equal(stop.killed, false);
  assert.equal(stop.salvage.result, "red");
  assert.equal(stop.retried, true);
  assert.equal(stop.retried_ticket, 93);
});

test("Stopp eines Sub-Agents ohne Ticketnummer, Claude Code beendet sich danach selbst mit 0: Schritt erfolgreich, kein weiterer Aufruf", () => {
  const other = STOP.replace("Implement ticket #93", "Aufräumen");
  const s = setup({ check: "true", calls: [`echo '${other}' >&2; exit 0`, "true"] });
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls, 1);
  assert.equal(r.read("subagent-stop.json"), "");
  assert.match(r.read("subagent-stops.jsonl"), /Aufräumen/);
});

test("Stopp-Akte aus einem früheren Schritt (z. B. /to-tickets) gilt nicht als Stopp dieses Aufrufs", () => {
  const s = setup({ check: "true", calls: ["true", "true"] });
  writeFileSync(join(s.work, "subagent-stop.json"), JSON.stringify({ subagent: "Implement ticket #93", ticket: 93, message: "x", killed: false, step: "to-tickets" }));
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls, 1);
  assert.equal(r.origin().split("\n").length, 1);
});

test("Stopp + grüne Checks direkt im Integrations-Checkout: Commit für das Ticket auf factory/79, gepusht", () => {
  const s = setup({ check: "test -f feature.txt", calls: [`echo fertig > feature.txt; echo '${STOP}' >&2; sleep 60`, "true"] });
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls, 2);
  const log = r.origin().split("\n");
  assert.equal(log.length, 2);
  assert.match(log[0], /^\w+ feat\(#93\)/);
  assert.equal(s.git(["status", "--porcelain"]), "");
});

test("Stopp + nichts zu committen: kein leerer Commit, frischer Aufruf, Stopp erledigt", () => {
  const s = setup({ check: "false", worktree: true, calls: [`echo '${STOP}' >&2; sleep 60`, "true"] });
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls, 2);
  assert.equal(r.origin().split("\n").length, 1);
  assert.equal(r.read("subagent-stop.json"), "");
  assert.match(r.read("subagent-stops.jsonl"), /"result":"nothing"/);
  assert.match(r.read("prompt.2"), /#93/);
});

test("Stopp + rote Checks → genau ein frischer Aufruf für dasselbe Ticket mit Hinweis auf die roten Checks; Erfolg → Lauf geht normal weiter (#85)", () => {
  const s = setup({ check: "test -f gibt-es-nicht", worktree: true, calls: [STOPPED_IN_WT, "true"] });
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls, 2);
  // Nichts committet oder gepusht, Stand des Tickets unverändert für den Neuversuch
  assert.equal(r.origin().split("\n").length, 1);
  assert.equal(s.git(["log", "--oneline", "factory/79"]).split("\n").length, 1);
  assert.equal(s.git(["status", "--porcelain"], s.wt), "?? feature.txt");
  const hint = r.read("prompt.2");
  assert.match(hint, /^\/implement-spec https:\/\/x\/79/);
  assert.match(hint, /Ticket #93/);
  assert.match(hint, /`test`/);
  assert.match(hint, /Woran der Sub-Agent „Implement ticket #93“ hing/);
  // Der rote Stopp ist erledigt (Neuversuch erfolgreich): kein offener Stopp mehr für den Runner, aber im Verlauf
  assert.equal(r.read("subagent-stop.json"), "");
  const done = JSON.parse(r.read("subagent-stops.jsonl").trim());
  assert.equal(done.ticket, 93);
  assert.equal(done.salvage.result, "red");
  assert.deepEqual(done.salvage.failed, ["test"]);
  assert.equal(r.read("gh.comments"), "");
});

test("Stopp + rote Checks, Neuversuch wird wieder gestoppt und bleibt rot → Exit 75, kein dritter Aufruf, Stopp-Akte als neu versucht markiert (#85)", () => {
  const s = setup({ check: "test -f gibt-es-nicht", worktree: true, calls: [STOPPED_IN_WT, `echo '${STOP}' >&2; sleep 60`, "true"] });
  const r = s.run();
  assert.equal(r.code, 75, r.out);
  assert.equal(r.calls, 2);
  assert.equal(r.origin().split("\n").length, 1);
  const stop = JSON.parse(r.read("subagent-stop.json"));
  assert.equal(stop.ticket, 93);
  assert.equal(stop.killed, true);
  assert.equal(stop.salvage.result, "red");
  assert.deepEqual(stop.salvage.failed, ["test"]);
  assert.equal(stop.retried, true);
});

test("Stopp + rote Checks, Neuversuch scheitert ohne Stopp → dessen Exit-Code, Stopp-Akte wieder da und als neu versucht markiert (#85)", () => {
  const s = setup({ check: "test -f gibt-es-nicht", worktree: true, calls: [STOPPED_IN_WT, "exit 3", "true"] });
  const r = s.run();
  assert.equal(r.code, 3, r.out);
  assert.equal(r.calls, 2);
  const stop = JSON.parse(r.read("subagent-stop.json"));
  assert.equal(stop.ticket, 93);
  assert.equal(stop.killed, true);
  assert.equal(stop.salvage.result, "red");
  assert.equal(stop.retried, true);
  assert.equal(stop.retried_ticket, 93);
  assert.equal(stop.retry_exit, 3);
});

test("Stopp + rote Checks, im Neuversuch wird ein Sub-Agent ohne Ticketnummer gestoppt → Exit 75, Akte nennt das neu versuchte Ticket (#85)", () => {
  const other = STOP.replace("Implement ticket #93", "Aufräumen");
  const s = setup({ check: "test -f gibt-es-nicht", worktree: true, calls: [STOPPED_IN_WT, `echo '${other}' >&2; sleep 60`, "true"] });
  const r = s.run();
  assert.equal(r.code, 75, r.out);
  assert.equal(r.calls, 2);
  const stop = JSON.parse(r.read("subagent-stop.json"));
  assert.equal(stop.subagent, "Aufräumen");
  assert.equal(stop.ticket, null);
  assert.equal(stop.retried, true);
  assert.equal(stop.retried_ticket, 93);
});

test("Roter Stopp eines anderen Tickets während des Neuversuchs bekommt seinen eigenen Neuversuch (#85)", () => {
  const stop94 = STOP.replace("#93", "#94");
  const s = setup({ check: "test -f gibt-es-nicht", worktree: true, calls: [STOPPED_IN_WT, `echo '${stop94}' >&2; sleep 60`, "true"] });
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls, 3);
  assert.match(r.read("prompt.2"), /Ticket #93/);
  assert.match(r.read("prompt.3"), /Ticket #94/);
  assert.equal(r.read("subagent-stop.json"), "");
});

test("Info-Kommentar zu einem übernommenen Stopp nennt, woran der Sub-Agent hing (#86)", () => {
  const fixture = join(import.meta.dirname, "fixtures", "subagent-stuck.jsonl");
  const s = setup({ check: "true", worktree: true, calls: [`cat '${fixture}'; ${STOPPED_IN_WT}`, "true"] });
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.read("gh.comments"), /hing zuletzt an: `npx vitest --watch/);
  assert.ok(!r.read("gh.comments").includes("ghp_"));
});

test("Zweiter Stopp eines anderen Tickets im frischen Aufruf wird ebenso übernommen", () => {
  const stop94 = STOP.replace("#93", "#94");
  const s = setup({ check: "true", worktree: true, calls: [STOPPED_IN_WT, `echo zwei > zwei.txt; echo '${stop94}' >&2; sleep 60`, "true"] });
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls, 3);
  const subjects = r.origin().split("\n").map((l) => l.slice(41));
  assert.equal(subjects.length, 3);
  assert.match(subjects[0], /#94/);
  assert.match(subjects[1], /#93/);
  assert.equal(r.read("subagent-stops.jsonl").trim().split("\n").length, 2);
});

test("Info-Kommentar schwärzt GH_TOKEN=ghp_… im Namen des Sub-Agents sauber (gleiche Reihenfolge wie redact im Runner)", () => {
  const stop = STOP.replace("#93", "#93 GH_TOKEN=ghp_0123456789abcdefghijABCDEF mit Token");
  const s = setup({ check: "true", worktree: true, calls: [`echo fertig > "$WT/feature.txt"; echo '${stop}' >&2; sleep 60`, "true"] });
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.ok(r.read("gh.comments").includes("„Implement ticket #93 GH_TOKEN=[entfernt] mit Token“"), r.read("gh.comments"));
});

test("Lokale Claude-Code-Dateien (.claude/settings.local.json) blockieren die Übernahme nicht und werden nicht committet", () => {
  const local = `mkdir -p .claude "$WT/.claude"; echo '{}' > .claude/settings.local.json; echo '{}' > "$WT/.claude/settings.local.json"`;
  const s = setup({ check: "test -f feature.txt", worktree: true, calls: [`${local}; ${STOPPED_IN_WT}`, "true"] });
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.equal(r.origin().split("\n").length, 2, r.out);
  assert.equal(s.git(["show", "--name-only", "--format=", "origin/factory/79"]), "feature.txt");
});

test("Direkt im Integrations-Checkout: neue Quelldateien werden committet, .claude/settings.local.json und .claude/worktrees/ nicht", () => {
  const work = `mkdir -p src .claude/worktrees/x; echo fertig > feature.txt; echo neu > src/neu.txt; echo '{}' > .claude/settings.local.json; echo y > .claude/worktrees/x/y.txt`;
  const s = setup({ check: "test -f feature.txt", calls: [`${work}; echo '${STOP}' >&2; sleep 60`, "true"] });
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  const files = s.git(["show", "--name-only", "--format=", "origin/factory/79"]).split("\n").sort();
  assert.deepEqual(files, ["feature.txt", "src/neu.txt"]);
});

test("Push fehlgeschlagen: Commit und Merge werden zurückgenommen wie bei roten Checks, Stopp bleibt für den Runner", () => {
  const s = setup({ check: "test -f feature.txt", worktree: true, calls: [`git remote set-url origin /gibt/es/nicht; ${STOPPED_IN_WT}`, "true"] });
  const r = s.run();
  assert.equal(r.code, 75, r.out);
  assert.equal(r.calls, 1);
  assert.equal(s.git(["log", "--oneline", "factory/79"]).split("\n").length, 1);
  assert.equal(s.git(["log", "--oneline", "ticket/93"]).split("\n").length, 1);
  assert.equal(s.git(["status", "--porcelain"], s.wt), "?? feature.txt");
  const stop = JSON.parse(r.read("subagent-stop.json"));
  assert.equal(stop.salvage.result, "unhandled");
  assert.match(stop.salvage.reason, /Push/);
  assert.equal(stop.salvage.sha, null);
});
