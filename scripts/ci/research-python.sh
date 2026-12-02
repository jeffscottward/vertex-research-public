#!/usr/bin/env bash
# Run the Python research and execution test suites.
#
# The suites to run are listed in services/research/tests/ci-suites.txt (one
# path per line, relative to services/research). The script makes a private
# virtual environment from the hash-pinned lock
# services/research/requirements-linux-py312.lock and runs pytest on those
# suites. Nothing is installed outside the temporary virtual environment, and
# the tests use fakes only: no network, model or broker call.
#
# Completeness: ci-suites.txt must list every test_*.py file in a tests/
# folder under services/research and in services/execution/tests. A test file
# that is not listed stops the run, so a new suite cannot silently stay out of
# CI.
#
# Second run: the suites in services/research/tests/ci-suites-numeric.txt run
# in a separate virtual environment from
# services/research/requirements-numeric-linux-py312.lock (base pins plus
# numpy 2.4.6 and scipy 1.18.1) with VERTEX_REQUIRE_NUMERIC=1, so a missing
# numeric backend fails instead of skipping. The base run skips only those
# optional-backend tests.
#
# Third run: the suites in services/research/tests/ci-suites-nautilus.txt run
# in a separate virtual environment from
# services/research/requirements-nautilus-linux-py312.lock (base pins plus
# nautilus-trader 1.227.0 and pandas, glibc >= 2.35) with
# VERTEX_REQUIRE_NAUTILUS=1, so a missing engine fails instead of skipping (the
# pandas suites use importorskip; pandas is pinned in that lock). The base run
# also lists tests/test_quantlab_nautilus.py, so without
# nautilus-trader it runs that file's error-path tests (missing engine, wrong
# version, CLI exit 2) and skips its parity tests.
#
# Fourth run: the suites in services/research/tests/ci-suites-gsquant.txt run
# in a separate virtual environment from
# services/research/requirements-gsquant-linux-py312.lock (base pins plus
# gs-quant 2.2.4, pandas 3.1.1, scipy and statsmodels) with
# VERTEX_REQUIRE_GSQUANT=1, so a missing gs-quant fails instead of skipping. The
# base run also lists tests/test_gs_quant.py and skips it there. The tests block
# network sockets and use no GsSession: no Goldman Sachs Marquee access.
#
# Fifth run: the native service suites in services/research/tests/ci-suites-services.txt
# (services/contracts/python, control-client, gateway, host, kernel-bridge,
# market-data and vibe-trading) run in a separate virtual environment from
# services/research/requirements-services-linux-py312.lock (base pins plus ada-url
# and cryptography). ci-suites-services.txt must list every test_*.py file in those
# services, with the same completeness check as the base manifest.
#
# Sixth run: the OpenBB fetcher suites in services/research/tests/ci-suites-openbb.txt
# (services/openbb/tests) run in a separate virtual environment from
# services/openbb/requirements-openbb-linux-py312.lock (openbb-core 2.0.1, the provider packages
# and pytest) with PYTHONPATH=services/openbb only. ci-suites-openbb.txt must list every test_*.py
# file under services/openbb (same completeness check). The tests replay recorded upstream
# payloads and block sockets: no network.
#
# Seventh run: the prediction-market suites in services/research/tests/ci-suites-prediction.txt
# run in a separate virtual environment from
# services/research/requirements-prediction-linux-py312.lock (base pins plus duckdb 2.0.1 and
# pycryptodome 4.6.0) with VERTEX_REQUIRE_PREDICTION=1, so a missing package fails instead of
# skipping. The base run also lists those files and skips them. The tests use a fake JSON-RPC
# node and synthetic rows: no network.
#
# Eighth run: the ML4T stats suites in services/research/tests/ci-suites-ml4t.txt
# run in a separate virtual environment from
# services/research/requirements-ml4t-linux-py312.lock (base pins plus
# empyrical-reloaded 0.7.3, alphalens-reloaded 0.5.1, pandas, scipy and
# statsmodels) with VERTEX_REQUIRE_ML4T=1, so a missing package fails instead of
# skipping. The base run also lists tests/test_ml4t.py and skips it there. The
# tests block network sockets: no Yahoo, FRED or Fama-French network access.
#
# Ninth run: the hftbacktest fill-model suites in services/research/tests/ci-suites-hftbacktest.txt
# run in a separate virtual environment from
# services/research/requirements-hftbacktest-linux-py312.lock (base pins plus hftbacktest 2.4.4,
# numba, polars and numpy 2.2.6) with VERTEX_REQUIRE_HFTBACKTEST=1, so a missing package fails
# instead of skipping. The base run also lists tests/test_hftbacktest_fills.py and skips it there.
# The tests run strictly offline on synthetic L2/tick order-book feeds and block network sockets.
#
# Interpreter: VERTEX_RESEARCH_PYTHON, else python3.12 on PATH. The lock holds
# CPython 3.12 Linux x86_64 wheels only, so any other version stops the run.
#
# Local use: VERTEX_RESEARCH_PYTHON="$(uv python find 3.12)" bash scripts/ci/research-python.sh
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
research="${root}/services/research"

python="${VERTEX_RESEARCH_PYTHON:-$(command -v python3.12 || true)}"
if [[ -z "${python}" || ! -x "${python}" ]]; then
  echo "::error::CPython 3.12 is required (set VERTEX_RESEARCH_PYTHON or put python3.12 on PATH)." >&2
  exit 1
fi
version="$("${python}" -c 'import sys; print("%d.%d" % sys.version_info[:2])')"
if [[ "${version}" != "3.12" ]]; then
  echo "::error::${python} is Python ${version}; the research lock needs 3.12." >&2
  exit 1
fi

pythonpath=""
for p in research control-client market-data execution contracts/python/src host gateway; do
  pythonpath="${pythonpath:+${pythonpath}:}${root}/services/${p}"
done

venvs=()
trap 'rm -rf "${venvs[@]}"' EXIT

# manifest_lines <manifest relative to services/research>: one suite per line,
# comments and blanks removed.
manifest_lines() {
  local line
  while IFS= read -r line; do
    line="${line%%#*}"
    line="${line//[[:space:]]/}"
    [[ -z "${line}" ]] || printf '%s\n' "${line}"
  done <"${research}/$1"
  return 0
}

# require_listed <manifest> <find roots...>: every test_*.py file under the roots
# (relative to services/research) must be listed in the manifest.
missing=0
require_listed() {
  local manifest="$1" listed suite
  shift
  listed="$(manifest_lines "${manifest}")"
  while IFS= read -r suite; do
    if ! grep -qxF "${suite}" <<<"${listed}"; then
      echo "::error::${suite} is not listed in services/research/${manifest}." >&2
      missing=1
    fi
  done < <(cd "${research}" && find "$@" -name 'test_*.py' | sed 's#^\./##' | sort)
  return 0
}
require_listed tests/ci-suites.txt . ../execution/tests -path '*/tests/*'
service_roots=(../contracts/python ../control-client ../gateway ../host ../kernel-bridge ../market-data ../vibe-trading)
require_listed tests/ci-suites-services.txt "${service_roots[@]}"
require_listed tests/ci-suites-openbb.txt ../openbb
if [[ "${missing}" -ne 0 ]]; then
  exit 1
fi

# run_suites <manifest relative to services/research> <lock> [VAR=value ...]
run_suites() {
  local manifest="$1" lock="$2"
  shift 2
  local suites=() line
  while IFS= read -r line; do
    if [[ ! -f "${research}/${line}" ]]; then
      echo "::error::Suite ${line} in ${manifest} does not exist." >&2
      exit 1
    fi
    suites+=("${line}")
  done < <(manifest_lines "${manifest}")
  if [[ "${#suites[@]}" -eq 0 ]]; then
    echo "::error::${manifest} lists no suites." >&2
    exit 1
  fi

  local venv
  venv="$(mktemp -d)"
  venvs+=("${venv}")
  "${python}" -m venv "${venv}"
  "${venv}/bin/python" -m pip install --quiet --disable-pip-version-check \
    --no-deps --require-hashes --only-binary=:all: -r "${lock}"

  (cd "${research}" && env PYTHONPATH="${pythonpath}" PYTHONDONTWRITEBYTECODE=1 "$@" \
    "${venv}/bin/python" -B -m pytest -q -p no:cacheprovider "${suites[@]}")
}

run_suites tests/ci-suites.txt "${research}/requirements-linux-py312.lock"
run_suites tests/ci-suites-numeric.txt "${research}/requirements-numeric-linux-py312.lock" \
  VERTEX_REQUIRE_NUMERIC=1
run_suites tests/ci-suites-nautilus.txt "${research}/requirements-nautilus-linux-py312.lock" \
  VERTEX_REQUIRE_NAUTILUS=1
run_suites tests/ci-suites-gsquant.txt "${research}/requirements-gsquant-linux-py312.lock" \
  VERTEX_REQUIRE_GSQUANT=1
run_suites tests/ci-suites-services.txt "${research}/requirements-services-linux-py312.lock" \
  PYTHONPATH="${pythonpath}:${root}/services/kernel-bridge/python:${root}/services/vibe-trading/driver"
run_suites tests/ci-suites-openbb.txt "${root}/services/openbb/requirements-openbb-linux-py312.lock" \
  PYTHONPATH="${root}/services/openbb"
run_suites tests/ci-suites-prediction.txt "${research}/requirements-prediction-linux-py312.lock" \
  VERTEX_REQUIRE_PREDICTION=1
run_suites tests/ci-suites-ml4t.txt "${research}/requirements-ml4t-linux-py312.lock" \
  VERTEX_REQUIRE_ML4T=1
run_suites tests/ci-suites-hftbacktest.txt "${research}/requirements-hftbacktest-linux-py312.lock" \
  VERTEX_REQUIRE_HFTBACKTEST=1
