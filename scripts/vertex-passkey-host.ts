#!/usr/bin/env bun
import { runPasskeyHostCli } from "./vertex-passkey/cli.ts";

process.exitCode = await runPasskeyHostCli();
