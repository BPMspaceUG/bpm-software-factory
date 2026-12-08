# SF-2: Health-Vertrag 2.0 für Factory-Produkte

**Status:** Planned
**Erstellt:** 2026-12-08

## Abhängigkeiten
- SF-1 (die Sidecar-Statusseite ist das erste Produkt, das den Vertrag erfüllen soll)

## User Stories
- Als TailDash möchte ich bei jedem von der Factory gebauten/betriebenen Produkt per `GET /ping` und `GET /health` den Health-Vertrag 2.0 abfragen können, damit ich seinen Zustand korrekt in der Monitoring-Seite zeige statt als `no-contract`.

## Außerhalb des Umfangs
- Rückwirkendes Nachrüsten bereits laufender Fremd-Repos (`bpm-factory-test`, `bpm-slider-manager`, `ico-exam-feedback`) — das sind eigene Folge-Issues pro Repo, nicht Teil dieser Spec.
- Der Vertrag selbst wird hier nicht neu definiert, nur übernommen: siehe International-Certification-Org/ico-platform#181 und BPMspaceUG/bpm-taildash#15, Referenzimplementierung in `bpm-taildash` `src/Health.php`.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen ein neues Projekt wird über `scripts/new-project.sh` bzw. das Factory-Template angelegt, wenn es gebaut ist, dann antwortet `GET /ping` mit HTTP 200 und mindestens den Pflichtfeldern `status`, `healthy`, `APP_NAME`, `APP_ENV`, `IMAGE_VERSION`, `IMAGE_DATE`, `PUSH_SHA`, `time`, `missing_variables`, `degraded`.
- [ ] AK-2: Angenommen dasselbe Projekt, wenn eine Pflichtprüfung fehlschlägt, dann antwortet `GET /health` mit HTTP 503 und listet den fehlgeschlagenen Check unter `checks`, ohne echte Werte, Gerätenamen oder Tailnet-Label im Body preiszugeben — nur Variablennamen, Zustände und Zählungen.
- [ ] AK-3: Angenommen die Factory-Statusseite aus SF-1, wenn TailDash sie abfragt, dann erfüllt auch sie denselben Vertrag mit eigenem `/ping` und `/health`.
- [ ] AK-4: Angenommen ein beliebiges künftiges Factory-Produkt, wenn `/ping` keinen ausgehenden Aufruf macht (nur das zwischengespeicherte Ergebnis des letzten `/health`-Laufs verwendet), dann bleibt `/ping` auch bei vielen Aufrufen leichtgewichtig.

## Edge Cases
- EC-1: Projekt hat keine externen Abhängigkeiten (z. B. keine DB) → `checks` ist leer oder enthält nur optionale (nicht `required`) Einträge, `/health` bleibt trotzdem 200.
- EC-2: `/ping` wird aufgerufen, bevor `/health` je gelaufen ist → definierter Startzustand (z. B. `healthy: true` ohne Verdikt), kein Fehler.

## Technische Anforderungen (optional)
- Vertrag ist bereits definiert, nicht neu zu erfinden: International-Certification-Org/ico-platform#181, BPMspaceUG/bpm-taildash#15, Referenz in `bpm-taildash/src/Health.php`.
- Keine Secrets, Variablenwerte, Gerätenamen oder Tailnet-Label im Response-Body — nur Namen, Zustände, Zählungen.
- Muss für jeden aktuell unterstützten Stack funktionieren (`workflows/starter-kit/stacks/nextjs.md`, `supabase.md`).

## Offene Fragen
- [ ] Welche Prüfungen pro Stack als `required` (harter Fehler, 503) vs. optional (`degraded`, weiterhin 200) gelten, legt die Factory beim Bauen pro Projekt fest.

## Product Decisions
- Bestehende Fremd-Repos bewusst außen vor gelassen, um die Spec klein und einzeln testbar zu halten; Nachrüsten folgt in eigenen Issues (2026-12-08).
