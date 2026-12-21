#!/usr/bin/env bash
# Installs the flow pipeline sampled collection on QuantVPS (research only: sampled ingest through
# the server; no order or deployment calls). See docs/vertex-rebuild/flow-pipeline.md.
#
# Run it on the rig from a clean checkout of the commit to deploy (dependencies installed):
#   infra/flow/quant-vps/install.sh                 build, copy and install on QuantVPS
#   infra/flow/quant-vps/install.sh --build-only DIR build the files into DIR only (no ssh)
#
# Environment:
#   VERTEX_FLOW_SSH          remote command prefix (default: ssh to the `quantvps` alias)
#   VERTEX_FLOW_ALLOW_DIRTY  1 = allow uncommitted changes (SOURCE_SHA gets "-dirty")
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
unit=vertex-flow
entry=scripts/vertex-flow-tick.ts
bundle=vertex-flow-tick.mjs
env_prefix=VERTEX_FLOW
dropins=none

# shellcheck source=infra/quant-vps/lib/install-node-collector.sh
source "$(git -C "$here" rev-parse --show-toplevel)/infra/quant-vps/lib/install-node-collector.sh"
