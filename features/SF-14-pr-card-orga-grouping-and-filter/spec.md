# SF-14: Kacheln nach Orga gruppiert mit Kürzel, Badge statt Zähler-Text, Orga-Filter

**Status:** Planned
**Erstellt:** 2026-12-21

## Abhängigkeiten
- SF-7 (Pro-Repo-PR-Dashboard) — liefert die Karten, den Repo-String (`<owner>/<repo>`) und die Anzahl offener PRs, auf denen diese Spec aufbaut.
- SF-9 (Kacheln zuoberst) — betrifft nur die Platzierung der gesamten Sektion, keine Überschneidung.
- SF-12 (Einklappen und Rahmenfarbe) — liefert die kollabierbare Karte mit Zusammenfassungstext und Rahmenfarbe; diese Spec ergänzt nur den Badge und die Gruppierung/Filterung außerhalb der einzelnen Karte, ändert AK-1–AK-8 aus SF-12 nicht.
- SF-8 (visuelles Design) — liefert die Farb-Tokens, die der Badge wiederverwendet statt eigene Farben einzuführen.

## User Stories
- Als Betreiber mit Repos aus mehreren Organisationen möchte ich die Organisation am Kartenkopf auf einen Blick erkennen, ohne den vollen, langen GitHub-Organisationsnamen lesen zu müssen.
- Als Betreiber möchte ich die Anzahl offener PRs als auffälligen Badge oben rechts an der Karte sehen statt als Fließtext, damit ich bei vielen Kacheln sofort sehe, wo etwas offen ist.
- Als Betreiber möchte ich die Karten nach Organisation in eigenen Reihen sehen (ICO, MITSM, BPM), damit Repos derselben Organisation zusammenstehen.
- Als Betreiber möchte ich die Ansicht auf eine einzelne Organisation filtern können (z. B. nur BPM), und per einem "Alle"-Knopf direkt neben "Jetzt neu laden" wieder alles sehen.

## Außerhalb des Umfangs
- Die Sektionen "Laufende Jobs" und "Kürzlich beendet" — bleiben unverändert, nur die PR-Karten aus SF-7 sind betroffen.
- Das Einklapp-Verhalten, der Zusammenfassungstext und die Rahmenfarbe einer einzelnen Karte aus SF-12 — bleiben unverändert, der Badge ist ein zusätzliches Element, kein Ersatz dafür.
- Eine vierte Organisation oder eigene Branding-Logos pro Orga (das ist SF-3) — diese Spec kürzt nur den Anzeigenamen im Kartenkopf.
- Persistenz der Filterwahl über einen Seitenaufruf hinaus in einem Cookie oder localStorage — die Wahl steht in der URL (`?orga=`), ein Lesezeichen/Link reicht.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen eine Karte für ein Repo von `BPMspaceUG`, dann zeigt der Kartenkopf `BPM/<repo>` statt `BPMspaceUG/<repo>`.
- [ ] AK-2: Angenommen eine Karte für ein Repo von `International-Certification-Org`, dann zeigt der Kartenkopf `ICO/<repo>` statt `International-Certification-Org/<repo>`.
- [ ] AK-3: Angenommen eine Organisation ohne hinterlegtes Kürzel (z. B. eine künftige vierte Orga), dann zeigt der Kartenkopf weiterhin den vollen, unveränderten Namen statt abzubrechen oder leer zu bleiben.
- [ ] AK-4: Angenommen ein Kartenkopf mit gekürztem Namen, dann steht er auf einer Zeile ohne Zeilenumbruch (`white-space: nowrap`), bei zu langem Repo-Namen mit Ellipse (`text-overflow: ellipsis`) statt umzubrechen.
- [ ] AK-5: Angenommen eine Karte mit Status "ok" (SF-7), dann zeigt sie oben rechts einen runden Badge mit der Anzahl offener PRs als Zahl (0, 1, 2, …) statt des bisherigen Fließtexts "N offen" — anders als die Zusammenfassung aus SF-12 AK-1 wird 0 hier angezeigt, nicht ausgeblendet.
- [ ] AK-6: Angenommen eine Karte mit Status "pending" oder "error" (SF-7), dann zeigt sie keinen Zahlen-Badge (noch keine verlässliche Zahl vorhanden); der bestehende Fehlerrahmen aus SF-7/SF-12 AK-6 bleibt das einzige Signal.
- [ ] AK-7: Angenommen die Statusseite rendert ihre Repos, dann stehen die Karten in drei Reihen in fester Reihenfolge ICO, MITSM, BPM, jede mit eigener Überschrift; eine Orga ohne konfiguriertes Repo zeigt ihre Reihe mit einem leeren Hinweis statt die Reihe ganz wegzulassen.
- [ ] AK-8: Angenommen ein Repo einer Orga außerhalb von ICO/MITSM/BPM kommt künftig dazu, dann bekommt es eine eigene, zusätzliche Reihe nach den dreien, in der Reihenfolge ihres ersten Auftretens in `repos` — die Seite bricht nicht ab und die drei festen Reihen bleiben an ihrem Platz.
- [ ] AK-9: Angenommen die Statusseite ohne `?orga=`-Parameter, dann zeigt sie alle Reihen ("Alle" aktiv) und der Link "Alle" neben "Jetzt neu laden" ist als aktuell gewählt markiert (wie der Sprachumschalter, `aria-current="true"`).
- [ ] AK-10: Angenommen ein Aufruf mit `?orga=bpm` (bzw. `ico`, `mitsm`, Groß-/Kleinschreibung egal), dann zeigt die Seite nur die Reihe dieser Orga, die anderen Reihen und ihr Filter-Link sind nicht als aktiv markiert.
- [ ] AK-11: Angenommen ein unbekannter oder fehlerhafter `?orga=`-Wert, dann verhält sich die Seite wie ohne Parameter (alle Reihen) statt einen Fehler zu zeigen — analog zu `parseLang` aus SF-1.
- [ ] AK-12: Angenommen JavaScript ist im Browser deaktiviert, dann funktionieren die Orga-Filter trotzdem (echte Links auf `?orga=`, serverseitig gerendert, kein Skript nötig) — wie der bestehende Sprachumschalter.

## Edge Cases
- EC-1: Eine Orga-Reihe (z. B. MITSM) hat noch kein konfiguriertes Repo → Reihe erscheint mit Überschrift und einem Hinweistext ("Noch keine Repos") statt leer oder fehlend zu sein (AK-7).
- EC-2: Der gewählte Filter (`?orga=mitsm`) zeigt eine Orga ohne Repos → derselbe Hinweistext wie EC-1, kein Fehler.
- EC-3: Ein Repo-String ohne "/" (sollte laut SF-7 nicht vorkommen) → zählt als unbekannte Orga (AK-3/AK-8), bricht nicht ab.
- EC-4: Badge-Zahl ist zweistellig oder mehr (z. B. 12 offene PRs in einem großen Repo) → der Badge wächst in der Breite, bleibt aber rund/oval, kein abgeschnittener Text.

## Technische Anforderungen (optional)
- Nur `runner/status.ts` betroffen (`renderStatusPage`, `prSection`/`prCard` aus SF-7, `refreshCountdown`-Leiste): keine neue Datenquelle. Die Orga steckt bereits im vorhandenen `repo`-String (`<owner>/<repo>`) jeder `RepoPrCard`.
- Neue reine Funktion `orgaOf(repo: string): string` (Teil vor dem ersten "/", Fallback der ganze String bei fehlendem "/") und ein Kürzel-Lookup `ORGA_ABBR: Record<string, string>` (`BPMspaceUG` → `BPM`, `International-Certification-Org` → `ICO`) für den Anzeigenamen im Kartenkopf (AK-1–AK-3); unbekannte Owner bleiben unverändert.
- Reihenfolge der Reihen: feste Liste `["ico", "mitsm", "bpm"]` (angezeigt als `ICO`, `MITSM`, `BPM`), danach jede weitere in `repos` vorkommende Orga in Erstauftritts-Reihenfolge (AK-8); Zuordnung Repo → Reihen-Schlüssel über denselben Kürzel-Lookup bzw. dessen Schlüssel kleingeschrieben.
- Orga-Filter wie `langFromUrl`/`parseLang` aus `status.ts`: eigene `parseOrgaFilter(value: unknown): string | null` (`null` = alle), gelesen aus `?orga=` in `startStatusServer`, serverseitig in `renderStatusPage`/`prSection` angewendet; Filter-Leiste als echte Links (`?orga=bpm&lang=…` usw., bestehende `lang` bleibt erhalten) neben dem bestehenden "Jetzt neu laden"-Button in `refreshCountdown`, nicht als eigenes Element weit weg davon.
- Badge: zusätzliche CSS-Klasse (z. B. `.pr-card .badge-count`), absolut im Kartenkopf positioniert, nutzt eine der bestehenden Design-Tokens aus SF-8 (z. B. `--accent`) als Hintergrund, nicht die Ampelfarben aus SF-12 (die bleiben für den Kartenrahmen reserviert, um die beiden Signale nicht zu verwischen).

## Offene Fragen
- Keine

## Product Decisions
- Ausgangspunkt: Nutzerwunsch vom 2026-12-21 (verbatim, sinngemäß zusammengefasst): ICO und "BPM Space" im Kartenkopf abkürzen (ICO/BPM), Repo-Name auf einer Zeile; die Zähler-Anzeige "0 offen, 1 offen" soll ein Badge/Kreis oben rechts mit der nackten Zahl sein, kein Fließtext; ein Filter oben, um wahlweise nur BPM, nur ICO oder nur MITSM zu sehen (MITSM hat noch keine Repos, soll aber schon vorgesehen sein); drei feste Reihen ICO, MITSM, BPM statt einem gemeinsamen Raster; ein "Alle"-Knopf direkt neben "Jetzt neu laden", um den Filter schnell zurückzusetzen.
- Badge ersetzt den bisherigen Zähler-Text aus SF-7/SF-12, ist aber ein eigenes Element zusätzlich zum Rahmen und zur Zusammenfassung aus SF-12 — beide Signale (Rahmenfarbe = "was ist zu tun", Badge = "wie viele offen") bleiben nebeneinander bestehen, um keine der beiden bestehenden Informationen zu verlieren.
- Reihen fest in dieser Reihenfolge statt alphabetisch, weil der Nutzer sie genau so benannt hat (ICO, dann MITSM, dann BPM) — keine Herleitung aus der Config-Reihenfolge.
