#!/usr/bin/env bash
# Stage an immutable atomic release of vertex-web on QuantVPS (audit P0-1).
# Run on the rig in a clean build worktree after `pnpm install --frozen-lockfile`,
# `bun run build`, and `git rev-parse HEAD > apps/web/dist/DEPLOYED_SHA`.
#
# Release layout on QuantVPS ($VERTEX_WEB_ROOT, default /opt/vertex-web):
#   releases/<40-hex-sha>-<YYYYMMDDTHHMMSSZ>/
#     apps/web/dist/                      client/ + server/ + DEPLOYED_SHA (no .dev.vars)
#     infra/quant-vps/web/run-server.mjs  persistent Node HTTP server + ROLE_QUERY guard
#     node_modules/                       flat dereferenced runtime deps: vinext, pg (+ deps), react
#     RELEASE_SHA                         40-char git SHA (written last as completeness marker)
#   .staged-release                       release id of the latest complete stage
#
# Never modifies live files or restarts vertex-web; `restart-when-idle.sh --deploy <sha>` flips
# `/opt/vertex-web/current` atomically with `ln -sfn ... current.next && mv -Tf current.next current`.
#
# Usage: infra/quant-vps/web/stage-release.sh   (no arguments; cwd selects the build worktree)
# Exit codes: 0 staged; 2 usage; 3 refused before remote copy; 4 remote Node smoke check failed;
#   5 remote copy or finalize failed; 8 restart lock held; 11 lock file error.
# Test hooks: VERTEX_WEB_SSH, VERTEX_WEB_ROOT, VERTEX_RELEASE_RSYNC_TARGET, VERTEX_RELEASE_NODE,
#   VERTEX_RELEASE_MIN_FREE_KB, VERTEX_RELEASE_PNPM, VERTEX_RESTART_LOCK.
set -uo pipefail

[ $# -eq 0 ] || { echo "usage: $0   (run in the build worktree; no arguments)" >&2; exit 2; }

read -r -a SSH_CMD <<<"${VERTEX_WEB_SSH:-ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 quantvps}"
read -r -a PNPM_CMD <<<"${VERTEX_RELEASE_PNPM:-pnpm}"
WEB_ROOT="${VERTEX_WEB_ROOT:-/opt/vertex-web}"
MIN_FREE_KB="${VERTEX_RELEASE_MIN_FREE_KB:-2097152}"

remote() { timeout "${2:-60}" "${SSH_CMD[@]}" "$1"; }
refuse() { echo "NOT STAGED: $1"; exit "${2:-3}"; }

LOCK="${VERTEX_RESTART_LOCK:-${XDG_STATE_HOME:-$HOME/.local/state}/vertex-web-restart.lock}"
mkdir -p "$(dirname "$LOCK")"
{ exec 9>"$LOCK"; } 2>/dev/null || refuse "cannot open lock file $LOCK" 11
flock -n 9
lock_rc=$?
[ "$lock_rc" != 1 ] || refuse "a vertex-web restart waiter or another stage is active" 8
[ "$lock_rc" = 0 ] || refuse "cannot lock $LOCK (flock exit $lock_rc)" 11

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || refuse "the current directory is not in a git worktree"
cd "$ROOT" || refuse "cannot enter $ROOT"
SHA="$(git rev-parse HEAD)" || refuse "cannot read HEAD"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || refuse "HEAD is not a 40-char SHA ($SHA)"
git diff --quiet HEAD -- || refuse "a tracked file differs from HEAD ($SHA); stage only a clean build worktree"
[ -d node_modules ] && [ ! -L node_modules ] && [ -f node_modules/.modules.yaml ] ||
  refuse "node_modules in $ROOT is missing, is a link, or has no .modules.yaml; run pnpm install --frozen-lockfile here"
"${PNPM_CMD[@]}" install --frozen-lockfile --offline >/dev/null 2>&1 ||
  refuse "pnpm install --frozen-lockfile --offline failed: node_modules does not match pnpm-lock.yaml"

[ -f apps/web/dist/server/index.js ] && [ -d apps/web/dist/client ] && [ -f infra/quant-vps/web/run-server.mjs ] ||
  refuse "build output or run-server.mjs is missing in $ROOT (need apps/web/dist/server/index.js, apps/web/dist/client, infra/quant-vps/web/run-server.mjs)"
built="$(cat apps/web/dist/DEPLOYED_SHA 2>/dev/null)"
[ "$built" = "$SHA" ] ||
  refuse "apps/web/dist/DEPLOYED_SHA holds ${built:-nothing}, but HEAD is $SHA; build this commit and record it"

# Check remote root, free space, and current symlink target (for hard-link --link-dest).
PROBE=": probe; cd '$WEB_ROOT' || { echo 'missing root $WEB_ROOT'; exit 1; }
[ -d releases ] && [ ! -L releases ] || { echo 'missing releases dir in $WEB_ROOT'; exit 1; }
cur=\$(readlink -f current 2>/dev/null || true)
if [ -n \"\$cur\" ] && [ -d \"\$cur\" ]; then echo \"current \$cur\"; else echo 'current none'; fi
echo \"free \$(df -Pk releases | awk 'NR == 2 { print \$4 }')\""
probe="$(remote "$PROBE" 2>&1)" || refuse "cannot inspect $WEB_ROOT on QuantVPS: ${probe:-no answer}"
free_kb="$(sed -n 's/^free //p' <<<"$probe" | head -n 1)"
[[ "$free_kb" =~ ^[0-9]+$ ]] || refuse "no free-space answer from QuantVPS: ${probe:-none}"
[ "$free_kb" -ge "$MIN_FREE_KB" ] ||
  refuse "only $((free_kb / 1024)) MiB free on QuantVPS (minimum $((MIN_FREE_KB / 1024)) MiB). Run infra/quant-vps/web/prune-releases.sh --apply."
current_real="$(sed -n 's/^current //p' <<<"$probe" | head -n 1)"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# Assemble flat dereferenced runtime node_modules (vinext, pg + recursive runtime deps, react)
# alongside infra/quant-vps/web/run-server.mjs into $WORK/tree.
mkdir -p "$WORK/tree/infra/quant-vps/web" "$WORK/tree/node_modules"
cp -p infra/quant-vps/web/run-server.mjs "$WORK/tree/infra/quant-vps/web/run-server.mjs"
node - "$ROOT" "$WORK/tree/node_modules" <<'NODE' || refuse "failed to assemble minimal runtime node_modules"
const fs = require("node:fs");
const path = require("node:path");
const [repoRoot, outDir] = process.argv.slice(2);
const seen = new Set();

const copyPkg = (pkgDir, nameHint) => {
  const real = fs.realpathSync(pkgDir);
  const pkgPath = path.join(real, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const name = nameHint || pkg.name;
  if (seen.has(name)) return;
  seen.add(name);
  const dest = path.join(outDir, name);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(real, dest, { recursive: true, dereference: true });
  return { real, pkg };
};

// vinext/dist/server/prod-server.js is self-contained (bundles its own deps in dist/deps/).
copyPkg(path.join(repoRoot, "apps/web/node_modules/vinext"), "vinext");
if (fs.existsSync(path.join(repoRoot, "apps/web/node_modules/react"))) {
  copyPkg(path.join(repoRoot, "apps/web/node_modules/react"), "react");
}

// pg + recursive runtime dependencies only (optionalDependencies such as pg-cloudflare excluded).
const walkPg = (pkgDir) => {
  const real = fs.realpathSync(pkgDir);
  const pkg = JSON.parse(fs.readFileSync(path.join(real, "package.json"), "utf8"));
  if (seen.has(pkg.name)) return;
  copyPkg(real, pkg.name);
  for (const dep of Object.keys(pkg.dependencies || {})) {
    const candidates = [
      path.join(real, "node_modules", dep),
      path.join(real, "..", dep),
      path.join(real, "../..", dep),
    ];
    let found = null;
    for (const cand of candidates) {
      if (fs.existsSync(path.join(cand, "package.json"))) {
        found = cand;
        break;
      }
    }
    if (!found) {
      throw new Error(`Missing runtime dependency ${dep} of ${pkg.name}`);
    }
    walkPg(found);
  }
};
walkPg(path.join(repoRoot, "packages/db/node_modules/pg"));
NODE

TS="$(date -u +%Y%m%dT%H%M%SZ)"
RELEASE_ID="${SHA}-${TS}"
STAGING_REL="releases/${RELEASE_ID}.staging"
FINAL_REL="releases/${RELEASE_ID}"

PREPARE=": prepare; cd '$WEB_ROOT' || exit 1
rm -rf '$STAGING_REL' && mkdir -p '$STAGING_REL/apps/web/dist'"
prepared="$(remote "$PREPARE" 120 2>&1)" ||
  refuse "cannot prepare $WEB_ROOT/$STAGING_REL on QuantVPS: ${prepared:-no answer}" 5

cleanup_staging() {
  remote ": cleanup; cd '$WEB_ROOT' && rm -rf '$STAGING_REL'" 60 >/dev/null 2>&1 || true
}

TARGET="${VERTEX_RELEASE_RSYNC_TARGET:-quantvps:$WEB_ROOT}"
OWNERSHIP=(--chmod=a+rX,go-w)
[ -n "${VERTEX_RELEASE_RSYNC_TARGET:-}" ] || OWNERSHIP+=(--chown=0:0)
LINK_DIST=()
LINK_TREE=()
if [ -n "$current_real" ] && [ "$current_real" != "none" ]; then
  LINK_DIST=(--link-dest="$current_real/apps/web/dist")
  LINK_TREE=(--link-dest="$current_real")
fi

echo "staging immutable release $RELEASE_ID in $TARGET/$STAGING_REL"
if ! timeout 1800 rsync -rlpgoD "${OWNERSHIP[@]}" --checksum --delete --exclude server/.dev.vars "${LINK_DIST[@]}" \
  apps/web/dist/ "$TARGET/$STAGING_REL/apps/web/dist/"; then
  cleanup_staging
  refuse "rsync of apps/web/dist failed (exit $?)" 5
fi
if ! timeout 1800 rsync -rlpgoD "${OWNERSHIP[@]}" --checksum "${LINK_TREE[@]}" \
  "$WORK/tree/" "$TARGET/$STAGING_REL/"; then
  cleanup_staging
  refuse "rsync of runtime runner and node_modules failed (exit $?)" 5
fi

NODE_BIN="${VERTEX_RELEASE_NODE:-$WEB_ROOT/bin/node}"
SMOKE=": smoke; set -e
cd '$WEB_ROOT/$STAGING_REL'
test -x '$NODE_BIN'
'$NODE_BIN' --check infra/quant-vps/web/run-server.mjs
'$NODE_BIN' --input-type=module -e '
  import { createRequire, registerHooks } from \"node:module\";
  import { pathToFileURL } from \"node:url\";
  const req = createRequire(process.cwd() + \"/node_modules/pg/package.json\");
  const pg = req(\"pg\");
  if (typeof pg.Pool !== \"function\" || typeof pg.Client !== \"function\") throw new Error(\"pg missing Pool/Client\");
  registerHooks({
    resolve(spec, ctx, next) {
      if (spec === \"cloudflare:workers\") return { shortCircuit: true, url: \"node-shim:smoke\" };
      return next(spec, ctx);
    },
    load(url, ctx, next) {
      if (url === \"node-shim:smoke\") return { shortCircuit: true, format: \"module\", source: \"export const env = {}; export const waitUntil = () => {}; export const tracing = undefined;\" };
      return next(url, ctx);
    },
  });
  const ps = await import(pathToFileURL(process.cwd() + \"/node_modules/vinext/dist/server/prod-server.js\").href);
  if (typeof ps.startProdServer !== \"function\") throw new Error(\"vinext prod-server missing startProdServer\");
  const appEntry = await import(pathToFileURL(process.cwd() + \"/apps/web/dist/server/index.js\").href);
  if (!appEntry.default) throw new Error(\"apps/web/dist/server/index.js missing default export\");
  console.log(\"smoke-ok node=\" + process.version);
'"
smoke="$(remote "$SMOKE" 120 2>&1)" || {
  cleanup_staging
  refuse "remote Node smoke check failed: ${smoke:-no answer}" 4
}

FINALIZE=": finalize; set -e
cd '$WEB_ROOT'
[ \"\$(cat '$STAGING_REL/apps/web/dist/DEPLOYED_SHA' 2>/dev/null)\" = '$SHA' ] || { echo 'DEPLOYED_SHA mismatch'; exit 1; }
printf '%s\n' '$SHA' >'$STAGING_REL/RELEASE_SHA'
chmod 0644 '$STAGING_REL/RELEASE_SHA'
mv -T '$STAGING_REL' '$FINAL_REL'
printf '%s\n' '$RELEASE_ID' >.staged-release.tmp
chmod 0644 .staged-release.tmp
mv -f .staged-release.tmp .staged-release"
if ! fin="$(remote "$FINALIZE" 60 2>&1)"; then
  cleanup_staging
  refuse "failed to finalize $FINAL_REL: ${fin:-no answer}" 5
fi

echo "smoke check: $(tail -n 1 <<<"$smoke")"
echo "staged release $RELEASE_ID in $WEB_ROOT/$FINAL_REL; next: infra/quant-vps/web/restart-when-idle.sh --deploy $SHA"
