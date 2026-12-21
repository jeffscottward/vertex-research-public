#!/usr/bin/env bash
# Installs the OpenBB and Smart Money source-overdue check on QuantVPS (research data alerting
# only; no broker, order, or deployment calls). See docs/vertex-rebuild/designs/smart-money/plan-pr6.md.
#
# Run on the rig from a clean checkout of the commit to deploy (dependencies installed):
#   infra/openbb/overdue/install.sh                 build, copy, and install on QuantVPS
#   infra/openbb/overdue/install.sh --build-only DIR build staged files into DIR only (no ssh)
#
# Environment:
#   VERTEX_OPENBB_OVERDUE_SSH          remote command prefix (default: ssh to `quantvps`)
#   VERTEX_OPENBB_OVERDUE_ALLOW_DIRTY  1 = allow uncommitted changes (SOURCE_SHA gets "-dirty")
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
unit=vertex-openbb-overdue
entry=scripts/vertex-openbb-overdue-tick.ts
bundle=vertex-openbb-overdue-tick.mjs
env_prefix=VERTEX_OPENBB_OVERDUE
dropins=strict

# shellcheck source=infra/quant-vps/lib/install-node-collector.sh
source "$(git -C "$here" rev-parse --show-toplevel)/infra/quant-vps/lib/install-node-collector.sh"
