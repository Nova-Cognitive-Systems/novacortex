#!/usr/bin/env bash
# ============================================
# NovaCortex: check the Unraid distribution artifacts
# ============================================
# docker-compose.yml is the source of truth for how the one container runs.
# The Community Apps template in templates/unraid/ describes the same
# container for the Unraid UI. This script fails when the two disagree, or
# when the image the template installs is not the one the release workflow
# publishes. Nothing is generated, so both modes only check.
#
# Usage:
#   ./scripts/sync-unraid-templates.sh            # report
#   ./scripts/sync-unraid-templates.sh --check    # same, used by CI
# ============================================

set -euo pipefail

cd "$(cd "$(dirname "$0")/.." && pwd)"

COMPOSE="docker-compose.yml"
TEMPLATE="templates/unraid/novacortex.xml"
PROFILE="ca_profile.xml"
RELEASE=".github/workflows/release.yml"
IMAGE="ghcr.io/nova-cognitive-systems/novacortex"

fail=0
note() { echo "  $*"; }
drift() { echo "DRIFT $*" >&2; fail=1; }

for f in "$COMPOSE" "$TEMPLATE" "$PROFILE" "$RELEASE"; do
  [ -f "$f" ] || { echo "DRIFT $f is missing" >&2; exit 1; }
done

# One container, so one template and no Compose file of its own.
templates=$(find templates/unraid -maxdepth 1 -name '*.xml' | sort | tr '\n' ' ')
if [ "$templates" = "$TEMPLATE " ]; then
  note "OK   one template: $TEMPLATE"
else
  drift "templates/unraid/ must hold exactly $TEMPLATE, found: ${templates:-none}"
fi
extra=$(find templates/unraid -maxdepth 1 \( -name '*compose*.yml' -o -name '*compose*.yaml' \) | sort | tr '\n' ' ')
[ -z "$extra" ] || drift "templates/unraid/ holds a Compose file: $extra"

services=$(awk '/^services:/{f=1;next} f&&/^[^ ]/{f=0} f&&/^  [A-Za-z0-9_-]+:/{sub(/:.*/,"",$1);print $1}' "$COMPOSE" | tr '\n' ' ')
if [ "$services" = "novacortex " ]; then
  note "OK   $COMPOSE has the one service novacortex"
else
  drift "$COMPOSE must have exactly the service novacortex, found: ${services:-none}"
fi

# The container port Compose publishes is the port field of the template.
port=$(sed -n 's/^ *- *"\{0,1\}[0-9]*:\([0-9]*\)"\{0,1\} *$/\1/p' "$COMPOSE" | head -1)
if [ -z "$port" ]; then
  drift "could not read the published port out of $COMPOSE"
elif grep -q "Target=\"${port}\"" "$TEMPLATE" && grep -q "<WebUI>http://\[IP\]:\[PORT:${port}\]/</WebUI>" "$TEMPLATE"; then
  note "OK   $TEMPLATE publishes container port $port"
else
  drift "$TEMPLATE does not publish container port $port (port field and WebUI link)"
fi

# The path Compose mounts the data volume at is the path field of the template.
mount=$(sed -n 's/^ *- *[A-Za-z0-9_-]*:\(\/[A-Za-z0-9_\/-]*\) *$/\1/p' "$COMPOSE" | head -1)
if [ -z "$mount" ]; then
  drift "could not read the data mount out of $COMPOSE"
elif grep -q "Target=\"${mount}\"" "$TEMPLATE"; then
  note "OK   $TEMPLATE mounts appdata at $mount"
else
  drift "$TEMPLATE has no path field for $mount"
fi

# The template installs the image the release workflow publishes.
if grep -q "<Repository>${IMAGE}:latest</Repository>" "$TEMPLATE"; then
  note "OK   $TEMPLATE installs ${IMAGE}:latest"
else
  drift "$TEMPLATE does not install ${IMAGE}:latest"
  note "     found: $(grep -o '<Repository>[^<]*</Repository>' "$TEMPLATE" || true)"
fi
if grep -q 'images: \${{ env.REGISTRY }}/\${{ env.OWNER }}/novacortex$' "$RELEASE" \
   && grep -q 'OWNER: nova-cognitive-systems$' "$RELEASE" \
   && grep -q 'type=raw,value=latest' "$RELEASE"; then
  note "OK   $RELEASE publishes ${IMAGE} with the tag latest"
else
  drift "$RELEASE does not publish ${IMAGE} with the tag latest"
fi
if grep -q "${IMAGE}\`" "$PROFILE"; then
  note "OK   $PROFILE names ${IMAGE}"
else
  drift "$PROFILE does not name ${IMAGE}"
fi

if [ "$fail" -ne 0 ]; then
  echo "" >&2
  echo "Unraid artifacts are out of sync with $COMPOSE or $RELEASE. Fix the lines above." >&2
  exit 1
fi

echo "Unraid artifacts are in sync."
