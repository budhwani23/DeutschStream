#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 <CHROME_EXTENSION_ID>"
  echo "Find your extension ID at chrome://extensions (with Developer mode enabled)."
  exit 1
fi

EXT_ID="$1"
HOST_NAME="com.deutschstream.host"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_BIN="$(command -v node)"
LAUNCHER="$SCRIPT_DIR/host-launcher.sh"

cat > "$LAUNCHER" <<EOF
#!/usr/bin/env bash
exec "$NODE_BIN" "$SCRIPT_DIR/host.js" "\$@"
EOF
chmod +x "$LAUNCHER" "$SCRIPT_DIR/host.js"

TARGETS=(
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts"
  "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
)

for DIR in "${TARGETS[@]}"; do
  PARENT="$(dirname "$DIR")"
  if [ -d "$PARENT" ] || [ "$DIR" = "${TARGETS[0]}" ]; then
    mkdir -p "$DIR"
    cat > "$DIR/$HOST_NAME.json" <<EOF
{
  "name": "$HOST_NAME",
  "description": "DeutschStream Desktop <-> Chrome Vocab Sync Host",
  "path": "$LAUNCHER",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://$EXT_ID/"
  ]
}
EOF
    echo "Registered: $DIR/$HOST_NAME.json"
  fi
done

echo "Done! Reload DeutschStream in chrome://extensions to enable desktop vocab sync."
