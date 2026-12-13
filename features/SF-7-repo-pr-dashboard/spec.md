# SF-7: Pro-Repo-PR-Dashboard auf der Statusseite

**Status:** Planned
**Erstellt:** 2026-12-13

## Abhängigkeiten
- SF-1 (Sidecar-Statusseite) — diese Spec erweitert deren Seite, baut auf `runner/status.ts` auf.

## User Stories
- Als Betreiber möchte ich auf der Statusseite pro überwachtem Repo sehen, welche PRs offen sind und ob ich mergen muss, damit ich nicht jedes Repo einzeln auf GitHub durchklicken muss.
- Als Betreiber möchte ich, dass Header und Footer der Seite dem BPM-Space-Vertrag folgen (Logo, EN/DE, Build-Info), damit die Seite wie jedes andere BPM-Space-Tool aussieht.

## Außerhalb des Umfangs
- Root-Cause-Analyse, warum ein PR mit main in Konflikt steht — das ist Sache des jeweiligen Repos.
- Eigene Merge-Aktion von der Seite aus — es bleibt ein reiner Überblick, gemergt wird auf GitHub.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen die Statusseite wird aufgerufen, wenn sie lädt, dann zeigt sie zusätzlich zu "Laufende Jobs"/"Kürzlich beendet" eine Karte pro Repo aus `config.json` `repos`, mit Anzahl offener PRs.
- [ ] AK-2: Angenommen ein Repo hat offene PRs, wenn die Karte gerendert wird, dann zeigt sie pro PR: Nummer, Titel (Link zu GitHub), Merge-Status-Chip (bereit zu mergen / Konflikt mit main / Entwurf / wird geprüft) und Checks-Zusammenfassung.
- [ ] AK-3: Angenommen ein PR ist ein Draft, dann zählt er in "X offen" mit, zeigt aber den Chip "Entwurf" statt "bereit zu mergen" — Drafts werden nicht herausgefiltert.
- [ ] AK-4: Angenommen ein Repo hat keine offenen PRs, dann zeigt die Karte einen ruhigen "Kein Rückstand"-Zustand statt einer leeren Liste.
- [ ] AK-5: Angenommen GitHub ist nicht erreichbar oder liefert einen Fehler für ein Repo, dann zeigt nur dessen Karte einen Fehlerzustand — die übrigen Karten und die bestehende Job-Tabelle bleiben unberührt.
- [ ] AK-6: Angenommen die Seite lädt, dann folgen Header und Footer dem Taildash-Vertrag (`BPMspaceUG/bpm-taildash/src/Layout.php`): BPM-Space-Logo (`https://www.bpmspace.com/assets/img/bpmspace_weblogo.png`), EN/DE-Umschalter, Footer mit Copyright/Version/Commit/Build-Datum.
- [ ] AK-7: Angenommen die Seite ist offen, wenn 10 Sekunden vergehen, dann zeigt ein sichtbarer Countdown die verbleibende Zeit bis zur nächsten Aktualisierung und lädt danach neu.

## Edge Cases
- EC-1: Ein Repo aus `config.json` hat keinen hinterlegten DEV-Link → Karte zeigt trotzdem die PR-Liste, nur ohne "DEV öffnen"-Button.
- EC-2: GitHub-Rate-Limit erreicht → Fehlerzustand statt Absturz der ganzen Seite, nächster Versuch beim nächsten Zyklus.
- EC-3: Ein PR hat keine CI-Checks konfiguriert → Checks-Feld zeigt "keine CI-Checks konfiguriert" statt einer falschen Zahl.

## Technische Anforderungen (optional)
- Erweitert `runner/status.ts`/`renderStatusPage` (SF-1), kein separater Container, kein Docker-Socket-Mount für GitHub-Zugriff — GitHub-Abfrage läuft im selben Runner-Prozess.
- GitHub-Abfrage separat getaktet von der Job-Tabelle (Prototyp: Jobs alle 10s, GitHub alle 60s), um den Bot-Token nicht unnötig zu belasten.
- DEV-Link pro Repo aus einer einfachen Zuordnungsdatei im Repo (kein neues Feld in `config.json` nötig, da nicht jedes Repo eins hat).
- Visuelle Vorlage: Karten/Chips/Farben aus dem Prototyp-Dashboard (Artefakt vom 2026-12-13), als Ausgangspunkt, nicht als Pflichtdesign.

## Offene Fragen
- Keine

## Product Decisions
- Drafts zählen in "offen" mit, eigener Chip statt Herausfiltern — Nutzer will alles auf einen Blick, kein Nachschauen auf GitHub nötig (2026-12-13).
- Header/Footer folgen dem bestehenden Taildash-Vertrag statt eigenem Design — einheitlicher Look über alle BPM-Space-Tools (2026-12-13).
- Die freihändig gebaute Schattenkopie (`sidecar-status/`, Docker-Socket + separater Container) wird nicht weitergeführt; diese Spec ersetzt sie regulär über die Factory (2026-12-13, nach Fehlkorrektur).
