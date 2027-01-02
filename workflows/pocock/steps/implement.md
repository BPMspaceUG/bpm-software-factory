## Factory-Modus für /implement (gilt zusätzlich zum Skill)

Du läufst unbeaufsichtigt in der Software Factory, auf dem Branch `factory/$ISSUE` mit offenem PR. Was zu tun ist, steht oben im Auftrag (Modus) und in den letzten Kommentaren: Befunde aus der Abnahme, ein Änderungswunsch des Menschen oder ein Hinweis nach einem Fehler.

- Setze genau das um, auf demselben Branch, mit `/tdd` wo sinnvoll und `/code-review` zum Schluss.
- Commit und `git push`. Keinen neuen PR öffnen, nie in den Standard-Branch mergen.
- Versionsmarker in Commit-Nachrichten nur in Backticks (Regel 9 im Playbook, auch für Sub-Agents, die committen). Den passenden setzt der Abschluss-Schritt.
- Den Text des Spec-Issues nie ändern.
- Nie im Chat fragen. Bei echter Unklarheit `factory-report question "…" --question "…"` und beenden.
