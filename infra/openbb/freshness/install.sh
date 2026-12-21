#!/usr/bin/env bash
# Installs the OpenBB stored daily price / 1d bar freshness check on QuantVPS (research data
# alerting only; no broker, order, or deployment calls). See docs/vertex-rebuild/openbb-price-freshness.md.
#
# Run on the rig from a clean checkout of the commit to deploy (dependencies installed):
#   infra/openbb/freshness/install.sh                 build, copy, and install on QuantVPS
#   infra/openbb/freshness/install.sh --build-only DIR build staged files into DIR only (no ssh)
#
# Environment:
#   VERTEX_OPENBB_FRESHNESS_SSH          remote command prefix (default: ssh to `quantvps`)
#   VERTEX_OPENBB_FRESHNESS_ALLOW_DIRTY  1 = allow uncommitted changes (SOURCE_SHA gets "-dirty")
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
unit=vertex-openbb-freshness
entry=scripts/vertex-price-freshness-tick.ts
bundle=vertex-price-freshness-tick.mjs
env_prefix=VERTEX_OPENBB_FRESHNESS
dropins=strict

# shellcheck source=infra/quant-vps/lib/install-node-collector.sh
source "$(git -C "$here" rev-parse --show-toplevel)/infra/quant-vps/lib/install-node-collector.sh"
