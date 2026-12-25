# SF-15: Self-hosted GitHub Actions Runner für ICO-Repos

**Status:** Planned
**Erstellt:** 2026-12-25

## Abhängigkeiten
- Keine (die Installation des Runners selbst läuft separat, siehe "Außerhalb des Umfangs")

## User Stories
- Als Factory-Betreiber möchte ich, dass CI-Checks von Factory-PRs in `International-Certification-Org`-Repos auf einem self-hosted Runner auf diesem Rechner laufen, damit sie keine GitHub-gehosteten Actions-Minuten mehr verbrauchen und der Codex-Merge-Flow nicht durch ein Abrechnungslimit blockiert wird.
- Als Factory-Betreiber möchte ich gewarnt werden, wenn der Runner länger offline ist, damit ich eingreifen kann, bevor sich Factory-PRs stauen.

## Außerhalb des Umfangs
- Die eigentliche Installation/Registrierung des Runners auf `lenovo-ai-lab` (Software, Service-Setup, Updates) — eigenes Issue/Tracking in `BPMspaceUG/bpm-lenovo-ai-lab` (installed-tools.md, Systemdateien-Kopien).
- `BPMspaceUG`-Organisation — folgt in einem späteren Feature, hier nur `International-Certification-Org`.
- Automatischer Rückfall auf GitHub-gehostete Runner, wenn der Runner offline ist (bewusst nicht gewünscht — würde das auslösende Abrechnungsproblem wieder herstellen).
- Konkrete Isolations-/Sicherheitsmechanik des Runners (ephemeral vs. persistent, Containerisierung) — technische Entscheidung der Factory in `design.md`.
- Konkrete Concurrency-Limits zwischen CI-Job und Factory-Build — technische Entscheidung der Factory in `design.md`; das geforderte Verhalten selbst steht in AK-5.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen ein Factory-PR in einem an `International-Certification-Org` angebundenen Repo wird erstellt oder aktualisiert, wenn dessen CI-Workflow auf den self-hosted Runner zielt, dann läuft der Check auf diesem Rechner statt auf einem GitHub-gehosteten Runner und meldet sein Ergebnis wie gewohnt über GitHub.
- [ ] AK-2: Angenommen `ico-platform`s `checks`-Job (Redis-Service-Container, Lint, Typecheck, Tests, Build, Stryker-Mutation mit 100%-Schwelle, Audit) läuft auf dem self-hosted Runner, dann wird er grün und der bestehende Codex-Merge-Flow funktioniert unverändert.
- [ ] AK-3: Angenommen ein Job ist auf dem self-hosted Runner gelaufen, dann sind dafür keine GitHub-gehosteten Actions-Minuten verbraucht worden.
- [ ] AK-4: Angenommen der Runner bzw. der Rechner ist offline, wenn ein für ihn bestimmter Job ansteht, dann bleibt der Job auf GitHub-Seite in der Warteschlange, bis der Runner wieder verfügbar ist — kein automatischer Rückfall auf einen GitHub-gehosteten Runner.
- [ ] AK-5: Angenommen ein CI-Job und ein Factory-Build laufen gleichzeitig auf demselben Rechner, wenn beide um Ressourcen konkurrieren, dann schließen beide innerhalb ihrer üblichen Zeitlimits ab (keiner blockiert den anderen dauerhaft).
- [ ] AK-6: Angenommen der Runner ist länger als ein von der Factory festgelegter Schwellwert offline, wenn diese Schwelle überschritten wird, dann erscheint eine Warnung über taildash.
- [ ] AK-7: Angenommen ein Repo in `International-Certification-Org` soll auf den self-hosted Runner umgestellt werden, dann geschieht das nur, wenn das Repo privat ist; ein öffentliches Repo wird nicht umgestellt.
- [ ] AK-8: Angenommen ein Repo soll auf den self-hosted Runner umgestellt werden, dann ist in einer kurzen Factory-Doku nachlesbar, wie das Repo den Runner anspricht (z. B. per `runs-on`-Label) und was bei einem offline Runner passiert.

## Edge Cases
- EC-1: Mehrere ICO-Repos lösen gleichzeitig CI-Jobs aus (z. B. mehrere Factory-PRs parallel), alle zielen auf denselben self-hosted Runner. Jobs reihen sich ein (Standard-GitHub-Verhalten für self-hosted Runner); AK-5 sichert nur das Nicht-Verhungern gegenüber Factory-Builds, keine feste Jobs-Obergrenze.
- EC-2: Ein Fork-PR eines ICO-Repos würde regulär versuchen, auf dem self-hosted Runner zu laufen (bekanntes GitHub-Sicherheitsrisiko bei self-hosted Runnern und Fork-PRs aus öffentlichen Repos). Ausgeschlossen durch AK-7: nur private Repos werden umgestellt.
- EC-3: Der Runner stürzt während eines laufenden Jobs ab. GitHub markiert den Job als fehlgeschlagen/abgebrochen (Standard-GitHub-Verhalten); kein automatischer Retry durch dieses Feature gefordert.

## Technische Anforderungen (optional)
- Registrierung auf Org-Ebene bei `International-Certification-Org` (nicht pro Repo einzeln), damit jedes angebundene ICO-Repo den Runner ohne Einzel-Setup nutzen kann.
- `ico-platform`s `checks`-Job braucht einen `redis:7.4-alpine`-Service-Container — der Runner muss das unterstützen (Docker verfügbar).
- Monitoring über taildash; die konkrete Anbindung (Health-Vertrag 2.0 passt evtl. nicht 1:1, da kein Webdienst) entscheidet die Factory in `design.md`.

## Offene Fragen
- [ ] Ab wie vielen Minuten Offline-Zeit soll taildash warnen (AK-6)? Vorschlag der Factory in `design.md`, kein Blocker für die Übergabe.

## Product Decisions
- Scope nur `International-Certification-Org`, `BPMspaceUG` folgt später: Robert, 2026-12-25 — der Abrechnungs-Notfall ist akut nur bei ICO, die Done-when-Kriterien im Ursprungs-Issue (#56) zielen ebenfalls nur auf `ico-platform`.
- Kein automatischer Rückfall auf GitHub-gehostete Runner bei Offline-Zustand: Robert, 2026-12-25 — würde das auslösende Abrechnungsproblem wieder herstellen; stattdessen Warteschlange + taildash-Alarm.
