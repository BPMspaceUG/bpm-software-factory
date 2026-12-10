# SF-6: Verwaiste Preview-Slots und endloses Neustarten dauerhaft abstürzender Previews

**Status:** Planned
**Erstellt:** 2026-12-10

## Abhängigkeiten
- Keine

## User Stories
- Als Betreiber möchte ich, dass ein entferntes Repo seine Preview-Container mit aufräumt und eine dauerhaft abstürzende Preview nicht für immer einen Slot blockiert, damit andere Issues trotzdem einen Preview-Slot bekommen, egal auf welcher Maschine die Factory läuft.

## Außerhalb des Umfangs
- Warum eine bestimmte Preview abstürzt (z. B. fehlender Python-Stack in einem Zielrepo) — das ist Sache des jeweiligen Repos, nicht dieser Spec.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen ein Repo wird aus `config.json` `repos` entfernt, wenn danach ein Poll-Zyklus läuft, dann wird sein noch vorhandener Preview-Container (egal ob laufend oder beendet) entfernt und sein Slot freigegeben — nicht erst beim nächsten Mal, dass das Repo wieder verbunden wird.
- [ ] AK-2: Angenommen eine Preview crasht nach dem Neustart mehrfach in Folge mit demselben `sha` (z. B. 3 Versuche), wenn der nächste Poll-Zyklus läuft, dann startet die Factory sie nicht erneut, sondern markiert sie als dauerhaft fehlgeschlagen (z. B. Status im Log, optional ein Kommentar auf dem PR) und gibt den Slot für andere Issues frei.
- [ ] AK-3: Angenommen eine als fehlgeschlagen markierte Preview, wenn sich ihr `sha` ändert (neuer Push auf den PR-Branch), dann versucht die Factory sie wieder neu zu starten (frischer Versuchszähler).
- [ ] AK-4: `usedSlots` berücksichtigt nach AK-1/AK-2 nur noch Container, die tatsächlich einen Slot beanspruchen sollten — kein stiller Dauerverbrauch durch Leichen oder Crash-Loops.

## Edge Cases
- EC-1: Zwei Repos werden gleichzeitig entfernt → beide ihre Previews werden im selben Zyklus aufgeräumt, keine Race zwischen den beiden.
- EC-2: Eine Preview crasht einmal, läuft beim zweiten Versuch aber durch → zählt nicht als "dauerhaft fehlgeschlagen" (Zähler muss aufeinanderfolgende Fehlversuche mit gleichem `sha` zählen, kein kumulativer Zähler über alle Stände hinweg).

## Technische Anforderungen (optional)
- Betroffen: `runner/main.ts`, `syncPreviews()` (aktuell iteriert nur über `cfg.repos`, nicht über alle per Label gefundenen Preview-Container) und `listPreviews()`/`usedSlots`-Berechnung.
- Gefunden am 2026-12-10, Lenovo (`op-ai-lab`): `sf-preview-bpmspaceug-bpm-factory-test-1` blockierte seit der Entfernung von `bpm-factory-test` aus `repos` dauerhaft Slot 1 (Container `Exited`, nie entfernt); `ico-exam-feedback#54`/`#55` liefen in einen Crash-Loop (fehlender Python-Stack im Zielrepo, separates Thema), blockierten dabei aber unbegrenzt zwei weitere Slots, sodass `bpm-slider-manager#14`, `bpm-software-factory#11` und `ico-exam-feedback#59` keinen Slot bekamen. Sofortmaßnahme auf dem Host: `preview.max` von 3 auf 6 erhöht, das verschiebt das Problem nur, löst es nicht.

## Product Decisions
- Fix gehört in die Factory selbst, nicht als Workaround in einem einzelnen Repo — eine zweite Factory-Instanz auf einer anderen Maschine hätte denselben Bug (2026-12-10, Nutzerentscheidung).
