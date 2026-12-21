#!/usr/bin/env bash
# Installs the research screen tick on QuantVPS (research only: the tick asks Vertex to refresh the
# stored screen; no broker, order or deployment calls). See
# docs/vertex-rebuild/designs/research-screen/design.md.
#
# Run it on the rig from a clean checkout of the commit to deploy (dependencies installed):
#   infra/research-screen/quant-vps/install.sh                 build, copy and install on QuantVPS
#   infra/research-screen/quant-vps/install.sh --build-only DIR build the files into DIR only (no ssh)
#
# Environment:
#   VERTEX_RESEARCH_SCREEN_SSH          remote command prefix (default: ssh to the `quantvps` alias)
#   VERTEX_RESEARCH_SCREEN_ALLOW_DIRTY  1 = allow uncommitted changes (SOURCE_SHA gets "-dirty")
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
unit=vertex-research-screen
entry=scripts/vertex-research-screen-tick.ts
bundle=vertex-research-screen-tick.mjs
env_prefix=VERTEX_RESEARCH_SCREEN
dropins=none

# shellcheck source=infra/quant-vps/lib/install-node-collector.sh
source "$(git -C "$here" rev-parse --show-toplevel)/infra/quant-vps/lib/install-node-collector.sh"
