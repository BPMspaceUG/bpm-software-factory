# SF-15: Doku, Offline-Verhalten und Concurrency-Regel für den self-hosted Runner

**Status:** Planned
**Erstellt:** 2026-12-26
**Revision:** v2 — von der Factory am 2026-12-25 beim ersten Check abgelehnt (nicht baubar/prüfbar in diesem Repo), Scope auf das reduziert, was `bpm-software-factory` selbst liefern und testen kann. v1 stand unter demselben Pfad, Begründung siehe Decision Log.

## Abhängigkeiten
- `BPMspaceUG/bpm-lenovo-ai-lab#16` — Installation und Registrierung des self-hosted Runners bei `International-Certification-Org`. AK-4 (Health-Check) braucht einen existierenden Runner, um sinnvoll getestet zu werden; AK-1 bis AK-3 sind unabhängig davon prüfbar (reine Doku bzw. Konfiguration, kein echter Runner nötig).
- Folgeissue `International-Certification-Org/ico-platform#543` — die eigentliche Umstellung von `ico-platform` auf den Runner, blockiert durch `bpm-lenovo-ai-lab#16`, baut auf der hier entstehenden Doku auf.

## User Stories
- Als Maintainer eines an die Factory angebundenen Repos möchte ich in einer kurzen Doku nachlesen können, wie ich meinen CI-Workflow auf den self-hosted Runner umstelle und was passiert, wenn er offline ist, damit ich das selbst und richtig mache.
- Als Factory-Betreiber möchte ich, dass ein gleichzeitig laufender CI-Job und ein Factory-Build sich nicht gegenseitig verhungern lassen, damit weder das eine noch das andere grundlos über sein übliches Zeitlimit läuft.
- Als Factory-Betreiber möchte ich einen Health-Check-Endpunkt für den Runner-Status haben, den taildash abfragen kann, damit eine Überwachung möglich ist (die Warnung selbst ist nicht Teil dieser Spec, siehe Außerhalb des Umfangs).

## Außerhalb des Umfangs
- Installation/Registrierung des Runners selbst → `BPMspaceUG/bpm-lenovo-ai-lab#16`.
- Die eigentliche Umstellung von `ico-platform` (oder jedem anderen Repo) auf den Runner → `International-Certification-Org/ico-platform#543` und Folgeissues pro Repo.
- `BPMspaceUG`-Organisation (folgt später, eigenes Feature).
- Die taildash-Warnung selbst (Schwellwert, Alarmierung) → eigenes Thema in `BPMspaceUG/bpm-taildash`, sobald der Health-Check-Endpunkt hier existiert.
- Automatischer Rückfall auf GitHub-gehostete Runner bei Offline-Zustand (bewusst nicht gewünscht).
- Konkrete Isolations-/Sicherheitsmechanik des Runners selbst (liegt in `bpm-lenovo-ai-lab#16`, nicht hier).

## Akzeptanzkriterien
- [ ] AK-1: Angenommen ein Maintainer eines an die Factory angebundenen Repos sucht, wie er auf den self-hosted Runner umstellt, wenn er die Factory-Doku öffnet, dann findet er dort das `runs-on`-Ziel (Label/Syntax), das er in seinem Workflow eintragen muss.
- [ ] AK-2: Angenommen dieselbe Doku, wenn der Runner (bzw. der Rechner) offline ist, dann steht dort, dass der Job auf GitHub-Seite in der Warteschlange bleibt und es keinen automatischen Rückfall auf einen GitHub-gehosteten Runner gibt.
- [ ] AK-3: Angenommen dieselbe Doku, dann steht dort als Regel, dass nur private Repos auf den self-hosted Runner umgestellt werden dürfen (öffentliche Repos/Fork-PRs nicht, aus Sicherheitsgründen).
- [ ] AK-4: Angenommen ein CI-Job (auf dem self-hosted Runner, sobald er existiert) und ein Factory-Build laufen gleichzeitig auf demselben Rechner, wenn beide um Ressourcen konkurrieren, dann verhindert eine Konfiguration (z. B. `maxParallel`/Ressourcengrenzen) im Factory-Setup, dass einer den anderen dauerhaft verhungern lässt; die Grenze ist in der Config nachvollziehbar und mit einem Test belegt (z. B. zwei gleichzeitige simulierte Läufe schließen beide innerhalb ihrer üblichen Limits ab).
- [ ] AK-5: Angenommen der Runner-Status soll überwacht werden, wenn ein HTTP-Health-Check-Endpunkt für den Runner (online/offline, grobe Auslastung) abgefragt wird, dann liefert er ein maschinenlesbares Ergebnis, das taildash später abfragen kann — auch wenn noch kein echter Runner registriert ist (dann meldet er z. B. "kein Runner konfiguriert" statt zu crashen).

## Edge Cases
- EC-1: Der Health-Check-Endpunkt (AK-5) wird abgefragt, bevor `bpm-lenovo-ai-lab#16` erledigt ist. Verhalten: definierter, dokumentierter Zustand ("kein Runner konfiguriert"), kein Fehler/Crash.
- EC-2: Ein Repo-Maintainer folgt der Doku (AK-1–3), obwohl sein Repo öffentlich ist. Verhalten: die Doku nennt das als harte Regel; eine technische Durchsetzung (z. B. ein Check, der das verhindert) ist nicht Teil dieser Spec, nur die dokumentierte Regel.
- EC-3: Mehrere CI-Jobs und mehrere Factory-Builds konkurrieren gleichzeitig (nicht nur je einer). Verhalten: dieselbe Konfigurationsgrenze aus AK-4 gilt pauschal, keine Spezialbehandlung für mehr als zwei gleichzeitige Läufe in dieser Spec.

## Technische Anforderungen (optional)
- AK-1 bis AK-3 sind reine Dokumentation (z. B. ein neuer Abschnitt in `README.md` oder `docs/`), AK-4 und AK-5 sind Config bzw. ein kleiner Endpunkt im `runner/`-Dienst — die Factory entscheidet die genaue technische Umsetzung in `design.md`.

## Offene Fragen
- [ ] Soll der Health-Check-Endpunkt (AK-5) dem Health-Vertrag 2.0 (`/ping` + `/health`) folgen, obwohl die Factory kein klassischer Webdienst in diesem Sinn ist? Vorschlag der Factory in `design.md`, kein Blocker für die Übergabe.

## Product Decisions
- Scope nur `International-Certification-Org`, `BPMspaceUG` folgt später: Robert, 2026-12-25 — der Abrechnungs-Notfall ist akut nur bei ICO.
- Kein automatischer Rückfall auf GitHub-gehostete Runner bei Offline-Zustand: Robert, 2026-12-25 — würde das auslösende Abrechnungsproblem wieder herstellen; stattdessen Warteschlange + Monitoring.
- Dreiteilung nach Ablehnung durch die Factory (2026-12-25): Robert, 2026-12-26 — Runner-Installation (`bpm-lenovo-ai-lab#16`), Factory-eigener Anteil (diese Spec, v2) und die `ico-platform`-Umstellung (`ico-platform#543`) als getrennte Issues in den jeweils zuständigen Repos, weil die Factory nur auf ihrem eigenen Branch arbeiten und nur dort Prüfbares abnehmen kann.
