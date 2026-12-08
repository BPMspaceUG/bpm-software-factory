# SF-1: Sidecar-Statusseite

**Status:** Planned
**Erstellt:** 2026-12-08

## Abhängigkeiten
- Keine

## User Stories
- Als Betreiber möchte ich auf einen Blick sehen, welche Factory-Jobs gerade laufen, ohne mich einzuloggen oder mir Lenovo-Hostname und Port merken zu müssen, damit ich den Fortschritt der Factory jederzeit prüfen kann.

## Außerhalb des Umfangs
- Historische Auswertungen über Zeit (das macht bereits `scripts/factory-stats.ts`)
- Zugriffskontrolle über die reine Tailnet-Zugehörigkeit hinaus (kein Basic Auth, kein zusätzliches Login)

## Akzeptanzkriterien
- [ ] AK-1: Angenommen ein Gerät im Tailnet BPM, wenn es `http://software-factory.tailfb5176.ts.net/` aufruft, dann sieht es ohne Login eine Liste aller laufenden und kürzlich beendeten `sf-*`-Jobcontainer mit Name, Image, Status und Laufzeit.
- [ ] AK-2: Angenommen die Seite ist offen, wenn sich der Zustand eines Jobcontainers ändert, dann zeigt die Seite das spätestens nach 15 Sekunden durch automatischen Refresh.
- [ ] AK-3: Angenommen ich bin auf der Statusseite, wenn ich auf den Board-Link klicke, dann lande ich auf dem GitHub-Projects-Board der Factory.
- [ ] AK-4: Angenommen ich rufe die Seite von außerhalb des Tailnets auf, dann ist sie gar nicht erreichbar (kein Funnel, keine öffentliche Exposition).

## Edge Cases
- EC-1: Keine Jobcontainer laufen gerade → Tabelle ist leer, Seite lädt trotzdem fehlerfrei.
- EC-2: Docker-Daemon kurz nicht erreichbar → Seite zeigt den zuletzt erfolgreich gerenderten Stand statt eines Fehlers.

## Technische Anforderungen (optional)
- Eigener Tailscale-Sidecar mit Hostname `software-factory` — ohne `-dev`/`-test`-Suffix, weil zentral und nur einmal vorhanden (gleiche Konvention wie TailDash selbst).
- Kein Basic Auth; Schutz ist ausschließlich die Tailnet-Mitgliedschaft.

## Offene Fragen
- Keine

## Product Decisions
- Namenskonvention ohne Umgebungs-Suffix, weil die Factory wie TailDash ein zentrales Tool ist, das nur einmal existiert (2026-12-08).
- Direkt vom Nutzer gestoppt: eine Erstversion wurde freihändig (ohne Git) auf dem Server gebaut und lief bereits unter dieser Adresse; diese Spec beschreibt denselben Funktionsumfang, damit die Factory ihn geregelt (mit PR-Review) nachbaut, statt dass Handarbeit außerhalb von Git bestehen bleibt (2026-12-08).
