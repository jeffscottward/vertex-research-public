#!/usr/bin/env bash
# Installs the read-only margin alert check on QuantVPS (no broker, order or trading-unit calls).
# See docs/vertex-rebuild/margin-alert.md.
#
# Run on the rig from a clean checkout of the commit to deploy (dependencies installed):
#   infra/quant-vps/margin-alert/install.sh                  build, copy, and install on QuantVPS
#   infra/quant-vps/margin-alert/install.sh --build-only DIR build staged files into DIR only (no ssh)
#
# Environment:
#   VERTEX_MARGIN_ALERT_SSH          remote command prefix (default: ssh to `quantvps`)
#   VERTEX_MARGIN_ALERT_ALLOW_DIRTY  1 = allow uncommitted changes (SOURCE_SHA gets "-dirty")
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
unit=vertex-margin-alert
entry=scripts/vertex-margin-alert-tick.ts
bundle=vertex-margin-alert-tick.mjs
env_prefix=VERTEX_MARGIN_ALERT
dropins=strict

# shellcheck source=infra/quant-vps/lib/install-node-collector.sh
source "$(git -C "$here" rev-parse --show-toplevel)/infra/quant-vps/lib/install-node-collector.sh"
