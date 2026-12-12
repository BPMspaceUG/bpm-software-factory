# SF-1: Sidecar-Statusseite

**Status:** Planned
**Erstellt:** 2026-12-08 (überarbeitet 2026-12-11 nach Ablehnung, fasst SF-3 mit zusammen)

## Problem Statement
Ohne SSH-Zugriff auf den Server gibt es keinen Weg zu sehen, welche Factory-Jobs gerade laufen. Eine erste Version
wurde freihändig (ohne Git) auf dem Server gebaut und lief bereits unter `software-factory.tailfb5176.ts.net` —
diese Spec beschreibt denselben Funktionsumfang, damit die Factory ihn geregelt (mit PR-Review) nachbaut.

Zwei inhaltliche Lücken aus der ersten Ablehnung sind hier mitgelöst (vorher getrennte Spec SF-3, siehe unten):
- Job-Container werden direkt nach Auswertung per `docker rm` entfernt (`runner/main.ts`); "kürzlich beendet"
  gibt es über `docker ps` praktisch nicht.
- Ein Namens-Filter auf `sf-*` trifft auch Infrastruktur (`sf-caddy`) und Previews
  (`sf-preview-<repo>-<issue>`), die selbst auf das Job-Namensmuster passen.

## Solution
Die Statusseite liest **nicht** live von `docker ps`, sondern von den Daten, die der Runner schon heute pro Job
persistent schreibt: `state/<repo>__<issue>.json` (aktueller Stand je Issue, überlebt `docker rm`) und
`metrics.jsonl` (ein Eintrag pro abgeschlossener Phase). Zusätzlich zeigt sie, welche Jobs *gerade* einen
Container laufen haben, über das bereits vorhandene Label `software-factory=1` — ein Label, das ausschließlich
echte Job-Container tragen (getrennt von `sf.preview=1` für Previews und `sf.improve=1` für Verbesserungs-Läufe,
beide schon im Code). Damit entfällt jede Namens-Matching-Ambiguität: kein neues Label nötig, keine
Positivfilter-Regex, die Previews fälschlich mit erfassen könnte.

Kein eigener Container mit Docker-Zugriff: Ein kleiner HTTP-Server läuft im selben `software-factory`-Prozess
(Runner) auf einem festen Port, dahinter ein Tailscale-Sidecar (eigener Container, nur Netzwerk, kein Docker-Socket)
mit Hostname aus der Config.

## Implementation Decisions
- **Hostname und Board-Link aus der Config**, nicht hardcodiert: neues Feld `tailnetHost` (siehe SF-5, dort schon
  spezifiziert und beantwortet — Option A, automatisch per `tailscale status --json` ermittelt). Board-Link aus dem
  bereits vorhandenen `project.owner`/`project.number`.
- **Datenquelle:** `state/*.json` (ein JSON-Objekt pro Repo+Issue, Stand des aktuellen Laufs) und ein Blick auf
  laufende Container mit Label `software-factory=1` (für "läuft jetzt aktiv"). Kein `docker rm`-Workaround, kein
  neues Label.
- **Kein Docker-Socket in einem separaten Container:** Der Status-Server läuft im Runner-Prozess selbst (hat
  ohnehin schon `docker`-Zugriff für seine eigentliche Arbeit) und serviert HTTP direkt; der Tailscale-Sidecar
  bekommt nur Netzwerk, keinen Socket-Mount.
- **Sidecar-Setup:** `docker-compose` mit `tailscale/tailscale`-Container (Hostname aus `tailnetHost`) +
  `network_mode: service:ts` für den Status-Endpunkt; `TS_AUTHKEY` aus `secrets.env` (einmaliger Join, danach
  persistenter State im Volume).

## Testing Decisions
- **Automatisch testbar (Unit-Tests im Repo, wie `runner/main.test.ts`):** HTML-Rendering mit gemockten
  `state/*.json`-Fixtures (EC-1: leeres Verzeichnis → leere Tabelle, kein Fehler; EC-2: `docker`-Aufruf schlägt
  fehl → letzter erfolgreich gerenderter Stand bleibt stehen); Refresh-Intervall ≤ 15s als Konstante geprüft;
  Board-Link-Format aus `project.owner`/`number`.
- **Nicht automatisch testbar, manuelle Prüfung durch Robert nach dem Deploy** (kein echtes Tailnet im
  Build-Container): AK-1 (Seite tatsächlich ohne Login im Tailnet erreichbar) und AK-4 (von außerhalb nicht
  erreichbar). Wird im PR-Kommentar als Checkliste für Robert aufgeführt, nicht von der Factory selbst geprüft.

## User Stories
- Als Betreiber möchte ich auf einen Blick sehen, welche Factory-Jobs gerade laufen, ohne mich einzuloggen oder mir Lenovo-Hostname und Port merken zu müssen, damit ich den Fortschritt der Factory jederzeit prüfen kann.

## Außerhalb des Umfangs
- Historische Auswertungen über Zeit (das macht bereits `scripts/factory-stats.ts`)
- Zugriffskontrolle über die reine Tailnet-Zugehörigkeit hinaus (kein Basic Auth, kein zusätzliches Login)
- Eine künftige Task Factory mit eigenem Container-Präfix/Label — die Lösung über Labels (statt Namens-Regex)
  verträgt das ohne Umbau, ist aber nicht Teil dieser Spec.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen ein Gerät im Tailnet BPM, wenn es `http://<tailnetHost>/` aufruft, dann sieht es ohne Login eine Liste der Issues mit Stand in `state/*.json` (Repo, Issue, Phase, Status) plus Hinweis, ob gerade ein `software-factory=1`-Container dafür läuft.
- [ ] AK-2: Angenommen die Seite ist offen, wenn sich der Stand einer `state/*.json`-Datei ändert, dann zeigt die Seite das spätestens nach 15 Sekunden durch automatischen Refresh.
- [ ] AK-3: Angenommen ich bin auf der Statusseite, wenn ich auf den Board-Link klicke, dann lande ich auf dem GitHub-Projects-Board der Factory (`project.owner`/`project.number`).
- [ ] AK-4: Angenommen ich rufe die Seite von außerhalb des Tailnets auf, dann ist sie gar nicht erreichbar (kein Funnel, keine öffentliche Exposition).
- [ ] AK-5 (vormals SF-3): Angenommen `sf-caddy` oder ein Preview-Container laufen, wenn ich die Statusseite aufrufe, dann tauchen sie nicht in der Liste auf — nur Container mit Label `software-factory=1`.

## Edge Cases
- EC-1: `state/`-Verzeichnis leer oder fehlt → Tabelle ist leer, Seite lädt trotzdem fehlerfrei.
- EC-2: `docker`-Aufruf (für den "läuft jetzt"-Status) schlägt fehl oder dauert zu lang → Seite zeigt den Stand aus `state/*.json` ohne den Live-Hinweis, kein Fehler.

## Technische Anforderungen (optional)
- Eigener Tailscale-Sidecar mit Hostname aus `tailnetHost` (SF-5) — ohne `-dev`/`-test`-Suffix, weil zentral und nur einmal vorhanden (gleiche Konvention wie TailDash selbst).
- Kein Basic Auth; Schutz ist ausschließlich die Tailnet-Mitgliedschaft.

## Offene Fragen
- Keine (hing an SF-5, die ist beantwortet: Option A)

## Product Decisions
- Namenskonvention ohne Umgebungs-Suffix, weil die Factory wie TailDash ein zentrales Tool ist, das nur einmal existiert (2026-12-08).
- SF-3 (Job- vs. Infrastruktur-Filter) hier mit eingearbeitet statt als eigene Spec: die Label-Lösung macht eine separate Abgrenzung überflüssig (2026-12-11).
- Datenquelle `state/*.json` statt `docker ps`, weil Job-Container nach der Auswertung entfernt werden und sonst nie etwas "kürzlich Beendetes" zu sehen wäre (2026-12-11, direkt aus der Ablehnung der Factory übernommen).
