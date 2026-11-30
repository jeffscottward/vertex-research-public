// What: import boundary check for the apps (card trust-layers-checks, 2026-11-29). Two rules:
// - apps-no-service-internals: a file under apps/* imports a module under services/*. The native
//   services are separately deployed Python and Rust products; apps reach them through the
//   versioned contracts in services/contracts or through a workspace package, never their internals.
// - server-code-in-client: a client module ("use client") reaches server code through its runtime
//   imports, directly or through other app files. Server code is a workspace `/server` entry,
//   `server-only`, `next/headers`, a file under apps/*/src/server, an apps/*/src/lib/server-*.ts
//   file, or a file that imports `server-only`. Type-only imports do not count.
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
  | "server-code-in-client";

export interface BoundaryViolation {
  /** Import chain from the offending file to the server module (server-code-in-client only). */
  readonly chain: readonly string[];
  readonly file: string;
  readonly rule: BoundaryRule;
  readonly specifier: string;
}

const SOURCE_FILE = /\.(?:ts|tsx|js|jsx|mts|mjs|cts|cjs)$/u;
const TEST_FILE =
  /(?:\.(?:test|spec)\.[^./]+|\.test-support\.ts|\.d\.ts)$|(?:^|\/)(?:test|tests|e2e|__tests__)\//u;
const SERVER_PACKAGE = /^@darkfactory\/[^/]+\/server(?:\/|$)/u;
const SERVER_SPECIFIERS: Readonly<Record<string, true>> = {
  "next/headers": true,
  "server-only": true,
};
const SERVER_FILE = /^apps\/[^/]+\/src\/(?:server\/|lib\/server-[^/]+$)/u;
const SERVICES = /^services\//u;
const SERVICE_CONTRACTS = /^services\/contracts\//u;
const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs"];

const RULE_TEXT: Readonly<Record<BoundaryRule, string>> = {
  "apps-no-service-internals":
    "apps import a services/* internal; use services/contracts or a workspace package",
  "server-code-in-client":
    "a client module reaches server code; pass the data from a server component or an API route",
};

/** True for app source files this check reads (tests and type declarations excluded). */
export const isCheckedFile = (path: string): boolean =>
  path.startsWith("apps/") && SOURCE_FILE.test(path) && !TEST_FILE.test(path);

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

interface CliIo {
  readonly root: string;
  readonly stderr: { readonly write: (text: string) => unknown };
  readonly stdout: { readonly write: (text: string) => unknown };
}

/** CLI: exit 1 and one line per violation, else exit 0 with the file count. */
export const runImportBoundariesCli = async (io: CliIo): Promise<number> => {
  const files = await readAppFiles(io.root);
  const violations = findBoundaryViolations(files);
  if (violations.length > 0) {
    io.stderr.write(
      `import-boundaries: ${violations.length} violation(s)\n${violations.map(formatViolation).join("\n")}\n`
    );
    return 1;
  }
  io.stdout.write(`import-boundaries: clean (${files.size} app files)\n`);
  return 0;
};
