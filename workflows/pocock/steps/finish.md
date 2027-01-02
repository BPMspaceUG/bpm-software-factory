## Abschluss des Bau-Laufs (Factory)

Die Umsetzung ist fertig. Jetzt die Belege, dann die Meldung.

1. `factory-report verifying "Pflicht-Checks und Pull Request"`
2. Stelle sicher, dass alles committet ist. Setze den Versionsmarker mit `factory-version-marker <major|minor|patch>` (Regel 9 im Playbook; pusht `factory/$ISSUE` auch), dann `factory-verify` im Repo-Ordner.
   - Meldet `factory-version-marker` einen Fehler, behebe ihn und rufe es erneut auf (z. B. anderer Marker im PR-Titel: dort in Backticks setzen). Warnt es vor einem höheren Marker in den Commits, nenne das im PR-Text unter „Merge Danger“.
   - Rot: Fehler beheben, committen, pushen, erneut `factory-verify` (höchstens drei Runden). `factory-version-marker` brauchst du dabei nur erneut, wenn der Fix die Art der Änderung erhöht. Bleibt es rot: `factory-report failed "<was nicht grün wird und warum>"` und beenden.
   - Exit 3 (**Last-Timeout**, `"loadTimeout": true` in `verify.json`: rot nur durch Test-Timeouts bei überlastetem Host): keine Fix-Runde. Code nicht ändern, `factory-verify` erneut ausführen (es wartet selbst, bis die Last sinkt). Nach drei Last-Timeouts in Folge: `factory-report failed "Checks rot nur durch Timeouts unter hoher Host-Last (Load … auf … Kernen)"` mit Load und Kernzahl aus `/work/verify.md`.
   - Exit 75 („Zeitlimit beim Warten auf einen Verify-Slot“): Es wurde nichts geprüft, keine rote Runde. `factory-verify` einfach erneut starten.
3. Bei sichtbaren Änderungen: App starten (`.factory/setup.json` → `dev`, freier Port, PID merken, danach stoppen) und Screenshots mit `factory-screenshot`.
4. PR-Text aktualisieren (Skill `pr`: Summary, Evidence, Merge Danger). Ergänze die Checks aus `/work/verify.md`, die Screenshots und eine Zeile „Spec: #$ISSUE“. Behalte `Closes #…` für Spec und Tickets.
5. PR als bereit markieren: `gh pr ready <url>`.
6. `factory-report built "<1–2 Sätze, was umgesetzt wurde>" --pr <url>` und beenden.

Der Runner übernimmt `built` nur, wenn `factory-verify` auf genau dem gepushten Commit grün war. Nach jedem weiteren Commit also erneut `factory-verify`.
