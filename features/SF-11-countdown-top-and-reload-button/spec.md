# SF-11: Countdown nach oben, 30 Sekunden, Button "Jetzt neu laden"

**Status:** Planned
**Erstellt:** 2026-12-13

## Abhängigkeiten
- SF-9 (bringt die Reihenfolge der Sektionen bereits nach oben)

## User Stories
- Als Betreiber möchte ich den Countdown bis zur nächsten Aktualisierung oben auf der Seite sehen, nicht unten, damit er überhaupt etwas bringt — unten sieht man ihn ohne Scrollen gar nicht.
- Als Betreiber möchte ich daneben einen Button "Jetzt neu laden", damit ich nicht bis zu 30 Sekunden warten muss, wenn ich sofort den neuesten Stand sehen will.

## Außerhalb des Umfangs
- Die Logik dahinter (dass nach Ablauf automatisch neu geladen wird) bleibt wie in SF-7 — nur Position, Intervall und der zusätzliche Button ändern sich.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen die Seite wird gerendert, dann steht der Countdown-Text direkt unter dem Header, oberhalb von "Offene Pull Requests" — nicht mehr am Seitenende.
- [ ] AK-2: Angenommen die Seite lädt, dann zählt der Countdown von 30 (nicht mehr 10) Sekunden herunter, danach automatischer Reload wie bisher.
- [ ] AK-3: Angenommen die Seite wird gerendert, dann steht neben dem Countdown ein Button "Jetzt neu laden", der beim Klick sofort neu lädt (gleicher Reload-Mechanismus wie der automatische).

## Edge Cases
- EC-1: JavaScript deaktiviert → bestehendes `<noscript>`-Verhalten (Meta-Refresh) bleibt, jetzt auf 30 Sekunden; Button ist ohne JS wirkungslos, aber kein Fehler.

## Technische Anforderungen (optional)
- Betrifft `runner/status.ts`: Platzierung des bestehenden Countdown-Elements/Scripts (SF-7/AK-7) und die Konstante für die Sekunden (aktuell 10). Button ist ein einfacher `<button onclick="location.reload()">` bzw. Aufruf derselben Reload-Funktion, die der Countdown nutzt.

## Offene Fragen
- Keine

## Product Decisions
- 30 statt 10 Sekunden und manueller Button, weil der Nutzer nicht passiv warten, sondern selbst entscheiden will, wann neu geladen wird (2026-12-13).
