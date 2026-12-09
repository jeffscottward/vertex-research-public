// What: import and server-export boundary check for apps and packages
// (card trust-layers-checks, 2026-11-29; extended 2026-12-09). Six rules:
// - apps-no-service-internals: a file under apps/* imports a module under services/* outside services/contracts/*.
// - server-code-in-client: a client module ("use client") under apps/* reaches server code through runtime imports.
// - vendor-sdk-outside-adapter: a vendor SDK is imported outside its adapter directory.
// - cross-package-src-import: an apps/* or packages/* source file imports another workspace's src/ internals directly.
// - contracts-no-server-import: packages/api/src/contracts/* imports server-only, node:*, @darkfactory/db, or server code.
// - server-export-browser-poison: a packages/*/package.json ./server* export lacks a valid browser poison stub.
// CI runs it in verify:core through scripts/import-boundaries.ts (bun run boundaries:check).

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import { promisify } from "node:util";
import ts from "typescript-api";
import { required } from "../lib/required.ts";

const execFileAsync = promisify(execFile);

export type BoundaryRule =
  | "apps-no-service-internals"
  | "contracts-no-server-import"
  | "cross-package-src-import"
  | "server-code-in-client"
  | "server-export-browser-poison"
  | "vendor-sdk-outside-adapter";

export interface BoundaryViolation {
  /** Import chain from the offending file to the server module (server-code-in-client only). */
  readonly chain: readonly string[];
  readonly file: string;
  readonly rule: BoundaryRule;
  readonly specifier: string;
}

const SOURCE_FILE = /\.(?:ts|tsx|js|jsx|mts|mjs|cts|cjs)$/u;
const TEST_FILE =
  /(?:\.(?:test|spec)\.[^./]+|\.test-support\.ts|\.d\.ts)$|(?:^|\/)(?:test|tests|e2e|__tests__|vendor|generated)\//u;
const SERVER_PACKAGE = /^@darkfactory\/[^/]+\/server(?:\/|$)/u;
const SERVER_SPECIFIERS: Readonly<Record<string, true>> = {
  "next/headers": true,
  "server-only": true,
};
const SERVER_FILE = /^apps\/[^/]+\/src\/(?:server\/|lib\/server-[^/]+$)/u;
const SERVICES = /^services\//u;
const SERVICE_CONTRACTS = /^services\/contracts\//u;
const WORKSPACE_SRC = /^(?:apps|packages)\/[^/]+\/src(?:\/|$)/u;
const PACKAGE_SRC_SPECIFIER = /^@darkfactory\/[^/]+\/src(?:\/|$)/u;
const API_CONTRACTS_PREFIX = "packages/api/src/contracts/";
const API_SERVER_PREFIX = "packages/api/src/server/";
const PACKAGE_MANIFEST = /^packages\/[^/]+\/package\.json$/u;
const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs"];

interface VendorSdkRule {
  readonly allowed: readonly RegExp[];
  readonly match: RegExp;
}

const VENDOR_SDK_RULES: readonly VendorSdkRule[] = [
  {
    allowed: [/^packages\/email\/src\/server\//u],
    match: /^resend(?:\/|$)/u,
  },
  {
    allowed: [/^packages\/db\/src\/server\//u, /^packages\/testkit\/src\//u],
    match: /^pg(?:\/|$)/u,
  },
  {
    allowed: [/^packages\/observability\/src\/server\/otel\.ts$/u],
    match: /^@opentelemetry\//u,
  },
  {
    allowed: [/^packages\/analytics\/src\/server\//u],
    match: /^posthog-(?:js|node)(?:\/|$)/u,
  },
  {
    allowed: [/^packages\/ai\/src\/server\//u],
    match: /^groq-sdk(?:\/|$)/u,
  },
];

const RULE_TEXT: Readonly<Record<BoundaryRule, string>> = {
  "apps-no-service-internals":
    "apps import a services/* internal; use services/contracts or a workspace package",
  "contracts-no-server-import":
    "API contracts must stay runtime-neutral and never import server, node:*, or database modules",
  "cross-package-src-import":
    "import workspace packages through their exports map, never another package's src/ path",
  "server-code-in-client":
    "a client module reaches server code; pass the data from a server component or an API route",
  "server-export-browser-poison":
    "every ./server* package export must declare a browser poison stub listed in sideEffects (after workerd/worker) that has no imports and throws",
  "vendor-sdk-outside-adapter":
    "vendor SDKs belong only inside their adapter directory (ARCHITECTURE.md)",
};

/** True for app source files this check reads (tests and type declarations excluded). */
export const isCheckedFile = (path: string): boolean =>
  path.startsWith("apps/") && SOURCE_FILE.test(path) && !TEST_FILE.test(path);

/** True for app or package non-test source files checked by workspace-wide rules. */
export const isWorkspaceSourceFile = (path: string): boolean =>
  (path.startsWith("apps/") || path.startsWith("packages/")) &&
  SOURCE_FILE.test(path) &&
  !TEST_FILE.test(path);

const workspaceKey = (path: string): string =>
  path.split("/").slice(0, 2).join("/");

interface ParsedModule {
  readonly client: boolean;
  readonly specifiers: readonly string[];
}

const isTypeOnlyImport = (node: ts.ImportDeclaration): boolean => {
  const clause = node.importClause;
  if (clause === undefined) return false;
  if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return true;
  const bindings = clause.namedBindings;
  return (
    clause.name === undefined &&
    bindings !== undefined &&
    ts.isNamedImports(bindings) &&
    bindings.elements.length > 0 &&
    bindings.elements.every((element) => element.isTypeOnly)
  );
};

const isTypeOnlyExport = (node: ts.ExportDeclaration): boolean => {
  const clause = node.exportClause;
  return (
    node.isTypeOnly ||
    (clause !== undefined &&
      ts.isNamedExports(clause) &&
      clause.elements.length > 0 &&
      clause.elements.every((element) => element.isTypeOnly))
  );
};

/** The "use client" directive and every runtime module specifier of one file. */
export const parseModule = (path: string, text: string): ParsedModule => {
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    false,
    path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  let client = false;
  for (const statement of source.statements) {
    if (
      !(
        ts.isExpressionStatement(statement) &&
        ts.isStringLiteral(statement.expression)
      )
    )
      break;
    if (statement.expression.text === "use client") client = true;
  }
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      !isTypeOnlyImport(node)
    )
      specifiers.push(node.moduleSpecifier.text);
    else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      !isTypeOnlyExport(node)
    )
      specifiers.push(node.moduleSpecifier.text);
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require")) &&
      node.arguments.length === 1 &&
      ts.isStringLiteralLike(node.arguments[0] as ts.Expression)
    )
      specifiers.push((node.arguments[0] as ts.StringLiteralLike).text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { client, specifiers };
};

/** The app file a relative specifier resolves to, or null when it is not a checked app file. */
const resolve = (
  files: ReadonlyMap<string, string>,
  path: string
): string | null => {
  const stem = path.replace(/\.(?:js|jsx|mjs)$/u, "");
  const candidates = [
    path,
    ...RESOLVE_EXTENSIONS.map((extension) => `${stem}${extension}`),
    ...RESOLVE_EXTENSIONS.map((extension) => `${path}/index${extension}`),
  ];
  return candidates.find((candidate) => files.has(candidate)) ?? null;
};

interface ImportGraph {
  /** Runtime imports of each module that resolve to another checked app file. */
  readonly edges: ReadonlyMap<string, readonly string[]>;
  readonly modules: ReadonlyMap<string, ParsedModule>;
  readonly serverFiles: ReadonlySet<string>;
  readonly serviceImports: readonly BoundaryViolation[];
}

const buildGraph = (files: ReadonlyMap<string, string>): ImportGraph => {
  const modules = new Map<string, ParsedModule>();
  for (const [path, text] of files) {
    if (isCheckedFile(path)) modules.set(path, parseModule(path, text));
  }
  const edges = new Map<string, string[]>();
  const serverFiles = new Set<string>();
  const serviceImports: BoundaryViolation[] = [];
  for (const [path, module] of modules) {
    if (SERVER_FILE.test(path) || module.specifiers.includes("server-only"))
      serverFiles.add(path);
    const out: string[] = [];
    for (const specifier of module.specifiers) {
      if (!specifier.startsWith(".")) continue;
      // Repository-relative path of the specifier, before extension resolution.
      const pointed = posix.normalize(
        posix.join(posix.dirname(path), specifier)
      );
      if (SERVICES.test(pointed) && !SERVICE_CONTRACTS.test(pointed))
        serviceImports.push({
          chain: [path],
          file: path,
          rule: "apps-no-service-internals",
          specifier,
        });
      const resolved = resolve(files, pointed);
      if (resolved !== null && modules.has(resolved)) out.push(resolved);
    }
    edges.set(path, out);
  }
  return { edges, modules, serverFiles, serviceImports };
};

/** Shortest runtime import chain from a client module to server code, or null. */
const serverChain = (
  graph: ImportGraph,
  start: string
): BoundaryViolation | null => {
  const parent = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  // Breadth-first (the loop also visits entries pushed while it runs).
  for (const current of queue) {
    const direct = graph.modules
      .get(current)
      ?.specifiers.find(
        (specifier) =>
          SERVER_PACKAGE.test(specifier) ||
          Object.hasOwn(SERVER_SPECIFIERS, specifier)
      );
    if (direct !== undefined || graph.serverFiles.has(current)) {
      // Every node the walk visits was pushed with a parent entry, so parent.get is defined
      // for each step; the root maps to null to end the loop.
      const chain: string[] = [];
      for (let step: string | null = current; step !== null; ) {
        chain.unshift(step);
        step = parent.get(step) ?? null;
      }
      return {
        chain,
        file: start,
        rule: "server-code-in-client",
        specifier: direct ?? current,
      };
    }
    // `edges` has an entry for every checked module, and the queue holds only checked
    // modules, so required() never throws here; it just narrows the type for the reader.
    for (const next of required(graph.edges.get(current), "edges entry")) {
      if (parent.has(next)) continue;
      parent.set(next, current);
      queue.push(next);
    }
  }
  return null;
};

const checkWorkspaceSourceRules = (
  path: string,
  module: ParsedModule
): BoundaryViolation[] => {
  const violations: BoundaryViolation[] = [];
  const ownWorkspace = workspaceKey(path);
  const inContracts = path.startsWith(API_CONTRACTS_PREFIX);
  for (const specifier of module.specifiers) {
    for (const vendor of VENDOR_SDK_RULES) {
      if (
        vendor.match.test(specifier) &&
        !vendor.allowed.some((allowed) => allowed.test(path))
      ) {
        violations.push({
          chain: [path],
          file: path,
          rule: "vendor-sdk-outside-adapter",
          specifier,
        });
      }
    }
    if (PACKAGE_SRC_SPECIFIER.test(specifier)) {
      violations.push({
        chain: [path],
        file: path,
        rule: "cross-package-src-import",
        specifier,
      });
    } else if (specifier.startsWith(".")) {
      const pointed = posix.normalize(
        posix.join(posix.dirname(path), specifier)
      );
      if (WORKSPACE_SRC.test(pointed) && workspaceKey(pointed) !== ownWorkspace)
        violations.push({
          chain: [path],
          file: path,
          rule: "cross-package-src-import",
          specifier,
        });
      if (inContracts && pointed.startsWith(API_SERVER_PREFIX))
        violations.push({
          chain: [path],
          file: path,
          rule: "contracts-no-server-import",
          specifier,
        });
    }
    if (
      inContracts &&
      (SERVER_PACKAGE.test(specifier) ||
        Object.hasOwn(SERVER_SPECIFIERS, specifier) ||
        specifier.startsWith("node:") ||
        specifier === "@darkfactory/db" ||
        specifier.startsWith("@darkfactory/db/"))
    ) {
      violations.push({
        chain: [path],
        file: path,
        rule: "contracts-no-server-import",
        specifier,
      });
    }
  }
  return violations;
};

const checkServerExportManifest = (
  manifestPath: string,
  text: string,
  files: ReadonlyMap<string, string>
): BoundaryViolation[] => {
  const parsed = JSON.parse(text) as {
    exports?: Readonly<Record<string, unknown>>;
    sideEffects?: unknown;
  };
  const exportsMap = parsed.exports;
  if (exportsMap === undefined) return [];
  const sideEffects = Array.isArray(parsed.sideEffects)
    ? parsed.sideEffects
    : [];
  const packageDir = posix.dirname(manifestPath);
  const violations: BoundaryViolation[] = [];
  for (const [subpath, target] of Object.entries(exportsMap)) {
    if (subpath !== "./server" && !subpath.startsWith("./server/")) continue;
    const record =
      typeof target === "object" && target !== null
        ? (target as Readonly<Record<string, unknown>>)
        : null;
    const browser = record === null ? undefined : record["browser"];
    if (typeof browser !== "string") {
      violations.push({
        chain: [manifestPath],
        file: manifestPath,
        rule: "server-export-browser-poison",
        specifier: `${subpath} (missing browser condition)`,
      });
      continue;
    }
    const keys = Object.keys(record as Readonly<Record<string, unknown>>);
    const browserIndex = keys.indexOf("browser");
    const badOrder = (["workerd", "worker"] as const).some((workerKey) => {
      const idx = keys.indexOf(workerKey);
      return idx > browserIndex;
    });
    const stubPath = posix.normalize(posix.join(packageDir, browser));
    const stubText = files.get(stubPath);
    const stubValid =
      stubText !== undefined &&
      !/^\s*import\s/mu.test(stubText) &&
      stubText.includes("throw new Error");
    if (badOrder || !sideEffects.includes(browser) || !stubValid) {
      violations.push({
        chain: [manifestPath],
        file: manifestPath,
        rule: "server-export-browser-poison",
        specifier: `${subpath} -> ${browser}`,
      });
    }
  }
  return violations;
};

/** Every boundary violation in `files` (repository-relative path to source text). */
export const findBoundaryViolations = (
  files: ReadonlyMap<string, string>
): BoundaryViolation[] => {
  const graph = buildGraph(files);
  const violations = [...graph.serviceImports];
  for (const [path, module] of graph.modules) {
    const found = module.client ? serverChain(graph, path) : null;
    if (found !== null) violations.push(found);
  }
  for (const [path, text] of files) {
    if (PACKAGE_MANIFEST.test(path)) {
      violations.push(...checkServerExportManifest(path, text, files));
      continue;
    }
    if (!isWorkspaceSourceFile(path)) continue;
    const parsed = graph.modules.get(path) ?? parseModule(path, text);
    violations.push(...checkWorkspaceSourceRules(path, parsed));
  }
  return violations.sort(
    (left, right) =>
      left.file.localeCompare(right.file) ||
      left.rule.localeCompare(right.rule) ||
      left.specifier.localeCompare(right.specifier)
  );
};

/** One readable line per violation, naming the rule. */
export const formatViolation = (violation: BoundaryViolation): string => {
  const via =
    violation.chain.length > 1 ? ` (via ${violation.chain.join(" -> ")})` : "";
  return `[${violation.rule}] ${violation.file}: imports ${violation.specifier}${via}: ${RULE_TEXT[violation.rule]}`;
};

/** Tracked app source files under `root`, with their text. */
export const readAppFiles = async (
  root: string
): Promise<Map<string, string>> => {
  const { stdout } = await execFileAsync(
    "git",
    ["ls-files", "-z", "--", "apps"],
    { cwd: root, maxBuffer: 64 * 1024 * 1024 }
  );
  const files = new Map<string, string>();
  for (const path of stdout.split("\0")) {
    if (isCheckedFile(path))
      files.set(path, await readFile(posix.join(root, path), "utf8"));
  }
  return files;
};

/** Tracked app/package source files and package manifests under `root`. */
export const readWorkspaceFiles = async (
  root: string
): Promise<Map<string, string>> => {
  const { stdout } = await execFileAsync(
    "git",
    ["ls-files", "-z", "--", "apps", "packages"],
    { cwd: root, maxBuffer: 64 * 1024 * 1024 }
  );
  const files = new Map<string, string>();
  for (const path of stdout.split("\0")) {
    if (isWorkspaceSourceFile(path) || PACKAGE_MANIFEST.test(path))
      files.set(path, await readFile(posix.join(root, path), "utf8"));
  }
  return files;
};

interface CliIo {
  readonly root: string;
  readonly stderr: { readonly write: (text: string) => unknown };
  readonly stdout: { readonly write: (text: string) => unknown };
}

/** CLI: exit 1 and one line per violation, else exit 0 with the file count. */
export const runImportBoundariesCli = async (io: CliIo): Promise<number> => {
  const files = await readWorkspaceFiles(io.root);
  const violations = findBoundaryViolations(files);
  if (violations.length > 0) {
    io.stderr.write(
      `import-boundaries: ${violations.length} violation(s)\n${violations.map(formatViolation).join("\n")}\n`
    );
    return 1;
  }
  let appCount = 0;
  let packageCount = 0;
  let manifestCount = 0;
  for (const path of files.keys()) {
    if (PACKAGE_MANIFEST.test(path)) manifestCount += 1;
    else if (isCheckedFile(path)) appCount += 1;
    else packageCount += 1;
  }
  io.stdout.write(
    `import-boundaries: clean (${appCount} app files, ${packageCount} package files, ${manifestCount} manifests)\n`
  );
  return 0;
};
