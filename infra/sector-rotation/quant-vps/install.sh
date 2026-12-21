#!/usr/bin/env bash
# Installs the sector rotation collection on QuantVPS (research only: public daily bars, stored
# points, alert lines; no broker, order or deployment calls). See docs/vertex-rebuild/sector-rotation.md.
#
# Run it on the rig from a clean checkout of the commit to deploy (dependencies installed):
#   infra/sector-rotation/quant-vps/install.sh                 build, copy and install on QuantVPS
#   infra/sector-rotation/quant-vps/install.sh --build-only DIR build the files into DIR only (no ssh)
#
# Environment:
#   VERTEX_SECTOR_ROTATION_SSH          remote command prefix (default: ssh to the `quantvps` alias)
#   VERTEX_SECTOR_ROTATION_ALLOW_DIRTY  1 = allow uncommitted changes (SOURCE_SHA gets "-dirty")
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
unit=vertex-sector-rotation
entry=scripts/vertex-sector-rotation-tick.ts
bundle=vertex-sector-rotation-tick.mjs
env_prefix=VERTEX_SECTOR_ROTATION
dropins=sector-rotation-legacy

# shellcheck source=infra/quant-vps/lib/install-node-collector.sh
source "$(git -C "$here" rev-parse --show-toplevel)/infra/quant-vps/lib/install-node-collector.sh"
