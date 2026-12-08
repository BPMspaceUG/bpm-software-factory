# SF-3: Statusseite — nur Jobs, keine Infrastruktur

**Status:** Planned
**Erstellt:** 2026-12-08

## Abhängigkeiten
- SF-1 (Sidecar-Statusseite) — diese Spec präzisiert, was die Statusseite aus SF-1 als Zeile anzeigen darf.

## User Stories
- Als Betreiber möchte ich auf der Statusseite ausschließlich echte Factory-Jobs sehen, damit ich auf einen Blick weiß, was gerade bearbeitet wird, ohne Infrastruktur-Rauschen (Reverse-Proxy, Preview-Server) dazwischen.

## Außerhalb des Umfangs
- Die Task Factory selbst (gibt es noch nicht) — nur die Benennung soll so gewählt werden, dass eine spätere Erweiterung nicht wieder zu Vermischung führt.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen `sf-caddy` läuft (Reverse-Proxy-Infrastruktur), wenn ich die Statusseite aufrufe, dann taucht `sf-caddy` nicht in der Liste auf.
- [ ] AK-2: Angenommen ein Preview-Container läuft (`sf-preview-<org>-<repo>-<slot>`, dient nur dem menschlichen Review eines gebauten PRs), wenn ich die Statusseite aufrufe, dann taucht er nicht in der Job-Liste auf.
- [ ] AK-3: Angenommen ein echter Software-Factory-Job läuft (`sf-<org>-<repo>-<issue>`, check/build/accept einer Aufgabe), wenn ich die Statusseite aufrufe, dann taucht er mit Name, Image, Status und Laufzeit auf.
- [ ] AK-4: Angenommen es gibt später eine Task Factory mit eigenem Container-Präfix, wenn ihre Jobs laufen, dann lässt sich die Statusseite ohne Umbau um das zweite Präfix erweitern (z. B. über eine Liste erlaubter Präfixe, nicht über einen Ausschluss-Filter pro Einzelfall).

## Edge Cases
- EC-1: Ein neuer Infrastruktur-Container mit `sf-`-Prefix kommt dazu (z. B. ein zweiter Proxy) → muss explizit von Hand zur Ausschlussliste hinzugefügt werden, sonst taucht er fälschlich als Job auf. Deshalb Positivliste (erlaubte Job-Muster) statt Negativliste, wo möglich.

## Product Decisions
- Positivfilter statt Negativfilter: nur Namen, die auf ein echtes Job-Muster passen (`sf-<org>-<repo>-<issuenummer>`), zählen als Job; alles andere (auch unbekannte künftige Infrastruktur) wird stillschweigend nicht gezeigt, statt bei jedem neuen Infra-Container die Spec nachziehen zu müssen (2026-12-08).
