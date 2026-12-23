#!/usr/bin/env bash
# Installs the whole-market valuation scan collector on QuantVPS (research only: the collector
# reads the Nasdaq screener and SEC EDGAR XBRL frames and pushes the rows to Vertex
# valuationScan.collect; no broker, order or deployment calls). See scripts/valuation-scan/collect.ts.
#
# Run it on the rig from a clean checkout of the commit to deploy (dependencies installed):
#   infra/valuation-scan/quant-vps/install.sh                 build, copy and install on QuantVPS
#   infra/valuation-scan/quant-vps/install.sh --build-only DIR build the files into DIR only (no ssh)
#
# Environment:
#   VERTEX_VALUATION_SCAN_SSH          remote command prefix (default: ssh to the `quantvps` alias)
#   VERTEX_VALUATION_SCAN_ALLOW_DIRTY  1 = allow uncommitted changes (SOURCE_SHA gets "-dirty")
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
unit=vertex-valuation-scan
entry=scripts/vertex-valuation-scan-collect.ts
bundle=vertex-valuation-scan-collect.mjs
env_prefix=VERTEX_VALUATION_SCAN
dropins=none

# shellcheck source=infra/quant-vps/lib/install-node-collector.sh
source "$(git -C "$here" rev-parse --show-toplevel)/infra/quant-vps/lib/install-node-collector.sh"
