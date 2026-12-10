# SF-5: Repo-Besitz zwischen mehreren Factory-Instanzen

**Status:** Planned
**Erstellt:** 2026-12-10

## Abhängigkeiten
- Keine

## User Stories
- Als Betreiber, der mehrere Factory-Instanzen auf verschiedenen Maschinen betreiben will (gleicher Repo-Pool, aber jedes Repo nur bei genau einer Instanz), möchte ich beim Verbinden eines Repos sofort merken, wenn es schon einer anderen Instanz gehört, damit ich es nicht aus Versehen doppelt eintrage und zwei Instanzen gegeneinander an denselben Issues arbeiten.

## Außerhalb des Umfangs
- Ein zentrales Registry-Repo mit einer Liste aller Zuordnungen — bewusst verworfen, weil es eine zweite Quelle der Wahrheit wäre, die mit den echten `config.json`s der einzelnen Maschinen synchron gehalten werden müsste.
- Automatisches Umverteilen von Repos zwischen Instanzen — diese Spec erkennt nur den Konflikt, löst ihn nicht automatisch auf.

## Akzeptanzkriterien
- [ ] AK-1: Angenommen ein Repo trägt bereits `.factory/owner.json` mit einem anderen Tailnet-Hostnamen als dem der aktuellen Instanz, wenn `./scripts/add-repo.sh <repo>` läuft, dann bricht das Skript mit einer klaren Fehlermeldung ab (welcher Hostname ist bereits eingetragen) und trägt das Repo **nicht** in `config.json` ein.
- [ ] AK-2: Angenommen ein Repo wird zum ersten Mal verbunden (keine `.factory/owner.json` vorhanden), wenn `add-repo.sh` erfolgreich durchläuft, dann legt es `.factory/owner.json` mit dem Tailnet-Hostnamen der aktuellen Instanz im Zielrepo an (eigener Commit).
- [ ] AK-3: Angenommen `.factory/owner.json` enthält bereits den Hostnamen der aktuellen Instanz (z. B. erneuter Lauf nach einem Fehler), wenn `add-repo.sh` läuft, dann läuft es normal durch (idempotent, kein Fehler).
- [ ] AK-4: Angenommen ein Repo wurde vor dieser Änderung schon verbunden (kein Marker vorhanden, aber bereits in `config.json`), wenn `add-repo.sh` erneut für dieses Repo läuft, dann legt es den fehlenden Marker nachträglich an, ohne den bestehenden Eintrag zu stören.

## Edge Cases
- EC-1: Die aktuelle Instanz hat keinen Schreibzugriff auf das Zielrepo, um `.factory/owner.json` zu committen → klare Fehlermeldung statt stillem Fail, kein Eintrag in `config.json`.
- EC-2: Der eigene Tailnet-Hostname ist nicht ermittelbar (fehlt in der Config) → Abbruch mit Hinweis, was konfiguriert werden muss, bevor `add-repo.sh` läuft.

## Technische Anforderungen (optional)
- Der eigene Tailnet-Hostname muss aus der Config kommen, nicht erraten werden. Aktuell gibt es dafür kein Feld (`preview.host` ist eine IP, kein Tailnet-DNS-Name). Vorschlag: neues Feld in `config.json` (z. B. `tailnetHost`), das die Factory bei der Installation einmal setzt.
- Marker-Pfad `.factory/owner.json` folgt der bestehenden `.factory/`-Konvention (siehe `.factory/setup.json` in verbundenen Repos).

## Offene Fragen
- [ ] Wie der eigene Tailnet-Hostname in die Config kommt (manuell beim Setup, oder automatisch per `tailscale status --json` ermittelt).

## Product Decisions
- Marker-Datei im Zielrepo statt zentrales Registry: eine Quelle der Wahrheit direkt am Repo, kein zweites Verzeichnis, das aus dem Tracking laufen kann (2026-12-10, Nutzerentscheidung).
- Check läuft automatisch in `add-repo.sh` selbst, nicht als separater Skill/Hook, den man vergessen könnte aufzurufen (2026-12-10).
