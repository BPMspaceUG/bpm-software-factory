#!/usr/bin/env bash
# Bindet ein GitHub-Repo an die Factory an: prüft bzw. setzt den Repo-Besitz (.factory/owner.json), legt die Labels an, trägt das Repo in die Config ein
# und verknüpft es mit dem Board. Gibt es noch kein Board, wird eins angelegt.
#   ./scripts/add-repo.sh besitzer/repo
# Für jedes weitere Repo einfach erneut ausführen; alle Repos teilen sich ein Board.
set -euo pipefail
REPO="${1:?Aufruf: ./scripts/add-repo.sh besitzer/repo}"
CONF="${FACTORY_CONFIG:-/etc/software-factory/config.json}"

gh repo view "$REPO" --json name >/dev/null 2>&1 || { echo "Repo $REPO nicht gefunden oder kein Zugriff (gh auth status prüfen)."; exit 1; }

# Repo-Besitz: Ein Repo gehört genau einer Factory-Instanz. Die Marker-Datei .factory/owner.json
# im Standard-Branch des Repos nennt deren Hostnamen. Geprüft wird vor jeder Änderung.
MARKER=".factory/owner.json"
MY_HOST=""
if [ -f "$CONF" ]; then
  MY_HOST=$(jq -r '.tailnetHost // ""' "$CONF" 2>/dev/null) \
    || { echo "Config $CONF ist unlesbar (kein gültiges JSON). Bitte prüfen und korrigieren."; exit 1; }
fi
if [ -z "$MY_HOST" ] || [ "$MY_HOST" = "AUTO" ]; then
  echo "Eigener Hostname unbekannt: Bitte \"tailnetHost\" in $CONF setzen (z. B. mein-server.tailXXXX.ts.net, siehe 'tailscale status')."
  exit 1
fi
GH_ERR=$(mktemp)
trap 'rm -f "$GH_ERR"' EXIT
if MARKER_B64=$(gh api "repos/$REPO/contents/$MARKER" --jq .content 2>"$GH_ERR"); then
  OWNER_HOST=$(printf '%s' "$MARKER_B64" | base64 -d 2>/dev/null | jq -r '.host // ""' 2>/dev/null || true)
  if [ -z "$OWNER_HOST" ]; then
    echo "$MARKER in $REPO ist unlesbar oder enthält keinen \"host\". Bitte prüfen und korrigieren."; exit 1
  fi
  if [ "$OWNER_HOST" != "$MY_HOST" ]; then
    echo "Abbruch: $REPO gehört bereits der Factory-Instanz \"$OWNER_HOST\" (laut $MARKER)."
    echo "Entweder das Repo dort aus \"repos\" der Config entfernen und $MARKER löschen bzw. anpassen, oder das Repo dort anbinden."
    exit 1
  fi
  echo "Besitz bestätigt: $REPO gehört dieser Instanz ($MY_HOST)."
elif grep -q "HTTP 404" "$GH_ERR"; then
  CONTENT=$(jq -cn --arg h "$MY_HOST" '{host: $h}' | base64 -w0)
  if ! gh api -X PUT "repos/$REPO/contents/$MARKER" -f message="Factory: Repo-Besitz für $MY_HOST ($MARKER)" \
       -f content="$CONTENT" >/dev/null 2>"$GH_ERR"; then
    echo "Marker $MARKER konnte in $REPO nicht angelegt werden (Schreibrechte auf das Repo prüfen). Repo wurde nicht angebunden:"
    cat "$GH_ERR"; exit 1
  fi
  echo "Marker $MARKER angelegt: $REPO gehört jetzt dieser Instanz ($MY_HOST)."
else
  echo "Marker $MARKER in $REPO konnte nicht gelesen werden:"; cat "$GH_ERR"; exit 1
fi

label() { gh label create "$1" -R "$REPO" --color "$2" --description "$3" --force >/dev/null; echo "  ✓ $1"; }
echo "Labels in $REPO:"
label "factory"                "5319E7" "Die Software Factory soll dieses Issue bearbeiten"
label "factory:new"            "D4C5F9" "Factory: Neu, noch nicht geprüft"
label "factory:checking"       "BFD4F2" "Factory: prüft Spec bzw. Bug-Beschreibung"
label "factory:question"       "FBCA04" "Factory: Rückfrage, braucht eine Antwort von dir"
label "factory:rejected"       "B60205" "Factory: so nicht baubar, Spec überarbeiten"
label "factory:approved"       "8250DF" "Factory: freigegeben, wartet auf freien Platz"
label "factory:working"        "F9A03F" "Factory: in Arbeit (Architektur, Umsetzung, Tests)"
label "factory:accepting"      "1D76DB" "Factory: unabhängige Abnahme läuft"
label "factory:review"         "E99695" "Factory: PR bereit, du bist dran"
label "factory:done"           "0E8A16" "Factory: gemergt"
label "factory:failed"         "D93F0B" "Factory: technisch hängen geblieben"
# Labels aus der ersten Version entfernen
for old in queued triage investigating implementing verifying pr waiting; do gh label delete "factory:$old" -R "$REPO" --yes >/dev/null 2>&1 || true; done

if [ -f "$CONF" ]; then
  TMP=$(mktemp)
  jq --arg r "$REPO" '.repos = ((.repos // []) | map(select(. != "DEIN-GITHUB-NAME/dein-repo")) + [$r] | unique)' "$CONF" > "$TMP" && mv "$TMP" "$CONF"
  echo "In $CONF eingetragen."
fi

# Factory-Repo für den Verbesserungs-Lauf: deine eigene Kopie (Fork), aus der dieser Server installiert wurde
if [ -f "$CONF" ] && jq -e '.factoryRepo == "AUTO"' "$CONF" >/dev/null 2>&1; then
  ORIGIN=$(git -C "$(dirname "$0")/.." remote get-url origin 2>/dev/null | sed -E 's#^(git@github\.com:|https://github\.com/)##; s#\.git$##')
  ME=$(gh api user --jq .login)
  if [ -n "$ORIGIN" ] && [ "${ORIGIN%%/*}" = "$ME" ]; then FR="$ORIGIN"; else FR=""; fi
  TMP=$(mktemp)
  jq --arg r "$FR" '.factoryRepo = $r' "$CONF" > "$TMP" && mv "$TMP" "$CONF"
  if [ -n "$FR" ]; then echo "Verbesserungs-Vorschläge landen in $FR."
  else echo "Hinweis: Für Verbesserungs-Vorschläge brauchst du eine eigene Kopie der Factory (Fork), siehe Anleitung."; fi
fi

# Board: vorhandenes verknüpfen, sonst einmalig anlegen
NEW_BOARD=0
if [ -f "$CONF" ]; then
  if ! jq -e '(.project.number | type) == "number" and .project.owner != "DEIN-GITHUB-NAME"' "$CONF" >/dev/null 2>&1; then
    OWNER="${REPO%%/*}"
    echo "Noch kein Board eingetragen, lege eins an ($OWNER):"
    NR=$(gh project create --owner "$OWNER" --title "Software Factory" --format json --jq .number) \
      || { echo "Board konnte nicht angelegt werden. Fehlt die Berechtigung? → gh auth refresh -s project"; exit 1; }
    TMP=$(mktemp)
    jq --arg o "$OWNER" --argjson n "$NR" '.project = {owner: $o, number: $n}' "$CONF" > "$TMP" && mv "$TMP" "$CONF"
    echo "  ✓ Board $NR angelegt und in $CONF eingetragen"
    NEW_BOARD=1
  fi
  OWNER=$(jq -r '.project.owner' "$CONF"); NR=$(jq -r '.project.number' "$CONF")
  gh project link "$NR" --owner "$OWNER" --repo "$REPO" >/dev/null 2>&1 && echo "Mit Board $OWNER/$NR verknüpft." || true
  URL=$(gh project view "$NR" --owner "$OWNER" --format json --jq .url 2>/dev/null || true)
  [ -n "$URL" ] && echo "Board: $URL"
fi

# Neues Board: Runner neu starten, damit er die Spalten einrichtet
if [ "$NEW_BOARD" = 1 ] && systemctl is-active --quiet software-factory 2>/dev/null; then
  systemctl restart software-factory && echo "Runner neu gestartet, die Spalten erscheinen in wenigen Sekunden."
fi
echo "Fertig. Die Factory übernimmt Issues mit Label 'factory' in $REPO ab der nächsten Minute."
