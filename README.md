# Software Factory

Eine Software Factory mit Claude Code, die rund um die Uhr auf deinem eigenen Server läuft.

Optional: Matt Pocock's workflow, see [docs/pocock-workflow.md](docs/pocock-workflow.md) (conversion active in this fork).

> 🖥️ **Server:** Die Factory läuft auf einem Linux-VPS. Getestet ist sie auf dem **Hostinger KVM 2** (2 CPU-Kerne, 8 GB RAM) mit der Vorlage „Ubuntu 24.04 mit Claude Code“.
> Server holen: **[hostinger.com/alexclaude](https://hostinger.com/alexclaude)**. Mit dem Code **`ALEXCLAUDE`** sparst du zusätzlich 10 %.
> Einrichtung Schritt für Schritt: **[docs/hostinger-vps-setup.md](docs/hostinger-vps-setup.md)**
>
> _Affiliate-Link: Wenn du darüber kaufst, bekomme ich eine Provision. Für dich ändert sich am Preis nichts, mit dem Code wird es günstiger._

**Du entscheidest, was gebaut wird. Die Factory baut es.**

1. Du schreibst lokal mit Claude Code die Spec (`/write-spec`), prüfst sie und pushst sie.
2. Du übergibst sie mit `/to-factory` an die Factory. Das legt ein GitHub Issue mit Label `factory` an, das auf die Spec zeigt.
3. Ein Agent auf deinem Server prüft die Spec und schreibt Testszenarien. Ein zweiter Agent entwickelt: Architektur, Umsetzung, Tests, Pull Request mit Belegen (Checks, Screenshots, getroffene Annahmen). Ein dritter, unabhängiger Agent nimmt das Ergebnis mit den Testszenarien ab, die der Entwickler nie gesehen hat. Ist etwas unklar, fragt die Factory im Issue nach und macht weiter, sobald du antwortest.
4. Du prüfst den Pull Request und mergst. **Gemergt wird immer von dir.**

Bugs gehen auch ohne Spec: Issue mit Label `factory` anlegen und beschreiben, was falsch ist und was du erwartest.

**Status auf dem Board:** Neu → In Prüfung → Rückfrage / Abgelehnt → Freigegeben → In Arbeit (Architektur · Umsetzung · Tests) → Abnahme → Review → Fertig, bei technischen Fehlern Fehlgeschlagen. Prüfung, Entwicklung und Abnahme sind getrennte Läufe in eigenen Containern: Neue Issues werden sofort geprüft, entwickelt wird, sobald ein Platz frei ist.

> 🚧 Erste Version, in aktiver Entwicklung.

> 🧩 **Optional: Matt Pococks Workflow.** Die Factory lässt sich mit einem Prompt auf den Entwicklungsworkflow und die Skills von [Matt Pocock](https://github.com/mattpocock/skills) umbauen (`/grill-with-docs` → `/to-spec` lokal, Tickets, Umsetzung und Review auf dem Server). Anleitung: **[docs/pocock-workflow.md](docs/pocock-workflow.md)**

## So funktioniert es

```
GitHub Issue (Label "factory")
        │
        ▼
Runner auf deinem Server ── prüft jede Minute die Issues
        │
        ▼
Eigener Docker-Container pro Issue
  └─ Claude Code + Playbook + Workflow-Skills
       Triage → Analyse → Umsetzung → Prüfung → Pull Request
        │
        ├─ unklar?  → Frage als Kommentar im Issue, wartet auf dich
        └─ fertig?  → Pull Request mit Checks + Screenshots
                          │
                          ▼
                    Du reviewst und mergst
```

- **Runner** (`runner/`): kleiner Dienst auf dem Server. Holt Issues, startet Container, setzt Labels und Board-Status. Schreibt selbst keinen Code.
- **Job-Image** (`image/`): Claude Code, GitHub CLI, git, Node und Chromium (für Tests und Screenshots).
- **Playbook** (`playbooks/factory.md`): die festen Regeln für jeden Lauf. Stages melden, bei Unklarheit fragen statt raten, Pflicht-Checks, nie selbst mergen.
- **Workflow** (`workflows/starter-kit/`): wie entwickelt wird. Standard ist der Workflow aus dem [AI Coding Starter Kit](https://github.com/AlexPEClub/ai-coding-starter-kit): `architecture → build → qa` auf Basis deiner Spec, mit getrennten Dateien pro Feature (`spec.md`, `design.md`, `qa-report.md`). Austauschbar, siehe [workflow.md](workflows/starter-kit/workflow.md).
- **Stack-Packs** (`workflows/starter-kit/stacks/`): Regeln für einen bestimmten Stack (z. B. `nextjs`, `supabase`). Welche gelten, steht in `docs/stack.md` des Projekts. Die Factory ist stack-unabhängig.
- **Lokale Skills** (`local-skills/`): `init` (Projekt aufsetzen inkl. Stack), `write-spec` (Spec im Interview erarbeiten), `to-factory` (an die Factory übergeben). Einmal pro Rechner installieren: `./scripts/install-local-skills.sh`.
- **Projekt-Vorlage**: [factory-template](https://github.com/AlexPEClub/factory-template), stack-unabhängig. Neues Projekt: `./scripts/new-project.sh mein-projekt`.

## Voraussetzungen

- Ein Linux-Server mit Ubuntu 24.04, mindestens 2 vCPU und 8 GB RAM
- Ein Claude-Abo (Pro, Max, Team oder Enterprise) **oder** ein Anthropic-API-Key
- Ein GitHub-Account

## Schnellstart

```bash
git clone https://github.com/AlexPEClub/software-factory.git /opt/software-factory
cd /opt/software-factory
./setup.sh
```

Danach:
1. **Claude-Login:** auf deinem Rechner `claude setup-token` ausführen und den Token als `CLAUDE_CODE_OAUTH_TOKEN=...` in `/etc/software-factory/secrets.env` eintragen
2. **GitHub-Login** auf dem Server: `gh auth login -s project`
3. **Factory starten:** `systemctl restart software-factory`
4. **Auf deinem Rechner:** Voraussetzung: `tailnetHost` ist in `/etc/software-factory/config.json` auf dem Server gesetzt (`setup.sh` füllt es aus Tailscale, sonst von Hand eintragen). Dann `./scripts/install-local-skills.sh`, dann `FACTORY_SERVER=root@DEINE-IP ./scripts/new-project.sh mein-projekt`. Legt das Repo aus der Vorlage an und bindet es samt Labels und Kanban-Board an die Factory an. Ein bestehendes Repo bindest du stattdessen auf dem Server mit `./scripts/add-repo.sh dein-name/dein-repo` an. Dabei legt das Skript im Repo `.factory/owner.json` mit dem Hostnamen des Servers an (`tailnetHost` aus der Config); gehört das Repo laut dieser Datei schon einer anderen Factory-Instanz, bricht es ab, ohne etwas zu ändern (was dann zu tun ist: [Anleitung, Schritt 8](docs/hostinger-vps-setup.md#bestehendes-repo)).
5. Im Projekt: Briefing in `docs/briefing.md` → `/init` → pro Feature `/write-spec` → `/to-factory`

Die ausführliche Schritt-für-Schritt-Anleitung (inkl. Server bei Hostinger): [docs/hostinger-vps-setup.md](docs/hostinger-vps-setup.md).

## Statusseite

Der Runner zeigt auf dem Server unter `http://127.0.0.1:3900/` eine Statusseite ohne Login: alle gerade laufenden Factory-Jobs (Repo, Issue, Phase, Modus, Laufzeit) und einen Link zum Board (falls `project` gesetzt ist). Die Seite lädt sich alle 10 Sekunden neu. Vorschauen, Caddy und der Verbesserungs-Lauf erscheinen dort nicht. Antwortet Docker nicht, bleibt der letzte Stand mit einem Hinweis stehen.

Der Port kommt aus `statusPort` in der Config (Standard `3900`, nicht im Bereich der Vorschau-Ports `4000+Slot`). Der Server ist nur an `127.0.0.1` gebunden, von außen also nicht erreichbar. Von deinem Rechner aus z. B. per SSH-Tunnel: `ssh -L 3900:127.0.0.1:3900 root@DEINE-IP`. Ist der Port belegt, schreibt der Runner `status:error` ins Log und arbeitet ohne Statusseite weiter.

### Runner-Health-Check (`/runner.json`)

Unter `http://127.0.0.1:3900/runner.json` meldet der Statusserver den Zustand des self-hosted GitHub Actions Runners maschinenlesbar (für taildash): immer HTTP 200, `content-type: application/json`, `cache-control: no-store`. Alle anderen Pfade liefern weiter die Statusseite. Der Runner steht optional in der Config:

```json
"selfHostedRunner": { "org": "International-Certification-Org", "name": "ico-runner-1" }
```

Mögliche Zustände im Feld `state`:

| `state` | Bedeutung | weitere Felder |
|---|---|---|
| `not-configured` | kein `selfHostedRunner` in der Config | – |
| `online` | Runner ist bei GitHub verbunden | `busy` (true = führt gerade einen Job aus), `name`, `org`, `checkedAt` |
| `offline` | Runner ist registriert, aber nicht verbunden | `busy`, `name`, `org`, `checkedAt` |
| `unknown` | Abfrage fehlgeschlagen (Fehler, Zeitlimit 10 s, HTTP 403, Runner nicht gefunden, unbrauchbare Antwort) | `reason` (kurz, ohne Token), `name`, `org`, `checkedAt` |

Der Runner fragt dafür `GET /orgs/{org}/actions/runners` über `gh` mit dem Token des Hosts (braucht Lesezugriff auf die Org-Runner, sonst `unknown` mit HTTP 403). Das Ergebnis wird 30 Sekunden zwischengespeichert, häufige Abfragen treffen die GitHub-API also nicht jedes Mal.

### Statusseite im Tailnet

Steht ein Tailscale-Auth-Key als `TS_AUTHKEY=tskey-auth-...` in `/etc/software-factory/secrets.env`, startet der Runner den Container `sf-status-ts` (Image `tailscale/tailscale`). Er meldet sich als eigener Node mit dem Hostnamen aus `statusHost` im Tailnet an. Die Statusseite ist dann ohne Login unter `http://<statusHost>.<tailnet>.ts.net/` erreichbar (MagicDNS muss im Tailnet an sein), aber nur im Tailnet, ohne Funnel. Ohne `TS_AUTHKEY` schreibt der Runner `status:tailscale-skipped` ins Log und arbeitet normal weiter.

> **Pflicht:** `statusHost` muss im Tailnet **eindeutig** sein. Der Standard `bpm-software-factory` gilt nur für den Einzelbetrieb. Jede weitere Factory-Instanz braucht einen eigenen Wert, z. B. `bpm-software-factory-2`.

- Der Key wird nur für den ersten Join gebraucht. Der Zustand des Nodes liegt im Volume `sf-status-ts-state` und überlebt Neustarts. Ein Einmal-Key reicht, am besten mit Tag und ohne Ablauf des Nodes.
- Der Sidecar nutzt Userspace-Tailscale im Host-Netz: Er erreicht so `127.0.0.1:<statusPort>`, legt aber kein Netz-Interface an, ändert weder Routen noch DNS und nimmt einen zufälligen UDP-Port. Ein schon laufendes `tailscaled` auf dem Server bleibt unberührt. Port 80 gibt es nur im Tailnet, nicht am Server.
- Port 80 im Tailnet wird per `TS_SERVE_CONFIG` (`/etc/software-factory/status-serve.json`, vom Runner erzeugt) an den Statusserver weitergeleitet. Kein Docker-Socket, kein Label `software-factory=1`, der Sidecar erscheint also nicht in der Jobliste.
- Ändern sich `statusHost` oder `statusPort`, setzt der Runner den Container neu auf. Ein neuer `statusHost` wird beim Start per `tailscale set --hostname` übernommen, der Node bleibt derselbe.

**Umstieg vom alten Standard `software-factory`:** Nach dem Update setzt der Runner einen bestehenden Sidecar ohne eigenen `statusHost` neu auf, und der Node übernimmt `bpm-software-factory` per `tailscale set --hostname`. Den Zustand im Volume `sf-status-ts-state` musst du dafür nicht löschen.
- Steht in `/etc/software-factory/config.json` noch ausdrücklich `"statusHost": "software-factory"` (z. B. aus der alten Beispiel-Config), bleibt der alte Name. Eintrag entfernen oder auf `bpm-software-factory` ändern, dann `systemctl restart software-factory`.
- Bleibt im Tailnet ein Eintrag `software-factory` offline stehen (z. B. weil der Sidecar mit frischem State neu gejoint ist), ist das erwartet. Er wird nicht automatisch gelöscht; entferne ihn einmalig von Hand in der Tailscale-Admin-Konsole.

## Vorschau unter eigenem Tailnet-Namen

Ist `preview` in der Config gesetzt, startet der Runner pro offenem Factory-PR eine Vorschau. Mit `TS_AUTHKEY` in `/etc/software-factory/secrets.env` und gesetztem `tailnetHost` bekommt jede Vorschau zusätzlich einen eigenen Tailscale-Node (Container `sf_preview_ts_<owner>-<repo>-<issue>`, mit Unterstrichen, damit er nie mit einem Vorschau-Container `sf-preview-…` kollidiert; Userspace wie beim Status-Sidecar, ohne Funnel). Der Vorschau-Kommentar im PR nennt dann nur `http://<name>.<tailnet>.ts.net`, ohne IP und ohne Port.

**Namenskonvention:** `<repo-name>-<issue>-dev`, z. B. `bpm-taildash-115-dev` für Issue 115 in `BPMspaceUG/bpm-taildash`. Nur der Repo-Name zählt (ohne Owner), in Kleinbuchstaben; alles außer `a-z` und `0-9` wird zu einem `-`. Der Name ist ein gültiges DNS-Label mit höchstens 63 Zeichen: Ist er zu lang, wird nur der Repo-Teil gekürzt, `-<issue>-dev` bleibt immer erhalten. Weil der Owner nicht zählt, kollidieren zwei konfigurierte Repos mit gleichem Namen bei verschiedenen Ownern (z. B. `a/shop` und `b/shop`, gleiches Issue): Tailscale hängt dann beim zweiten Node `-1` an, dessen Link im Kommentar stimmt nicht. Das Tailnet-Suffix ist alles nach dem ersten Punkt von `tailnetHost` (aus `factory-1.tail1234.ts.net` wird `tail1234.ts.net`).

**Voraussetzungen:**
- `TS_AUTHKEY` muss ein **mehrfach verwendbarer** (reusable) Auth-Key sein: Jede neue Vorschau meldet sich damit als eigener Node an. Ein Einmal-Key reicht hier nicht (für die Statusseite allein schon).
- MagicDNS muss im Tailnet an sein, sonst löst `<name>.<tailnet>.ts.net` nicht auf.
- `tailnetHost` in `/etc/software-factory/config.json` ist gesetzt (`setup.sh` füllt es aus Tailscale).

**Ablauf:** Port 80 im Tailnet leitet auf einen nur lokalen Caddy-Port der Vorschau (`127.0.0.1:4500+Slot`, reines HTTP). Ein gesetztes Vorschau-Passwort greift dort genauso. Wird die Vorschau entfernt (PR gemergt oder geschlossen, neuer Stand, Absturz, Repo nicht mehr konfiguriert), meldet der Runner zuerst den Node aus dem Tailnet ab (`tailscale logout`) und löscht dann Node-Container und State-Volume `sf_preview_ts_<owner>-<repo>-<issue>-state`. **Nach Merge oder Schließen des PRs verschwindet der Vorschau-Node also aus dem Tailnet**, es bleibt kein Offline-Gerät stehen, und der Name ist beim nächsten Start wieder ohne Suffix (`-1`) frei; auch ein neuer Stand bekommt so wieder denselben Namen. Gibt es keinen Node-Container (Fallback-Modus), versucht der Runner auch kein Abmelden. Fehler beim Löschen des Volumes (außer „gibt es nicht“) loggt er als `preview:tailnet-volume-failed`. Schlägt das Abmelden fehl (z. B. Node-Container schon gestoppt), räumt der Runner trotzdem auf und loggt `preview:tailnet-logout-failed`; einen dann übrig gebliebenen Offline-Eintrag entfernst du einmalig in der Tailscale-Admin-Konsole. Verwaiste Vorschau-Nodes (keine Vorschau mit gleichem Repo und Issue mehr, z. B. nach Runner-Neustart, Absturz oder wenn das Repo nicht mehr konfiguriert ist) räumt der Runner im nächsten Zyklus genauso weg (`preview:tailnet-orphan-removed`). Der Status-Sidecar `sf-status-ts` ist davon nie betroffen. Labels am Node: `sf.preview-ts=1`, `sf.repo`, `sf.issue`, `sf.tailnet-host` (kein `software-factory=1`, er erscheint also nicht auf der Statusseite).

**Node später gestartet:** Läuft eine Vorschau ohne Node (Start schlug fehl oder der Tailnet-Modus wurde erst später eingeschaltet), startet der Runner den Node im nächsten Zyklus. Steht im Vorschau-Kommentar des PRs dann noch der alte IP/Port-Link, bearbeitet er diesen Kommentar auf `http://<name>.<tailnet>.ts.net` (Hinweis aufs Entfernen bleibt) und loggt `preview:notice-updated`.

**Fallback:** Ohne `TS_AUTHKEY` oder ohne verwertbares `tailnetHost` (fehlt, leer, `AUTO` oder ohne Punkt) bleibt alles wie bisher: Link aus `preview.host` bzw. `preview.domain` mit Port (`http://<host>:4000+Slot` bzw. `https://<domain>:4000+Slot`). Der Runner schreibt dann einmalig `preview:tailnet-skipped` mit dem Grund ins Log.

## Messen und verbessern

Jeder Lauf wird mit Dauer, Schritten und Ergebnis in `/var/lib/software-factory/metrics.jsonl` festgehalten. Auswertung auf dem Server:

```bash
factory-stats            # alles
factory-stats --tage 7   # letzte Woche
```

Weil jede Aufgabe denselben Ablauf durchläuft, siehst du so, ob eine Änderung am Playbook, an den Skills oder am Modell etwas bringt: Laufzeit pro Aufgabe, Anteil Rückfragen, wie oft die Abnahme beim ersten Mal besteht.

## Das Ziel-Repo

Die Factory liest `.factory/setup.json` im Ziel-Repo:

```json
{
  "install": "npm ci",
  "dev": "npm run dev -- -p $PORT",
  "checks": {
    "lint": "npm run lint",
    "typecheck": "npx tsc --noEmit",
    "test": "npm test",
    "build": "npm run build"
  }
}
```

`/init` legt sie passend zum Stack an. Braucht dein Stack eine andere Laufzeit als Node oder Python, ergänzt `/init` eine `.factory/Dockerfile`, die auf dem Factory-Image aufbaut.

## Versionsmarker

In jedem Pull Request der Factory endet die Nachricht mindestens eines Commits mit einem Versionsmarker. Beim Merge erhöht der Release-Workflow des Projekts (Skill `c-bpm-sk-release-version`) danach die Version `X.Y.Z`:

| Marker | Art der Änderung | erhöht |
|---|---|---|
| `#major` | inkompatible Änderung | `X` |
| `#minor` | neues Verhalten | `Y` |
| `#patch` | Fix | `Z` |

**Selbst bestimmen:** Schreib eine eigene Zeile ins Issue oder in einen Kommentar, mit oder ohne Backticks:

```
Marker: `#minor`
```

Sie gewinnt über die Art der Änderung. Ein Kommentar schlägt den Issue-Text, der letzte gilt; es zählen nur Kommentare von Personen, auf die die Factory hört (`allowedUsers`). Erklärt ein Issue mehrere Marker nur oder widersprechen sich die Zeilen, ist nichts gewählt.

**So setzt ihn die Factory:** Vor dem letzten `factory-verify` ruft der Agent `factory-version-marker` auf. Fehlt der passende Marker am Ende eines Commits, kommt ein leerer Commit dazu, ohne umgeschriebene Historie und ohne Force-Push. Braucht eine spätere Nacharbeit einen höheren Marker, kommt noch einer dazu. Ein Versions-Tag setzt die Factory nie.

**Andere Marker nur in Backticks:** Der Release-Workflow nimmt den höchsten Marker irgendwo in allen Commit-Nachrichten. Auch der PR-Titel zählt, wenn der Merge ihn in die Nachricht übernimmt. Achte darauf, wenn du den PR-Titel oder die Merge-Nachricht änderst.

**Squash im Ziel-Repo:** Ein Merge-Commit behält die Commits des Branches. Ein Squash behält ihre Nachrichten nur, wenn das Repo so eingestellt ist (`squash_merge_commit_message` = `COMMIT_MESSAGES`), sonst geht der Marker verloren und die Änderung zählt als `#patch`. Prüfen und setzen:

```bash
gh api repos/OWNER/REPO --jq .squash_merge_commit_message
gh api -X PATCH repos/OWNER/REPO -f squash_merge_commit_title=COMMIT_OR_PR_TITLE -f squash_merge_commit_message=COMMIT_MESSAGES
```

## Claude-Abo: was ist erlaubt?

Die Factory startet die **unveränderte, offizielle Claude Code CLI** auf deinem eigenen Server. Angemeldet wird mit deinem eigenen Abo über `claude setup-token`, den Weg, den Anthropic für Skripte und CI dokumentiert ([Authentication](https://code.claude.com/docs/en/authentication)). Das Repo speichert oder teilt keine fremden Logins.

- Abo-Limits gelten für die Factory und deine normale Claude-Nutzung zusammen. Starte mit `maxParallel: 1–2`.
- Für Teams oder wenn du die Factory als Dienst für andere betreibst: `ANTHROPIC_API_KEY` verwenden ([Legal and Compliance](https://code.claude.com/docs/en/legal-and-compliance)).
- Stand: November 2026. Anthropic kann die Regeln ändern, prüf die verlinkte Doku.

## Self-hosted Runner für International-Certification-Org-Repos

Repos der Organisation `International-Certification-Org` können ihre GitHub-Actions-Jobs auf einem self-hosted Runner auf dem Factory-Rechner laufen lassen statt auf GitHub-gehosteten Runnern. Voraussetzung ist die Installation und Registrierung des Runners in [BPMspaceUG/bpm-lenovo-ai-lab#16](https://github.com/BPMspaceUG/bpm-lenovo-ai-lab/issues/16). Das erste Repo stellt [International-Certification-Org/ico-platform#543](https://github.com/International-Certification-Org/ico-platform/issues/543) um. `BPMspaceUG`-Repos gehören noch nicht dazu.

**Umstellen:** Im Workflow `runs-on` auf die Label-Liste des Runners setzen:

```yaml
jobs:
  test:
    runs-on: [self-hosted, linux, x64, ico]
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm test
```

`self-hosted`, `linux` und `x64` vergibt GitHub automatisch. Das eigene Label `ico` ist eine Annahme dieser Doku. Das tatsächliche Label wird bei der Registrierung in bpm-lenovo-ai-lab#16 festgelegt. Weicht es ab, gilt das dort eingetragene.

**Runner offline:** Ist der Runner oder der Rechner offline, bleibt der Job auf GitHub-Seite in der Warteschlange, bis der Runner wieder da ist. Es gibt keinen automatischen Rückfall auf GitHub-gehostete Runner. Das ist so gewollt: Ein Rückfall würde genau die Abrechnungskosten wieder erzeugen, die der Runner vermeiden soll.

**Harte Regel: nur private Repos.** Nur private Repos dürfen auf den self-hosted Runner umgestellt werden. Keine öffentlichen Repos, keine Jobs aus Fork-PRs. Grund: Ein Workflow-Job führt beliebigen Code aus dem Repo bzw. dem PR auf dem Factory-Rechner aus. Bei öffentlichen Repos oder Fork-PRs könnte jeder Fremde so Code auf dem Rechner starten und an dessen Daten und Netz kommen. Die Regel wird nicht technisch erzwungen. Wer umstellt, ist dafür verantwortlich, dass das Repo privat ist.

## Wartung

### Verwaiste Specs ohne Factory-Issue (`scripts/check-orphaned-specs.ts`)

Eine Spec in `features/` nützt nur, wenn ein `factory`-Issue sie umsetzt. Der Check meldet Specs, bei denen das vergessen wurde: offene Einträge in `features/INDEX.md` (Status nicht `Done`, `Closed …` oder `Merged into …`), die kein Issue mit Label `factory` nennt und deren `**Erstellt:**`-Datum in der `spec.md` älter als der Schwellwert ist.

- **Treffer-Regel:** Die ganze ID muss im Titel oder Body eines `factory`-Issues stehen (offen oder geschlossen). `SF-1` passt nicht auf `SF-14`. Erwähnungen in Kommentaren zählen nicht.
- Fehlt die `spec.md` oder ihre `**Erstellt:**`-Zeile, wird die Spec mit „Alter unbekannt“ gemeldet. Fehlt der Ordner aus INDEX.md, gibt es nur eine `Hinweis:`-Zeile, ohne Einfluss auf den Exit-Code.

```bash
node scripts/check-orphaned-specs.ts                       # Standard: 48 h
node scripts/check-orphaned-specs.ts --threshold-hours 0   # jede offene Spec ohne Issue, egal wie alt
```

Weitere Optionen: `--features-dir <pfad>` (anderer features-Ordner), `--repo <owner/name>` (Standard: GitHub-`origin`-Remote; ist keiner ermittelbar, bricht der Check mit Exit 2 ab). Liefert die Suche so viele Treffer wie ihr Limit (1000), bricht er ebenfalls mit Exit 2 ab, statt womöglich falsch „verwaist“ zu melden.

Exit-Code: `0` = nichts gefunden, `1` = mindestens eine verwaiste Spec, `2` = Fehler (`gh`, Aufruf, INDEX.md).

Der Check fragt GitHub live über `gh` ab (Login nötig) und steht deshalb bewusst nicht in `.factory/setup.json`. Seine Tests (`scripts/check-orphaned-specs.test.ts`) laufen mit einem `gh`-Stub offline und stehen dort.

## Sicherheit und Grenzen (Version 0.1)

- Jeder Lauf hat einen eigenen Container mit Speicher- und Prozesslimit. Standard: zwei Agent-Läufe gleichzeitig (`maxParallel: 2`), passend zu 8 GB RAM.
- CPU-Grenze pro Agent-Container mit `containerCpus` (z. B. `1.5`, entspricht `docker --cpus`). Ohne Angabe gilt keine CPU-Grenze (wie bisher), die Beispiel-Config setzt `1`. Läuft auf dem Rechner auch ein self-hosted GitHub Actions Runner, wähle die Werte so, dass `maxParallel × containerCpus` und `maxParallel × containerMemory` zusammen mit dem Bedarf eines CI-Jobs unter den CPUs und dem Speicher des Rechners bleiben (z. B. 4 CPUs, 8 GB: `maxParallel: 2`, `containerCpus: 1.5`, `containerMemory: "3g"` lässt 1 CPU und 2 GB für CI).
- Verify-Slots mit `maxParallelVerify`: So viele `factory-verify`-Läufe führen ihre Checks hostweit gleichzeitig aus, über alle Job-Container und Repos. Weitere Läufe warten und melden „Warte auf einen freien Verify-Slot (seit …)“. Nach 30 Minuten (`FACTORY_VERIFY_SLOT_TIMEOUT` im Container, Sekunden) gibt `factory-verify` mit Exit-Code 75 und der Meldung „Zeitlimit beim Warten auf einen Verify-Slot“ auf. Das ist kein roter Check, es wurde nichts geprüft. Standard ohne Angabe: ohne `containerCpus` ein Slot, sonst Kerne des Rechners geteilt durch `containerCpus` (abgerundet, mindestens 1). So wählst du den Wert zusammen mit `maxParallel` und `containerCpus`: `maxParallelVerify × containerCpus` sollte die Kerne nicht übersteigen (minus Reserve für CI). Werte über `maxParallel` bringen nichts, kleinere Werte lassen parallele Bauten ihre Tests nacheinander statt gegeneinander laufen (z. B. 8 Kerne, `maxParallel: 3`, keine CPU-Grenze: `maxParallelVerify: 1`). Die Slots sind flock-Sperren in `<dataDir>/verify-slots`, das in jeden Job-Container eingehängt wird. Stirbt ein Container mitten im Prüflauf, ist sein Slot sofort wieder frei. Ohne den Ordner (Aufruf von Hand, älterer Runner) prüft `factory-verify` ohne zu warten. Ungültige Werte werden mit Log-Eintrag ignoriert, dann gilt der Standard.
- Antworten und Änderungswünsche nimmt die Factory nur von dir an (plus `allowedUsers`). Fremde Kommentare sieht der Agent nicht.
- Ein Bau zählt nur, wenn `factory-verify` auf genau dem gepushten Commit grün ist und die Spec unverändert bleibt. Besteht die Abnahme nach zwei Runden nicht, landet der PR mit „Abnahme nicht bestanden“ bei dir, nie als bestanden.
- Vorschauen laufen ohne Zugangsdaten, mit Passwort und mit Domain über HTTPS.
- Die Agents arbeiten mit deinem GitHub-Login. Für mehr Trennung: eigener GitHub-Account für die Factory oder ein Fine-grained Token, der nur deine Factory-Repos erreicht.
- Getestet: Ubuntu 24.04 auf Hostinger KVM 2, Next.js-Projekte. Weitere Stacks sind vorgesehen, aber noch nicht erprobt.

Tests für den Runner: `node --test runner/main.test.ts runner/status.test.ts runner/sidecar.test.ts runner/verify-slots.test.ts image/verify-slots.test.ts image/verify-load-timeout.test.ts` (Node 22.6+, ohne GitHub und Docker).

## Lizenz

MIT
