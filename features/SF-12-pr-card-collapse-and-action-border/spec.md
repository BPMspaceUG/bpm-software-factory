# SF-12: Kacheln einklappen und Rahmenfarbe für viele Repos

**Status:** Planned
**Erstellt:** 2026-12-13

## Abhängigkeiten
- SF-7 (Pro-Repo-PR-Dashboard) — liefert die Karten, Merge-Status (`ready`/`conflict`/`draft`/`checking`) und Chips, auf denen diese Spec aufbaut.
- SF-9 (Kacheln zuoberst) — betrifft nur die Reihenfolge der Sektionen, keine Überschneidung.
- SF-8 (visuelles Design) — liefert die Semantikfarben (`--good`, `--warn` usw.), die diese Spec für den Kartenrahmen wiederverwendet statt eigene Farben einzuführen. Keine gegenseitige Blockade: SF-8 stylt Chips/Typografie, SF-12 ergänzt nur Einklapp-Verhalten und Rahmenfarbe der Karte selbst.

## User Stories
- Als Betreiber mit bis zu ~20 überwachten Repos möchte ich pro Karte zuerst nur eine kurze Zusammenfassung sehen (z. B. "6 Entwurf, 2 bereit zu mergen") statt der vollen PR-Liste, damit die Seite bei vielen Repos nicht unübersichtlich lang wird.
- Als Betreiber möchte ich am Kartenrahmen auf einen Blick erkennen, in welchem Repo etwas zu mergen ist, ohne jede Karte einzeln aufklappen zu müssen.
- Als Betreiber möchte ich eine Karte aufklappen können, um wie bisher die volle PR-Liste mit Details zu sehen.

## Außerhalb des Umfangs
- Die Sektionen "Laufende Jobs" und "Kürzlich beendet" — bleiben unverändert, nur die PR-Karten aus SF-7 sind betroffen.
- Eigene Merge-Aktion von der Seite aus (unverändert aus SF-7: reiner Überblick).
- Neue Chip-Farben oder Typografie (das ist SF-8) — diese Spec übernimmt dessen Tokens nur für den neuen Kartenrahmen.
- Persistenz des Auf-/Zugeklappt-Zustands über einen Seitenaufruf hinaus (z. B. in localStorage) — jede Karte startet beim Laden zugeklappt, das reicht für diese Spec.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen eine Repo-Karte wird gerendert, dann ist sie standardmäßig eingeklappt und ihr Kopfbereich zeigt eine Zusammenfassung nach Merge-Status (z. B. "6 Entwurf, 2 bereit zu mergen") statt nur der bisherigen Gesamtzahl "N offen" aus SF-7 — Stände mit 0 zählen in der Zusammenfassung nicht mit (kein "0 Konflikt").
- [ ] AK-2: Angenommen eine Karte wird aufgeklappt (Klick auf den Kartenkopf), dann zeigt sie die vollständige PR-Liste genau wie bisher aus SF-7 (Nummer, Titel, Chip, Checks) — keine Information geht gegenüber dem eingeklappten Zustand verloren.
- [ ] AK-3: Angenommen eine Karte enthält mindestens einen PR im Zustand "ready" (bereit zu mergen), dann hat die Karte unabhängig vom Auf-/Zugeklappt-Zustand einen Rahmen in der Signalfarbe `--good` aus SF-8.
- [ ] AK-4: Angenommen eine Karte enthält keinen PR im Zustand "ready", aber mindestens einen im Zustand "conflict" oder "checking", dann hat sie einen Rahmen in `--warn`.
- [ ] AK-5: Angenommen eine Karte enthält nur PRs im Zustand "draft" oder gar keine offenen PRs, dann hat sie den neutralen Standardrahmen (`--line`, wie bisher aus SF-7/SF-8) — kein zusätzlicher Hinweis, da nichts zu tun ist.
- [ ] AK-6: Angenommen eine Karte ist im Fehlerzustand aus SF-7 AK-5 (GitHub nicht erreichbar), dann bleibt ihr bestehender Fehlerrahmen (`.pr-card.error`, `--warn`) unverändert bestehen und wird von AK-3–AK-5 nicht überschrieben.
- [ ] AK-7: Angenommen die Seite zeigt 20 Karten, dann bleibt jede einzeln unabhängig auf-/zuklappbar (kein Akkordeon, das andere Karten schließt) und das bestehende Grid-Layout aus SF-1/SF-3 (`repeat(auto-fill, minmax(...))`) bleibt unverändert.
- [ ] AK-8: Angenommen JavaScript ist im Browser deaktiviert, dann lässt sich jede Karte trotzdem auf-/zuklappen (native Lösung ohne Skript-Abhängigkeit, siehe Technische Anforderungen).

## Edge Cases
- EC-1: Ein Repo hat PRs in mehreren Zuständen gleichzeitig (z. B. 1 ready, 3 draft) → Zusammenfassung zeigt beide ungleich null ("1 bereit zu mergen, 3 Entwurf"), Rahmenfarbe folgt der Priorität ready > conflict/checking > draft aus AK-3–AK-5.
- EC-2: Ein Repo hat 0 offene PRs (Ruhezustand aus SF-7 AK-4) → Karte zeigt weiterhin "Kein Rückstand", bleibt kollabierbar ohne sichtbaren Unterschied zum Aufgeklappt-Zustand (nichts zu verstecken), neutraler Rahmen.
- EC-3: Sehr viele PRs in einer Karte (>20) → nur relevant für den aufgeklappten Zustand, unverändert aus SF-7, keine zusätzliche Kürzung durch diese Spec.

## Technische Anforderungen (optional)
- Nur `runner/status.ts` (`renderStatusPage`, Kartenmarkup aus SF-7) betroffen — keine neue Datenquelle, die Merge-Stände (`ready`/`conflict`/`draft`/`checking`) liegen aus SF-7 bereits pro PR vor und werden hier nur pro Karte aggregiert.
- Auf-/Zuklappen über natives `<details>`/`<summary>` statt eigenem JavaScript — erfüllt AK-8 ohne zusätzliche Logik und passt zum bestehenden Progressive-Enhancement-Ansatz der Seite (vgl. `<noscript>`-Fallback beim Countdown aus SF-7).
- Rahmenfarbe als zusätzliche CSS-Klasse auf `.pr-card` (z. B. `.pr-card.action-ready`, `.pr-card.action-wait`), serverseitig aus den bereits vorhandenen Pro-PR-Zuständen berechnet — keine neue CSS-Variable, nur `border-color` auf `--good`/`--warn` aus SF-8.

## Offene Fragen
- Keine

## Product Decisions
- Ausgangspunkt: Nutzerwunsch vom 2026-12-13, mit bis zu ~20 Repos zu skalieren — Karten sollen kollabiert eine kompakte Zusammenfassung zeigen statt immer die volle Liste, zusätzlich ein grüner Rahmen als Blickfang für "hier ist etwas zu mergen" (verbatim: "6 Entwurf, 2 Merch... Du kannst auch zum Beispiel mit Rahmen arbeiten: Wo was zu mergen ist, gibt es einen grünen Rahmen").
- Separates Ticket statt Erweiterung von SF-7/SF-9 — reines Verhalten/Darstellung auf Basis bereits vorhandener Daten, kein neuer Scope für die ursprünglichen Dashboard-Specs.
