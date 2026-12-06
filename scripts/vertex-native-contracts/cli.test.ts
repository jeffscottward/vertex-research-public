import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  runVertexContractsCli,
  VERTEX_CONTRACT_COMMANDS,
  type VertexContractCommands,
} from "./cli.ts";
import { runNativeContractFixtureCli } from "./export-fixtures.ts";
import { runNativeProofFixtureCli } from "./export-proof-fixtures.ts";
import { runNativeContractGeneratorCli } from "./generate.ts";

const fakeCommands = () => {
  const generate = vi.fn(async () => 0);
  const fixtures = vi.fn(async () => 0);
  const proofFixtures = vi.fn(async () => 3);
  const commands: VertexContractCommands = {
    fixtures,
    generate,
    "proof-fixtures": proofFixtures,
  };
  return { commands, fixtures, generate, proofFixtures };
};

describe("vertex native contracts CLI", () => {
  it("binds each subcommand to its exclusive-output writer", () => {
    expect(VERTEX_CONTRACT_COMMANDS).toEqual({
      fixtures: runNativeContractFixtureCli,
      generate: runNativeContractGeneratorCli,
      "proof-fixtures": runNativeProofFixtureCli,
    });
  });

  it("forwards only the remaining arguments to the selected command", async () => {
    const { commands, generate, fixtures, proofFixtures } = fakeCommands();
    const writeError = vi.fn();
    expect(
      await runVertexContractsCli(
        ["generate", "--output", "/tmp/bundle.json"],
        writeError,
        commands
      )
    ).toBe(0);
    expect(generate).toHaveBeenCalledWith(["--output", "/tmp/bundle.json"]);
    expect(
      await runVertexContractsCli(["proof-fixtures"], writeError, commands)
    ).toBe(3);
    expect(proofFixtures).toHaveBeenCalledWith([]);
    expect(fixtures).not.toHaveBeenCalled();
    expect(writeError).not.toHaveBeenCalled();
  });

  it.each([
    [[]],
    [["unknown"]],
    [["toString"]],
    [["--output", "/tmp/bundle.json"]],
  ])("rejects %j with usage and exit code 2", async (arguments_) => {
    const { commands, generate, fixtures, proofFixtures } = fakeCommands();
    const writeError = vi.fn();
    expect(await runVertexContractsCli(arguments_, writeError, commands)).toBe(
      2
    );
    expect(writeError).toHaveBeenCalledWith(
      expect.stringContaining("Usage: vertex-contracts.ts")
    );
    for (const command of [generate, fixtures, proofFixtures]) {
      expect(command).not.toHaveBeenCalled();
    }
  });

  it("validates CLI args and writes contract and proof fixtures exclusively", async () => {
    await expect(runNativeContractFixtureCli([])).rejects.toThrow(TypeError);
    await expect(
      runNativeContractFixtureCli(["--bad", "/tmp/x.json"])
    ).rejects.toThrow(TypeError);
    await expect(runNativeContractFixtureCli(["--output", ""])).rejects.toThrow(
      TypeError
    );

    await expect(runNativeProofFixtureCli([])).rejects.toThrow(TypeError);
    await expect(
      runNativeProofFixtureCli(["--bad", "/tmp/x.json"])
    ).rejects.toThrow(TypeError);
    await expect(runNativeProofFixtureCli(["--output", ""])).rejects.toThrow(
      TypeError
    );

    const dir = await mkdtemp(join(tmpdir(), "vertex-native-cli-"));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const proofOut = join(dir, "proof-fixtures.json");
      expect(await runNativeProofFixtureCli(["--output", proofOut])).toBe(0);
      expect(JSON.parse(await readFile(proofOut, "utf8"))).toHaveProperty(
        "cases"
      );
    } finally {
      logSpy.mockRestore();
      await rm(dir, { force: true, recursive: true });
    }
  });
});
