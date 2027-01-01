# SF-16: Check für verwaiste Specs ohne Factory-Issue

**Status:** Planned
**Erstellt:** 2026-12-27

## Abhängigkeiten
- Keine.

## User Stories
- Als Factory-Betreiber möchte ich auf Abruf sehen können, welche Specs unter `features/` geschrieben, aber nie an die Factory übergeben wurden (kein zugehöriges `factory`-Issue), damit so etwas nicht wie bei SF-14 tagelang unbemerkt liegen bleibt.

## Außerhalb des Umfangs
- Automatischer, zeitgesteuerter Lauf (Cron/Timer) — das Skript wird auf Abruf ausgeführt, kein eigener Dienst.
- Persistenz der Ergebnisse (keine Datenbank, keine Historie) — jeder Lauf ist zustandslos.
- Ein Fix für die gefundenen Lücken selbst (z. B. automatisch `/to-factory` aufrufen) — der Check meldet nur, er handelt nicht.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen `features/INDEX.md` enthält einen Eintrag mit einem Status außer `Done`, einem mit `Closed` beginnenden Status oder einem mit `Merged into` beginnenden Status, dann zählt dieser Eintrag als offen (zu prüfen).
- [ ] AK-2: Angenommen ein offener Eintrag hat kein Issue mit Label `factory` (offen oder geschlossen), dessen Titel oder Text seine `SF-<n>`-ID nennt, dann erscheint er in der Ausgabe des Skripts.
- [ ] AK-3: Angenommen ein offener Eintrag ohne zugehöriges Issue, dessen Spec-Datei eine `**Erstellt:**`-Zeile mit einem Datum (ggf. mit Zusatz in Klammern, z. B. "2026-12-08 (überarbeitet …)") hat, die jünger ist als der Schwellwert, dann erscheint er nicht in der Ausgabe (noch nicht alt genug).
- [ ] AK-4: Angenommen derselbe Fall, aber das Datum ist älter als der Schwellwert, dann erscheint er in der Ausgabe.
- [ ] AK-5: Angenommen der Schwellwert wird nicht per Flag gesetzt, dann gilt ein Standardwert von 48 Stunden.
- [ ] AK-6: Angenommen das Skript läuft mit `--threshold-hours <n>`, dann gilt dieser Wert statt des Standards.
- [ ] AK-7: Angenommen das Skript findet mindestens einen verwaisten, alten Eintrag, dann beendet es sich mit Exit-Code 1 und listet jeden Fund (ID, Titel, Alter) auf stdout.
- [ ] AK-8: Angenommen das Skript findet keinen solchen Eintrag, dann beendet es sich mit Exit-Code 0 und gibt eine kurze Bestätigung aus.
- [ ] AK-9: Angenommen das Skript läuft ohne `gh`-Login oder ohne Netzwerk, dann bricht es mit einer klaren Fehlermeldung und Exit-Code ≠ 0/1 (z. B. 2) ab, statt stillschweigend "nichts gefunden" zu meldern.

## Edge Cases
- EC-1: Ein Eintrag in `INDEX.md` ohne zugehörigen Ordner unter `features/` (Tippfehler, gelöschter Ordner) — das Skript meldet das als eigenen Hinweis, bricht aber nicht ab und prüft die übrigen Einträge weiter.
- EC-2: Eine Spec-Datei ohne `**Erstellt:**`-Zeile — zählt als "Alter unbekannt", erscheint im Bericht mit diesem Hinweis statt mit einer falschen Zahl.
- EC-3: Ein Issue mit Label `factory`, das die `SF-<n>`-ID nur im Kommentartext nennt, nicht in Titel oder ursprünglichem Body — zählt als gefunden (die Suche deckt `title,body` laut `gh issue list --search`, Kommentare nicht; das ist bewusst so belassen, siehe Product Decisions).

## Technische Anforderungen (optional)
- Standalone-Skript unter `scripts/` (z. B. `scripts/check-orphaned-specs.sh`), nicht Teil der deterministischen `node --test`-Suite, da es echten `gh`-Netzwerkzugriff braucht.
- Nutzt `gh issue list --label factory --search "SF-<n> in:title,body" --state all` pro Eintrag (gleiche Suche, die `/to-factory` selbst schon für die Duplikat-Prüfung nutzt).
- Dokumentiert in `README.md` unter einem neuen Wartungsabschnitt (die Factory entscheidet die genaue Platzierung in `design.md`).

## Offene Fragen
- Keine.

## Product Decisions
- Exit-Code 1 bei Fund, sonst 0 (nicht nur eine Liste ohne Exit-Code): Empfehlung der Factory aus der Ablehnung von #72, übernommen, damit das Skript auch in Cron/CI nutzbar ist.
- Offene Status = alles außer `Done`, `Closed…`, `Merged into…`: Empfehlung der Factory aus der Ablehnung von #72, übernommen.
- Schwellwert 48h, per `--threshold-hours` änderbar: Empfehlung der Factory aus der Ablehnung von #72, übernommen.
- Dokuort: neuer Wartungsabschnitt in `README.md`, nicht `CLAUDE.md`: gewählt, weil `CLAUDE.md` laut eigener Konvention nur Navigations-Pointer tragen soll, nicht die Bedienungsanleitung selbst.
