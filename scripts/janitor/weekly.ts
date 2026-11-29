// Weekly janitor pass. It runs the janitor skill on a fresh worktree of the
// repository default branch and opens a DRAFT PR to that branch. It never
// pushes to the default branch. The default branch comes from the remote,
// never from a hard-coded name: a stale `main` line has unrelated history,
// which made every file look busy (card vertex-ws-branches-unrelated-history).

export interface RunResult {
  status: number;
  stdout: string;
}

export interface RunOptions {
  cwd: string;
  /** Stream the child's output to this process (for the model pass). */
  inherit?: boolean;
}

export type Run = (
  command: string,
  args: readonly string[],
  options: RunOptions
) => RunResult;

export interface Output {
  write: (line: string) => unknown;
}

export interface JanitorDeps {
  now: Date;
  out: Output;
  readFile: (path: string) => string | undefined;
  run: Run;
  writeFile: (path: string, text: string) => void;
}

export interface BusyFiles {
  branches: number;
  files: string[];
  prs: number;
  /** origin/ws/* branches that share no history with the default branch. */
  unrelated: string[];
  /** Local worktrees of the main checkout that were read for local edits. */
  worktrees: number;
}

type Mode = "full" | "no-pr" | "dry-run";

const DEFAULT_MODEL = "anthropic/claude-opus-5-5"; // Claude only.
const PR_LIMIT = 1000;
// GitHub rejects PR bodies over 65,536 characters.
const MAX_BODY = 60_000;
/** Path words the skill never touches (trading, risk and config paths). */
export const FORBIDDEN_PATH_WORDS = [
  "order",
  "broker",
  "gate",
  "risk",
  "master-rule",
  "live",
  "crown",
  "config",
] as const;

const lines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

/** Parse `git ls-remote --symref origin HEAD` output to a branch name. */
export const parseSymrefHead = (stdout: string): string | undefined =>
  /^ref: refs\/heads\/(\S+)\s+HEAD$/mu.exec(stdout)?.[1];

/**
 * The repository default branch. Ask the remote first; fall back to the cached
 * `origin/HEAD` only when the remote cannot answer. Never assume `main`.
 */
export const resolveDefaultBranch = (run: Run, cwd: string): string => {
  const live = run("git", ["ls-remote", "--symref", "origin", "HEAD"], {
    cwd,
  });
  const fromRemote =
    live.status === 0 ? parseSymrefHead(live.stdout) : undefined;
  if (fromRemote !== undefined) return fromRemote;
  const cached = run(
    "git",
    ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    { cwd }
  );
  const fromCache = cached.stdout.trim().replace(/^origin\//u, "");
  if (cached.status === 0 && fromCache.length > 0) return fromCache;
  throw new Error("cannot resolve the default branch of origin");
};

/**
 * Paths of the usable worktrees in `git worktree list --porcelain -z` output
 * (NUL after each field, one more after each entry, so a path may hold a
 * newline). A bare entry has no files and a prunable one has no directory.
 */
export const parseWorktrees = (stdout: string): string[] =>
  stdout
    .split("\0\0")
    .map((entry) => entry.split("\0"))
    .filter(
      (fields) =>
        !fields.some(
          (field) => field === "bare" || field.startsWith("prunable")
        )
    )
    .map((fields) =>
      fields.find((field) => field.startsWith("worktree "))?.slice(9)
    )
    .filter((path): path is string => path !== undefined && path.length > 0);

const gitPaths = (run: Run, cwd: string, args: readonly string[]): RunResult =>
  run("git", ["-c", "core.quotePath=false", ...args], { cwd });

/**
 * Files a local worktree is still working on and that no origin ref shows:
 * uncommitted edits (staged or not), untracked files and commits not on
 * `baseRef`. A live job edits in its worktree long before it pushes, so the
 * remote refs alone miss its new and changed files.
 */
const localWork = (
  run: Run,
  wt: string,
  baseRef: string
): { files: string[]; unrelated: boolean } => {
  // diff-index compares without refreshing the index, so the janitor never
  // takes index.lock in a live job's worktree; a file that is only touched
  // shows as changed, which errs on the busy side.
  const changed = gitPaths(run, wt, [
    "diff-index",
    "--name-only",
    "--no-renames",
    "HEAD",
  ]);
  if (changed.status !== 0)
    throw new Error(`cannot list local changes in ${wt}`);
  const untracked = gitPaths(run, wt, [
    "ls-files",
    "--others",
    "--exclude-standard",
  ]);
  if (untracked.status !== 0)
    throw new Error(`cannot list untracked files in ${wt}`);
  const files = [...lines(changed.stdout), ...lines(untracked.stdout)];
  const mergeBase = run("git", ["merge-base", baseRef, "HEAD"], { cwd: wt });
  if (mergeBase.status === 1) return { files, unrelated: true };
  const ahead =
    mergeBase.status === 0
      ? gitPaths(run, wt, [
          "diff",
          "--name-only",
          "--no-renames",
          `${baseRef}...HEAD`,
        ])
      : undefined;
  if (ahead?.status !== 0)
    throw new Error(`cannot list local commits in ${wt}`);
  return { files: [...files, ...lines(ahead.stdout)], unrelated: false };
};

/** Local work of every usable worktree of `cwd`, the main checkout included. */
const collectLocalWork = (
  run: Run,
  cwd: string,
  baseRef: string
): { files: string[]; unrelated: string[]; worktrees: number } => {
  const listed = run("git", ["worktree", "list", "--porcelain", "-z"], { cwd });
  if (listed.status !== 0) throw new Error("cannot list local worktrees");
  const worktrees = parseWorktrees(listed.stdout);
  const files: string[] = [];
  const unrelated: string[] = [];
  for (const wt of worktrees) {
    const local = localWork(run, wt, baseRef);
    if (local.unrelated) unrelated.push(wt);
    files.push(...local.files);
  }
  return { files, unrelated, worktrees: worktrees.length };
};

/**
 * Files changed by open PRs to `base`, by origin/ws/* branches and by the
 * local worktrees of `cwd` (uncommitted, untracked and unpushed files).
 */
export const collectBusyFiles = (
  run: Run,
  cwd: string,
  base: string
): BusyFiles => {
  const files = new Set<string>();
  const unrelated: string[] = [];
  const baseRef = `origin/${base}`;
  const refs = run(
    "git",
    ["for-each-ref", "--format=%(refname:short)", "refs/remotes/origin/ws/"],
    { cwd }
  );
  if (refs.status !== 0) throw new Error("cannot list origin/ws/* branches");
  const branches = lines(refs.stdout);
  for (const branch of branches) {
    // `git merge-base` exits 1 only when the refs share no history; other
    // failures must not hide a branch's files.
    const mergeBase = run("git", ["merge-base", baseRef, branch], { cwd });
    if (mergeBase.status === 1) {
      unrelated.push(branch);
      continue;
    }
    const diff =
      mergeBase.status === 0
        ? run(
            "git",
            ["diff", "--name-only", "--no-renames", `${baseRef}...${branch}`],
            { cwd }
          )
        : undefined;
    if (diff?.status !== 0) throw new Error(`cannot list files of ${branch}`);
    for (const file of lines(diff.stdout)) files.add(file);
  }
  const prList = run(
    "gh",
    [
      "pr",
      "list",
      "--state",
      "open",
      "--base",
      base,
      "--limit",
      String(PR_LIMIT),
      "--json",
      "number",
      "--jq",
      ".[].number",
    ],
    { cwd }
  );
  if (prList.status !== 0) throw new Error("cannot list open PRs");
  const prs = lines(prList.stdout);
  if (prs.length >= PR_LIMIT)
    throw new Error(
      `${PR_LIMIT} or more open PRs; the busy list may be incomplete`
    );
  for (const pr of prs) {
    // The files API also answers for PRs too large for `gh pr diff`; a rename
    // keeps its old path busy too.
    const diff = run(
      "gh",
      [
        "api",
        "--paginate",
        `repos/{owner}/{repo}/pulls/${pr}/files`,
        "--jq",
        ".[] | .filename, (.previous_filename // empty)",
      ],
      { cwd }
    );
    if (diff.status !== 0) throw new Error(`cannot list files of PR #${pr}`);
    for (const file of lines(diff.stdout)) files.add(file);
  }
  const local = collectLocalWork(run, cwd, baseRef);
  return {
    branches: branches.length,
    files: [...new Set([...files, ...local.files])].sort(),
    prs: prs.length,
    unrelated: [...unrelated, ...local.unrelated],
    worktrees: local.worktrees,
  };
};

export const janitorPrompt = (busyPath: string, base: string): string =>
  `Read .agents/skills/janitor/SKILL.md and do one janitor pass on this worktree of ${base}. ` +
  `The busy-file list is ${busyPath}; it was computed against ${base}. Do not commit. Do not push.`;

/**
 * Check the staged pass against the skill rules, independent of the model:
 * only renames (R) and edits (M) are allowed, and no old or new path may be
 * busy or contain a forbidden word. Returns one line per violation.
 */
export const findViolations = (
  nameStatus: string,
  busy: ReadonlySet<string>
): string[] => {
  const violations: string[] = [];
  for (const line of lines(nameStatus)) {
    const [status = "", ...paths] = line.split("\t");
    const kind = status.charAt(0);
    if (kind !== "R" && kind !== "M")
      violations.push(`${status} not allowed: ${paths.join(" -> ")}`);
    for (const path of paths) {
      if (busy.has(path)) violations.push(`busy file: ${path}`);
      const word = FORBIDDEN_PATH_WORDS.find((part) =>
        path.toLowerCase().includes(part)
      );
      if (word !== undefined)
        violations.push(`forbidden path (${word}): ${path}`);
    }
  }
  return violations;
};

const must = (result: RunResult, what: string): RunResult => {
  if (result.status !== 0) throw new Error(`${what} failed`);
  return result;
};

/**
 * Stage the model pass in the worktree and return `git diff --cached
 * --name-status`. The worktree holds its own `node_modules/` directories
 * (ignored by `/.gitignore`) and `JANITOR-REPORT.md` (ignored by `/.gitignore`
 * since PR #388). Neither is named in the add pathspec: when an exclude file
 * ignores it (the shared `.git/info/exclude` does on the rig), naming it, even
 * as an exclude, makes `git add` exit 1 ("paths are ignored"). Unstaging both
 * right after keeps root `node_modules` and `JANITOR-REPORT.md` out of the
 * index even if an exclude rule is absent.
 */
export const stagePass = (run: Run, wt: string): string => {
  must(run("git", ["add", "-A", "--", "."], { cwd: wt }), "git add");
  must(
    run("git", ["reset", "-q", "--", "node_modules", "JANITOR-REPORT.md"], {
      cwd: wt,
    }),
    "git reset node_modules"
  );
  return must(
    run(
      "git",
      // Raw paths: a quoted non-ASCII path would escape the busy check.
      ["-c", "core.quotePath=false", "diff", "--cached", "--name-status", "-M"],
      { cwd: wt }
    ),
    "git diff"
  ).stdout;
};

const summary = (base: string, busy: BusyFiles): string => {
  const skipped =
    busy.unrelated.length === 0
      ? ""
      : `janitor: skipped ${busy.unrelated.length} ws branch(es) or worktree commit(s) with no history shared with ${base}: ${busy.unrelated.join(", ")}\n`;
  return (
    `janitor: base ${base}; ${busy.files.length} busy file(s) from ${busy.branches} ws branch(es), ${busy.prs} open PR(s) and ${busy.worktrees} local worktree(s)\n` +
    skipped
  );
};

const openDraftPr = (
  deps: JanitorDeps,
  wt: string,
  pass: { base: string; branch: string; stamp: string; report: string }
): void => {
  const { run } = deps;
  const title = `chore(janitor): weekly structure pass ${pass.stamp}`;
  const bodyPath = `/tmp/vertex-research-janitor-${pass.stamp}-pr-body.md`;
  deps.writeFile(bodyPath, pass.report.slice(0, MAX_BODY));
  must(run("git", ["commit", "-q", "-m", title], { cwd: wt }), "git commit");
  must(
    run("git", ["push", "-q", "-u", "origin", pass.branch], { cwd: wt }),
    "git push"
  );
  must(
    run(
      "gh",
      [
        "pr",
        "create",
        "--draft",
        "--base",
        pass.base,
        "--head",
        pass.branch,
        "--title",
        title,
        "--body-file",
        bodyPath,
      ],
      { cwd: wt, inherit: true }
    ),
    "gh pr create"
  );
};

/**
 * Place the ephemeral janitor worktree under the host XDG state directory so
 * it shares a filesystem with the pnpm store (enabling native hardlinks and
 * avoiding a RAM-backed `/tmp/.pnpm-store`). Never under `~/.cache`: the
 * ultracite Biome preset ignores every `.cache` path segment, so `biome format .` in such a
 * worktree processes no files and the model pass cannot format its moves,
 * while the pre-commit hook (explicit paths) still rejects them (2026-11-29).
 * Ignore relative `XDG_STATE_HOME` values and fall back to `/tmp` only when
 * neither `XDG_STATE_HOME` nor `HOME` is an absolute path.
 */
export const resolveWorktreePath = (
  env: Readonly<Record<string, string | undefined>>,
  stamp: string
): string => {
  const xdg = env["XDG_STATE_HOME"]?.trim();
  if (xdg?.startsWith("/")) {
    return `${xdg.replace(/\/+$/u, "")}/vertex-research-janitor/${stamp}`;
  }
  const home = env["HOME"]?.trim();
  if (home?.startsWith("/")) {
    return `${home.replace(/\/+$/u, "")}/.local/state/vertex-research-janitor/${stamp}`;
  }
  return `/tmp/vertex-research-janitor-${stamp}`;
};

const cleanupWorktree = (
  run: Run,
  main: string,
  wt: string,
  branch: string
): void => {
  // Double `--force` removes the worktree even if a dependency holds a
  // nested `.git` directory; fall back to `rm -rf` + prune on failure.
  const removed = run("git", ["worktree", "remove", "--force", "--force", wt], {
    cwd: main,
  });
  if (removed.status !== 0) {
    run("rm", ["-rf", wt], { cwd: main });
    run("git", ["worktree", "prune"], { cwd: main });
  }
  // Keep a pushed branch; drop the local one of a pass that pushed nothing.
  run("git", ["branch", "-D", branch], { cwd: main });
};

/** One pass. Exit code 0 on success or no safe moves, 1 on failure. */
export const runJanitorWeekly = (
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  deps: JanitorDeps
): number => {
  const { run, out } = deps;
  let mode: Mode = argv.includes("--no-pr") ? "no-pr" : "full";
  if (argv.includes("--dry-run")) mode = "dry-run";
  const main =
    env["VERTEX_MAIN_CHECKOUT"] ??
    `${env["HOME"] ?? ""}/Github/trading/vertex-research-public`;
  // UTC minute stamp: a rerun on the same day gets its own branch and worktree.
  const stamp = deps.now
    .toISOString()
    .slice(0, 16)
    .replaceAll(/[-:]/gu, "")
    .replace("T", "-");
  const branch = `ws/janitor-${stamp}`;
  const scratchBase = `/tmp/vertex-research-janitor-${stamp}`;
  const wt = resolveWorktreePath(env, stamp);
  const busyPath = `${scratchBase}-busy.txt`;
  let worktree = false;
  try {
    const base = resolveDefaultBranch(run, main);
    if (base === branch) throw new Error("refusing to work on the base");
    must(
      run("git", ["fetch", "-q", "--prune", "origin"], { cwd: main }),
      "git fetch"
    );
    const busy = collectBusyFiles(run, main, base);
    out.write(summary(base, busy));
    deps.writeFile(busyPath, `${busy.files.join("\n")}\n`);
    if (mode === "dry-run") return 0;
    // `--exit-code` exits 2 when the branch is absent on origin.
    const remote = run(
      "git",
      ["ls-remote", "--exit-code", "--heads", "origin", branch],
      { cwd: main }
    );
    if (remote.status !== 2)
      throw new Error(`${branch} already exists on origin or is unknown`);

    must(
      run(
        "git",
        ["worktree", "add", "-q", "-b", branch, wt, `origin/${base}`],
        {
          cwd: main,
        }
      ),
      "git worktree add"
    );
    worktree = true;
    const start = must(
      run("git", ["rev-parse", "HEAD"], { cwd: wt }),
      "git rev-parse"
    ).stdout;
    must(
      run(
        "pnpm",
        [
          "install",
          "--frozen-lockfile",
          "--prefer-offline",
          "--config.virtual-store-dir=node_modules/.pnpm",
          "--config.confirm-modules-purge=false",
        ],
        { cwd: wt, inherit: true }
      ),
      "pnpm install"
    );
    const model = env["JANITOR_MODEL"] ?? DEFAULT_MODEL;
    must(
      run(
        "omp",
        [
          "-p",
          "--no-session",
          `--model=${model}`,
          janitorPrompt(busyPath, base),
        ],
        { cwd: wt, inherit: true }
      ),
      "janitor model pass"
    );
    const head = must(
      run("git", ["rev-parse", "HEAD"], { cwd: wt }),
      "git rev-parse"
    ).stdout;
    if (head !== start)
      throw new Error("the model pass committed; nothing pushed");
    const staged = stagePass(run, wt);
    if (staged.trim().length === 0) {
      out.write("janitor: no safe moves\n");
      return 0;
    }
    const written = deps.readFile(`${wt}/JANITOR-REPORT.md`)?.trim() ?? "";
    const report =
      written.length > 0 ? written : "Structure-only janitor pass. See commit.";
    out.write(
      `janitor changes:\n${staged.trimEnd()}\njanitor report:\n${report}\n`
    );
    const violations = findViolations(staged, new Set(busy.files));
    if (violations.length > 0) {
      out.write(
        `janitor: rule violations; nothing pushed:\n${violations.join("\n")}\n`
      );
      return 1;
    }
    if (mode === "no-pr") {
      out.write("janitor: --no-pr, changes not committed\n");
      return 0;
    }
    openDraftPr(deps, wt, { base, branch, report, stamp });
    return 0;
  } catch (error) {
    out.write(
      `janitor: ${error instanceof Error ? error.message : String(error)}\n`
    );
    return 1;
  } finally {
    run("rm", ["-f", busyPath, `${scratchBase}-pr-body.md`], { cwd: main });
    if (worktree) cleanupWorktree(run, main, wt, branch);
  }
};
