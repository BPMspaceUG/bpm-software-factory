# SF-13: Sidecar-Tailnet-Hostname an bpm-Konvention anpassen

**Status:** Planned
**Erstellt:** 2026-12-16

## Abhängigkeiten
- Keine im Code. Außerhalb des Repos (nicht Teil dieses Tickets, siehe Offene Fragen): `bpm-taildash` könnte den alten Namen fest referenzieren, und das alte Tailnet-Gerät muss manuell aufgeräumt werden.

## User Stories
- Als Betreiber möchte ich, dass der Statusseiten-Sidecar im Tailnet denselben Namensraum benutzt wie das Repo (`bpm-software-factory`) und die anderen `bpm-*`-Sidecars, damit die Namenskonvention der Org durchgängig ist und der Dienst im Tailnet eindeutig als BPMspace-Dienst erkennbar ist.

## Außerhalb des Umfangs
- Umbenennung von `SIDECAR_NAME` (Docker-Containername `sf-status-ts`) — folgt bereits der `sf-*`-Konvention wie `sf-caddy`, bleibt unverändert.
- Jede Änderung an `bpm-taildash` selbst (separates Repo, nicht Teil dieser Factory-Instanz).
- Entfernen des alten, dann verwaisten Tailnet-Geräteeintrags `software-factory` aus der Tailscale-Admin-Konsole — das ist ein manueller Schritt außerhalb von Code/Git.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen der Sidecar-Container startet frisch (kein vorhandener Tailscale-State), wenn er sich im Tailnet anmeldet, dann lautet sein Hostname `bpm-software-factory` statt `software-factory`.
- [ ] AK-2: Angenommen der Sidecar ist unter dem neuen Hostnamen erreichbar, wenn man `http://bpm-software-factory.<tailnet>.ts.net/` aufruft, dann zeigt er wie bisher die Job-Statusseite (gleicher Inhalt, nur neuer Name).
- [ ] AK-3: Angenommen das Repo wird nach dem alten Default-Hostnamen durchsucht, wenn man `"software-factory"` als Tailnet-Hostname-Wert sucht (Code, README, Kommentare — nicht der Repo-Name selbst und nicht `sf-status-ts`), dann taucht er nirgends mehr als aktiver Default auf.

## Edge Cases
- EC-1: Ein bereits laufender Sidecar-Container hat einen bestehenden Tailscale-State (`/var/lib/tailscale`, `TS_AUTH_ONCE=true`) unter dem alten Namen. Die Umstellung muss den State zurücksetzen bzw. den Container neu joinen lassen, sonst bleibt der alte Hostname bestehen, bis der State manuell gelöscht wird.
- EC-2: Nach dem Rename existiert im Tailnet kurzzeitig sowohl der alte Eintrag `software-factory` (wird `offline`) als auch der neue `bpm-software-factory`. Das ist erwartet und kein Bug; der alte Eintrag wird nicht automatisch gelöscht.

## Technische Anforderungen (optional)
- Betrifft `runner/sidecar.ts`: Konstante `DEFAULT_STATUS_HOST` (aktuell `"software-factory"`) → `"bpm-software-factory"`.
- Bestehender Unit-Test `runner/sidecar.test.ts` ggf. anpassen, falls er den alten Hostnamen als Erwartungswert hart codiert.

## Offene Fragen
- [ ] Referenziert `bpm-taildash` (separates Repo) den Gerätenamen `software-factory` fest, oder liest es die Geräteliste dynamisch aus der Tailscale-API? Falls fest codiert, braucht es dort ein eigenes Ticket.
- [ ] Soll der alte Tailnet-Eintrag `software-factory` nach dem Umstieg manuell aus der Tailscale-Admin-Konsole entfernt werden? (Vorschlag: ja, Robert macht das einmalig von Hand, kein Automatisierungsbedarf für ein Einmal-Aufräumen.)

## Product Decisions
- _Umbenennung angestoßen, weil der Hostname seit dem Repo-Rename (`BPMspaceUG/software-factory` → `BPMspaceUG/bpm-software-factory`, 2026-12-05) nicht mehr zur `bpm-`-Namenskonvention der Org passt._ (2026-12-16)
