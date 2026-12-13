# SF-10: Externe Links auf der Statusseite öffnen in neuem Tab

**Status:** Planned
**Erstellt:** 2026-12-13

## Abhängigkeiten
- SF-7 (liefert die Links auf GitHub-PRs/-Issues und das Board)

## User Stories
- Als Betreiber möchte ich, dass jeder Link zu GitHub (PR, Issue, Board, DEV-Link) in einem neuen Tab aufgeht, damit die Statusseite selbst offen bleibt, während ich auf GitHub mergen gehe, und ich den GitHub-Tab danach einfach schließen kann, statt zurückzunavigieren.

## Außerhalb des Umfangs
- Der interne EN/DE-Sprachumschalter (`?lang=`) bleibt im selben Tab — das ist keine externe Navigation, sondern dieselbe Seite.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen ein Link zeigt auf `github.com` (PR, Issue, Projects-Board) oder einen DEV-Link, dann hat er `target="_blank" rel="noopener noreferrer"`.
- [ ] AK-2: Angenommen ein Link ist der EN/DE-Umschalter (`?lang=en`/`?lang=de`), dann bleibt er ohne `target="_blank"` — öffnet in demselben Tab.

## Edge Cases
- Keine über die bestehenden hinaus.

## Technische Anforderungen (optional)
- Betrifft die Link-Erzeugung in `runner/status.ts` (`renderStatusPage` und PR-Karten-Rendering) — kein neues Markup außer dem `target`/`rel`-Attribut, keine neue Logik.

## Offene Fragen
- Keine

## Product Decisions
- Alles außer dem Sprachumschalter zählt als "extern" und bekommt `target="_blank"` — der Nutzer will die Statusseite nie durch einen Klick verlieren (2026-12-13).
