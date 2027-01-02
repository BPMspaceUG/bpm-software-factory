// Tests für factory-version-marker: Versionsmarker als Commit auf dem Factory-Branch (#102).
// Gefälschtes `gh`, Wegwerf-Git-Repo mit einem nackten "origin".
// Ausführen: node --test image/version-marker.test.ts   (braucht kein GitHub, kein Docker, keine Tokens)

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOOL = join(import.meta.dirname, "bin", "factory-version-marker");
const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null" };
type Comment = { login: string; body: string };
type Gh = { body?: string; comments?: Comment[]; prTitle?: string; fail?: "issue" | "api" | "pr" };

/** Baut /work nach: repo/ auf factory/7 mit je einem Commit pro Nachricht in `commits` (gepusht), dazu origin.git. */
function setup(commits: string[] = ["feat(#7): Umsetzung"], gh: Gh = {}) {
  const work = mkdtempSync(join(tmpdir(), "sf-marker-"));
  const repo = join(work, "repo"), origin = join(work, "origin.git"), bin = join(work, "bin");
  mkdirSync(bin); mkdirSync(repo);
  const git = (args: string[], cwd = repo) => execFileSync("git", args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: "utf8" }).trim();
  const commit = (message: string) => git(["commit", "-q", "--allow-empty", "-m", message]);
  git(["init", "-q", "--bare", "-b", "main", origin], work);
  git(["init", "-q", "-b", "main"]); git(["remote", "add", "origin", origin]);
  // Marker auf main gehören zu einer früheren Version und zählen nie
  commit("früher #major"); git(["push", "-q", "origin", "main"]);
  git(["checkout", "-q", "-b", "factory/7"]);
  commits.forEach(commit);
  git(["push", "-q", "-u", "origin", "factory/7"]);

  const answer = (g: Gh) => {
    writeFileSync(join(work, "issue.json"), JSON.stringify({ body: g.body ?? "Ein neues Feature.", comments: (g.comments ?? []).map((c) => ({ author: { login: c.login }, body: c.body })) }));
    writeFileSync(join(work, "pr.json"), JSON.stringify(g.prTitle === undefined ? [] : [{ title: g.prTitle, url: "https://x/pr/8", isCrossRepository: false }]));
    writeFileSync(join(work, "fail"), g.fail ?? "");
  };
  answer(gh);
  // Gefälschtes gh: ohne -R o/r schlagen issue und pr fehl (sonst träfe gh das Upstream-Repo)
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash
[ "$1" = "$(cat "${work}/fail")" ] && { echo "HTTP 502" >&2; exit 1; }
case "$*" in
  "api user --jq .login") echo factory-bot ;;
  "issue view 7 -R o/r "*) cat "${work}/issue.json" ;;
  "pr list -R o/r --head factory/7 --state open "*) cat "${work}/pr.json" ;;
  *) echo "unerwartet: gh $*" >&2; exit 1 ;;
esac
`);
  chmodSync(join(bin, "gh"), 0o755);

  const run = (kind: string | null, env: Record<string, string> = {}) => {
    const r = spawnSync("bash", [TOOL, ...(kind === null ? [] : [kind])], { cwd: work, encoding: "utf8", timeout: 60_000,
      env: { ...process.env, ...GIT_ENV, PATH: `${bin}:${process.env.PATH}`, FACTORY_WORK: work, REPO: "o/r", ISSUE: "7", BRANCH: "factory/7",
        FACTORY_DEFAULT_BRANCH: "main", FACTORY_ALLOWED_USERS: "Robert,anna", ...env } });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  return { work, repo, git, commit, answer, run,
    /** Commits des Branches laut origin, neuester zuerst */
    pushed: () => git(["--git-dir", origin, "log", "--format=%s", "main..factory/7"], work).split("\n").filter(Boolean),
    lastMessage: () => git(["--git-dir", origin, "log", "-1", "--format=%B", "factory/7"], work) };
}

// ---------- Die Art der Änderung entscheidet ----------

for (const [what, kind] of [["Feature", "minor"], ["Fix", "patch"], ["Inkompatible Änderung", "major"]]) {
  test(`${what}: ein gepushter leerer Commit endet mit #${kind}, keine Zeile danach, kein Tag`, () => {
    const s = setup();
    const r = s.run(kind);
    assert.equal(r.code, 0, r.out);
    assert.equal(s.pushed().length, 2);
    assert.match(s.lastMessage(), new RegExp(`^[^\\n]* #${kind}$`));
    assert.equal(s.git(["diff", "HEAD~1", "HEAD"]), "");
    assert.equal(s.git(["ls-remote", "--tags", "origin"]), "");
    assert.equal(s.git(["tag"]), "");
  });
}

test("Hooks des Ziel-Repos hängen nichts an den Marker an", () => {
  const s = setup();
  const hook = join(s.repo, ".git", "hooks", "prepare-commit-msg");
  mkdirSync(join(s.repo, ".git", "hooks"), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\nprintf '\\nCo-Authored-By: x <x@x>\\n' >> "$1"\n`); chmodSync(hook, 0o755);
  assert.equal(s.run("minor").code, 0);
  assert.match(s.lastMessage(), / #minor$/);
});

// ---------- Wiederholung und Nacharbeit ----------

test("Zweiter Aufruf: kein zweiter Marker-Commit", () => {
  const s = setup();
  s.run("minor");
  const r = s.run("minor");
  assert.equal(r.code, 0, r.out);
  assert.equal(s.pushed().length, 2);
});

test("Nacharbeit macht aus dem Fix ein neues Verhalten: #patch wird um #minor ergänzt, ohne die Historie umzuschreiben", () => {
  const s = setup();
  s.run("patch");
  const before = s.git(["rev-parse", "HEAD"]);
  s.commit("feat(#7): Änderungswunsch");
  const r = s.run("minor");
  assert.equal(r.code, 0, r.out);
  assert.equal(s.pushed().length, 4);
  assert.match(s.lastMessage(), / #minor$/);
  s.git(["merge-base", "--is-ancestor", before, "HEAD"]);
});

test("Nacharbeit mit kleinerer Art: höherer Marker bleibt, kein neuer Commit, klare Warnung", () => {
  const s = setup();
  s.run("minor");
  const r = s.run("patch");
  assert.equal(r.code, 0, r.out);
  assert.equal(s.pushed().length, 2);
  assert.match(r.out, /WARNUNG.*#minor[\s\S]*Merge Danger/);
});

test("Kein neuer Commit nötig, aber ungepushte Commits: werden gepusht", () => {
  const s = setup(["feat(#7): fertig #minor"]);
  s.commit("fix(#7): noch lokal");
  const r = s.run("minor");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(s.pushed(), ["fix(#7): noch lokal", "feat(#7): fertig #minor"]);
});

// ---------- Marker lesen wie der Release-Workflow ----------

for (const message of ["feat: `#minor`", "feat: #minority", "feat: docs/#minor", "feat (#102)", "feat: #minor zuerst", "feat: x #minor\n\nCo-Authored-By: a <a@a>"]) {
  test(`Kein Marker am Ende (${JSON.stringify(message)}): Marker-Commit kommt dazu, keine Warnung`, () => {
    const s = setup([message]);
    const r = s.run("minor");
    assert.equal(r.code, 0, r.out);
    assert.equal(s.pushed().length, 2);
    assert.doesNotMatch(r.out, /WARNUNG/);
  });
}

test("Marker am Ende eines früheren Commits zählt, auch groß geschrieben und im Nachrichtentext", () => {
  const s = setup(["feat: x\n\nText\n\n#MINOR", "fix: y"]);
  assert.equal(s.run("minor").code, 0);
  assert.equal(s.pushed().length, 2);
});

test("Höherer Marker mitten in einer Nachricht: gewollter Marker kommt dazu, Warnung nennt den Commit", () => {
  const s = setup(["feat: erklärt (#Major) im Betreff"]);
  const sha = s.git(["rev-parse", "--short", "HEAD"]);
  const r = s.run("minor");
  assert.equal(r.code, 0, r.out);
  assert.match(s.lastMessage(), / #minor$/);
  assert.match(r.out, /WARNUNG.*#major/);
  assert.ok(r.out.includes(sha), r.out);
});

// ---------- Im Issue gewählter Marker ----------

/** Welcher Marker kommt heraus, wenn der Agent `kind` übergibt? */
function chosen(gh: Gh, kind = "patch", env: Record<string, string> = {}) {
  const s = setup(undefined, gh);
  const r = s.run(kind, env);
  assert.equal(r.code, 0, r.out);
  return s.lastMessage().match(/#(\w+)$/)?.[1];
}

for (const line of ["Marker: `#minor`", "Marker: #minor", "- Marker: #minor", "* **Marker:** `#Minor`", "**Version marker: #minor**", "Versionsmarker: `#MINOR`.", "1. __Marker__: #minor", "marker: **`#minor`**\r"]) {
  test(`Issue wählt den Marker (${JSON.stringify(line)}): gewinnt über die Art der Änderung`, () => {
    assert.equal(chosen({ body: `Ein Fix.\n\n${line}\n\nMehr Text.` }, "patch"), "minor");
    assert.equal(chosen({ body: `Text\n${line}` }, "major"), "minor");
  });
}

for (const [why, body] of [
  ["zählt mehrere auf", "Marker: `#major`, `#minor` oder `#patch`"],
  ["erklärt sie wie #101", "The Factory ends the message with the marker that fits: `#major` for an incompatible change, `#minor` for new behaviour, `#patch` for a fix."],
  ["nennt das Beispiel im Satz wie #102", "- A marker clearly chosen in the issue wins (example: \"Marker: `#minor`\", with or without backticks)."],
  ["zwei widersprüchliche Zeilen", "Marker: #major\n\nMarker: #minor"],
  ["Codeblock", "So geht es:\n```\nMarker: #major\n```\n"],
  ["Codeblock mit innerem Zaun", "````md\n```\nMarker: #major\n```\nMarker: #major\n````"],
  ["Tilden-Codeblock", "~~~text\nMarker: #major\n~~~"],
  ["eingerückter Code", "Beispiel:\n\n    Marker: #major"],
  ["Beispiel in Backticks", "`Marker: #major`"],
  ["Zitat", "> Marker: #major"],
  ["HTML-Kommentar", "<!-- Vorlage\nMarker: #major\n-->"],
  ["kein ganzes Wort", "Marker: #majority"],
]) {
  test(`Issue hat nichts gewählt (${why}): die Art der Änderung entscheidet`, () => {
    assert.equal(chosen({ body }, "patch"), "patch");
  });
}

test("Issue ohne Text: die Art der Änderung entscheidet", () => assert.equal(chosen({ body: "" }, "minor"), "minor"));

test("Nach einem Codeblock zählt die Zeile wieder", () => {
  assert.equal(chosen({ body: "```\nMarker: #major\n```\nMarker: #minor" }), "minor");
});

test("Kommentar eines berechtigten Menschen schlägt den Issue-Text, der letzte gewinnt", () => {
  const comments = [{ login: "robert", body: "Marker: #major" }, { login: "anna", body: "Lieber so:\nMarker: `#minor`" }, { login: "robert", body: "Danke!" }];
  assert.equal(chosen({ body: "Marker: #patch", comments }), "minor");
});

test("Kommentar unter dem Login der Factory ohne Factory-Marker gilt als Mensch (wie im Runner)", () => {
  assert.equal(chosen({ comments: [{ login: "factory-bot", body: "Marker: #minor" }] }), "minor");
});

test("Kommentare der Factory und nicht berechtigter Personen zählen nicht", () => {
  const comments = [
    { login: "factory-bot", body: "<!-- software-factory:approved:check -->\nMarker: #major" },
    { login: "factory-bot", body: "### 🧩 Zerlegung in Tickets\nMarker: #major" },
    { login: "fremd", body: "Marker: #major" },
  ];
  assert.equal(chosen({ comments }), "patch");
  assert.equal(chosen({ comments: [{ login: "robert", body: "Marker: #major" }] }, "patch", { FACTORY_ALLOWED_USERS: "" }), "patch");
});

// ---------- PR-Titel, Fehler und Vorbedingungen ----------

test("Anderer Marker ohne Backticks im PR-Titel: Abbruch vor dem Commit mit Hinweis auf Backticks", () => {
  const s = setup(undefined, { prTitle: "Factory pull requests carry a version marker (#major, #minor or #patch)" });
  const r = s.run("minor");
  assert.notEqual(r.code, 0);
  assert.match(r.out, /Backticks/);
  assert.equal(s.pushed().length, 1);
  s.answer({ prTitle: "Version marker (`#major`, `#minor` or `#patch`) #minor" });
  assert.equal(s.run("minor").code, 0);
  assert.equal(s.pushed().length, 2);
});

for (const fail of ["issue", "api", "pr"] as const) {
  test(`gh ${fail} schlägt fehl: Abbruch mit Meldung, kein Commit`, () => {
    const s = setup(undefined, { fail });
    const r = s.run("minor");
    assert.notEqual(r.code, 0);
    assert.match(r.out, /HTTP 502[\s\S]*\[factory\]/);
    assert.equal(s.git(["rev-list", "--count", "main..HEAD"]), "1");
  });
}

test("Uncommittete Änderungen: Abbruch, nichts committet", () => {
  const s = setup();
  writeFileSync(join(s.repo, "neu.txt"), "x");
  const r = s.run("minor");
  assert.equal(r.code, 2);
  assert.match(r.out, /uncommittete/);
  assert.equal(s.pushed().length, 1);
});

test("Falscher Branch oder falsches Argument: Abbruch", () => {
  const s = setup();
  for (const kind of [null, "#minor", "gross"]) assert.equal(s.run(kind).code, 2);
  s.git(["checkout", "-q", "-b", "ticket/8"]);
  assert.equal(s.run("minor").code, 2);
  assert.equal(s.pushed().length, 1);
});

test("Push abgelehnt (origin ist weiter): Fehler statt Force-Push; nach dem Merge holt der nächste Aufruf ihn nach", () => {
  const s = setup();
  s.commit("fremder Stand"); s.git(["push", "-q", "origin", "factory/7"]); s.git(["reset", "-q", "--hard", "HEAD~1"]);
  const r = s.run("minor");
  assert.equal(r.code, 1);
  assert.match(r.out, /Push/);
  assert.equal(s.pushed()[0], "fremder Stand");
  s.git(["pull", "-q", "--no-rebase", "--no-edit", "origin", "factory/7"]);
  assert.equal(s.run("minor").code, 0);
  assert.equal(s.pushed().filter((m) => m.endsWith("#minor")).length, 1);
});

// ---------- Einbindung in die Workflows ----------

const ROOT = join(import.meta.dirname, "..");
const text = (f: string) => readFileSync(join(ROOT, f), "utf8");

for (const f of ["workflows/pocock/steps/finish.md", "playbooks/factory.md"]) {
  test(`${f}: im Bau steht der Marker-Aufruf vor factory-verify`, () => {
    const build = f.startsWith("playbooks") ? text(f).split("## Phase „Bau\"")[1].split("3. **Tests:**")[1] : text(f);
    const marker = build.indexOf("factory-version-marker <major|minor|patch>");
    assert.ok(marker >= 0 && marker < build.indexOf("dann `factory-verify`"), build.slice(0, 800));
  });
}

test(".factory/setup.json prüft Test und Skript, die Kopie in CLAUDE.md stimmt überein", () => {
  const { checks } = JSON.parse(text(".factory/setup.json"));
  assert.ok(checks.test.includes("image/version-marker.test.ts"));
  assert.ok(checks["bash-syntax"].includes("image/bin/factory-version-marker"));
  for (const c of Object.values(checks) as string[]) assert.ok(text("CLAUDE.md").split("\n").includes(c), c);
  assert.ok(existsSync(TOOL));
});
