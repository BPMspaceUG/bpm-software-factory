# SF-4: Preview-Ports ohne Login, wenn kein Passwort konfiguriert

**Status:** Planned
**Erstellt:** 2026-12-09

## Abhängigkeiten
- Keine

## User Stories
- Als Betreiber, der die Factory nur im Tailnet erreichbar macht (kein Funnel, keine öffentliche Exposition), möchte ich die Preview-Ports ohne Login öffnen können, weil die Tailnet-Zugehörigkeit bereits die Schranke ist und ein zusätzliches Basic-Auth-Passwort keinen Mehrwert bringt, aber bei jedem Preview-Wechsel neu gemerkt werden müsste.

## Außerhalb des Umfangs
- Öffentliche Exposition (Funnel) der Preview-Ports — bleibt weiterhin Passwort-pflichtig, nicht Teil dieser Spec.
- Login-Mechanismus selbst ändern (Basic Auth bleibt als Option bestehen) — es geht nur darum, ihn abschaltbar zu machen.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen `preview.password` ist in `config.json` leer oder fehlt, wenn die Factory einen Preview-Slot in die Caddyfile schreibt (`runner/main.ts`, aktuell Zeile ~513), dann enthält der generierte Block **kein** `basic_auth`.
- [ ] AK-2: Angenommen `preview.password` ist gesetzt, wenn die Factory einen Preview-Slot schreibt, dann bleibt das Verhalten unverändert (Basic Auth wie bisher).
- [ ] AK-3: Angenommen ein Preview-Slot wurde ohne Auth erzeugt, wenn ich den Preview-Link aus der Job-Historie oder dem PR-Kommentar öffne, dann lande ich direkt auf der App, ohne Login-Dialog.
- [ ] AK-4: Angenommen die Caddyfile wird neu geschrieben (z. B. weil ein neuer Slot dazukommt), wenn `preview.password` zwischenzeitlich geändert wurde (leer → gesetzt oder umgekehrt), dann übernimmt der nächste Schreibvorgang den neuen Zustand für alle Slots, nicht nur den neuen.

## Edge Cases
- EC-1: `preview.password` ist nur Leerstring `""` statt komplett fehlendem Feld → wird wie "nicht gesetzt" behandelt (kein Auth).
- EC-2: Umstieg von "mit Passwort" auf "ohne" bei bereits laufenden Preview-Containern → betrifft nur die Caddy-Konfiguration (Reverse-Proxy), kein Neubau der Preview-Container nötig.

## Technische Anforderungen (optional)
- Betroffen: `runner/main.ts`, Caddyfile-Generierung für Preview-Slots (`CADDYFILE`, Zeile ~506–530 laut aktuellem Stand).
- Hintergrund: Ein manueller Edit der generierten Caddyfile ist nicht von Dauer, weil die Factory sie bei jedem Preview-Wechsel überschreibt — die Änderung muss im Code passieren, nicht an der generierten Datei (2026-12-09, aus einem Nebenbefund beim Festplatten-Umzug des Docker-Datenverzeichnisses).

## Product Decisions
- Fix muss im Fork-Repo als Issue laufen, nicht als Handarbeit am Server — auch Nebenbefunde aus anderen Aufgaben werden so behandelt (2026-12-09).
