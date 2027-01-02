# Workflow: Matt Pocock

Baut auf den Skills aus [mattpocock/skills](https://github.com/mattpocock/skills) von Matt Pocock auf (MIT-Lizenz). Die Skills sind im Job-Image installiert (fester Commit, siehe `image/Dockerfile`).

## Aufgabenteilung

- **Du (lokal mit Claude Code):** einmal pro Repo `/setup-matt-pocock-skills` (GitHub als Tracker, das Label für `ready-for-agent` heißt `factory`). Pro Feature: `/grill-with-docs` → `/to-spec`. Die Spec landet als GitHub Issue und bekommt automatisch das Label `factory`. Damit übernimmt die Factory.
- **Factory (auf dem Server, ohne dich):** Prüfung der Spec, `/to-tickets` (Tickets als Sub-Issues), `/implement-spec` (inkl. `/code-review`), Pull Request, unabhängige Abnahme.
- **Du:** Pull Request prüfen, mergen, danach `/retro` bzw. der Verbesserungs-Lauf der Factory.

## Ablage

- **Spec:** das GitHub Issue selbst (Vorlage aus `/to-spec`: Problem Statement, Solution, User Stories, Implementation Decisions, Testing Decisions, Out of Scope). Die Factory ändert den Issue-Text nie.
  Dazu gehört im Issue-Text eine Zeile `Robert sees: …` pro Seite mit sichtbarer Änderung, ohne sichtbare Änderung `Robert sees: nothing` (Form: `SEE-CHECK.md` im Skill `c-bpm-sk-next-step`). `/to-spec` fragt nicht danach, der Autor ergänzt sie lokal. Ihr Fehlen ist für die Prüfung kein Ablehnungsgrund.
- **Tickets:** Sub-Issues des Spec-Issues mit nativen Abhängigkeiten („blocked by“). Kein Label `factory` an Tickets.
- **Domänen-Doku:** `GLOSSARY.md` und `docs/adr/` im Repo (entstehen beim Grillen).
- **Konfiguration für die Skills:** `docs/agents/*.md` im Repo (von `/setup-matt-pocock-skills`).
- **Stack und Prüfbefehle:** weiterhin `docs/stack.md` und `.factory/setup.json`.

## Zuordnung zu den Factory-Phasen

- **Prüfung** (eigener Lauf, entwickelt nichts): Ist das Issue eine vollständige Spec bzw. ein klarer Bug? Testbar, widerspruchsfrei, im Stack? Bei Freigabe Testszenarien nach `/scenarios/scenarios.md` (außerhalb des Repos).
- **Bau** (die Factory ruft die Skills nacheinander auf, jeder Schritt mit frischem Kontext):
  1. Schritt **Architektur** → `/to-tickets` (ohne Rückfrage an den Menschen; Zerlegung als Info-Kommentar ins Spec-Issue)
  2. Schritt **Umsetzung** → `/implement-spec` auf dem Branch `factory/<nummer>` (Sub-Agents, `/tdd`, `/code-review`), Entwurfs-PR
  3. Schritt **Tests** → Abschluss: `factory-verify` auf dem gepushten Stand, PR-Text nach `/pr`, Meldung `built`. Rot heißt: zurück zu `/implement`, höchstens drei Fix-Runden, dann `failed`. Eine Runde mit **Last-Timeout** (Exit 3, `"loadTimeout": true`: nur Test-Timeouts bei überlastetem Host) zählt nicht dazu: Code nicht ändern, `factory-verify` erneut ausführen; erst nach drei Last-Timeouts in Folge `failed` mit der Last als Ursache.
- **Abnahme** (eigener Lauf, neuer Agent): Spec-Issue, Akzeptanzkriterien der Tickets und Testszenarien im Browser prüfen. Bestanden → **Review**, sonst zurück in den Bau (max. 2 Runden, danach Review mit „Abnahme nicht bestanden“).
- **Hängender Aufruf nach Sub-Agent-Stopp:** Läuft ein Sub-Agent nach dem letzten Turn im Hintergrund weiter, stoppt Claude Code ihn nach 10 Minuten („Background tasks still running 10m after the last turn (subagent "…"); stopping them“). Beendet sich der Aufruf danach nicht innerhalb von 2 Minuten (`FACTORY_BG_STOP_GRACE_SECONDS`, Standard 120), beendet der Job ihn selbst (`factory-claude`), statt bis zum Job-Zeitlimit zu warten. Der gestoppte Sub-Agent (Name und, falls im Namen enthalten, die Ticketnummer) steht in `/work/subagent-stop.json`. Im Umsetzungsschritt (`/implement-spec`, `factory-implement-spec`) sucht der Job dann den Stand des gestoppten Tickets (Worktree auf `ticket/<n>`, sonst der einzige weitere Worktree mit Änderungen, sonst ein lokaler Branch `ticket/<n>`, sonst der Integrations-Checkout), integriert ihn in `factory/<nummer>` und prüft ihn mit den Checks aus `.factory/setup.json` (`factory-subagent-stop`, Ergebnis nicht in `verify.json`). Lokale Dateien von Claude Code (`.claude/worktrees/`, `.claude/settings.local.json`) zählen dabei nicht als Änderung und werden nie committet. Grün: ein Commit für das Ticket auf `factory/<nummer>`, gepusht, Info-Kommentar im Spec-Issue (nennt auch, woran der Sub-Agent hing), danach ein frischer `/implement-spec`-Aufruf für die übrigen offenen Tickets. Nichts zu committen: direkt der frische Aufruf. Rot: nichts wird committet, und das Ticket bekommt genau einen Neuversuch, einen frischen `/implement-spec`-Aufruf mit dem Hinweis, dass Ticket #N gestoppt wurde, welche Checks rot waren und woran der Sub-Agent hing; er stellt das Ticket zuerst fertig und macht dann mit den übrigen weiter. Scheitert der Neuversuch (dasselbe Ticket wieder gestoppt und rot, ein nicht zuzuordnender Stopp oder ein anderer Fehler), endet der Lauf mit `factory:failed` (kein dritter Versuch, der Fehlerkommentar sagt, dass Ticket #N einmal neu versucht wurde, und nennt den gestoppten Sub-Agent); ein roter Stopp eines anderen Tickets während des Neuversuchs zählt als dessen erster Stopp. Nicht eindeutig oder in einem anderen Schritt: der Lauf endet sofort mit `factory:failed`, der Fehlerkommentar nennt den Sub-Agent und, soweit aus der stream-json-Ausgabe erkennbar, den Befehl, an dem er hing (offene Tool-Aufrufe, weiterlaufende Hintergrund-Shells; `cause` in `/work/subagent-stop.json`, ermittelt mit `factory-stuck-call.mjs`). Beendet sich der Aufruf nach der Meldung selbst, läuft alles wie bisher weiter (der Stopp ist nur festgehalten). Das Limit bleibt an: `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` wird nicht auf 0 gesetzt.
- **Rückgabe, Änderungswunsch, erneuter Versuch:** `/implement` mit den Befunden auf demselben Branch, dann wieder Abschluss.

Stack-Regeln: `/factory/workflows/starter-kit/stacks/<name>.md` (laut `docs/stack.md`).
