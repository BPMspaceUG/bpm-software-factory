#!/usr/bin/env bash
# Trägt den eigenen Tailnet-Hostnamen als tailnetHost in die Config ein, falls dort noch "AUTO" steht
# oder das Feld fehlt (ältere Configs bekommen es so beim nächsten setup.sh-Lauf).
# Quelle: Self.DNSName aus `tailscale status --json`, ohne Punkt am Ende.
# Ohne Tailscale (oder ohne Namen) wird das Feld leer gesetzt und ein Hinweis ausgegeben; kein Abbruch.
# Ein vorhandener Wert ungleich "AUTO" (auch "") wird nie überschrieben. Aufgerufen von setup.sh.
#   ./scripts/fill-tailnet-host.sh /etc/software-factory/config.json
set -euo pipefail
CONF="${1:?Aufruf: ./scripts/fill-tailnet-host.sh pfad/zur/config.json}"

jq -e '(has("tailnetHost") | not) or .tailnetHost == "AUTO"' "$CONF" >/dev/null 2>&1 || exit 0

# Nur die Namenssuche darf scheitern; Schreibfehler brechen ab (set -e).
NAME=$(tailscale status --json 2>/dev/null | jq -r '.Self.DNSName // ""' 2>/dev/null || true)
NAME="${NAME%.}"

TMP=$(mktemp)
jq --arg h "$NAME" '.tailnetHost = $h' "$CONF" > "$TMP"
mv "$TMP" "$CONF"
chmod 600 "$CONF"

if [ -n "$NAME" ]; then
  echo "  Tailnet-Hostname: $NAME (tailnetHost in $CONF)"
else
  echo "  Hinweis: Tailnet-Hostname nicht ermittelbar (Tailscale fehlt oder liefert keinen Namen)."
  echo "  Bitte tailnetHost in $CONF von Hand setzen (z. B. factory-1.tail1234.ts.net), bevor Repos verbunden werden."
fi
