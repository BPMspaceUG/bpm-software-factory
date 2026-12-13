# SF-9: Offene-PRs-Kacheln zuoberst auf der Statusseite

**Status:** Planned
**Erstellt:** 2026-12-13

## Abhängigkeiten
- SF-7 (liefert die Sektion "Offene Pull Requests", hier nur deren Position)

## User Stories
- Als Betreiber möchte ich die Kacheln mit offenen PRs als Erstes sehen, ohne an zwei Job-Tabellen vorbeischauen zu müssen, damit ich sofort erkenne, ob ich etwas mergen muss.

## Außerhalb des Umfangs
- Inhalt oder Design der Kacheln selbst (siehe SF-8) — nur die Reihenfolge der Sektionen.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen die Statusseite wird gerendert, dann erscheint die Sektion "Offene Pull Requests" vor den Sektionen "Laufende Jobs" und "Kürzlich beendet", nicht danach.

## Edge Cases
- Keine über die bestehenden aus SF-7 hinaus.

## Technische Anforderungen (optional)
- Reine Reihenfolge-Änderung in `renderStatusPage` (`runner/status.ts`) — kein neues Markup, keine neue Logik.

## Offene Fragen
- Keine

## Product Decisions
- Separates, minimales Ticket statt Vermischung mit SF-8 (visuelles Design läuft dort bereits, factory:working) (2026-12-13).
