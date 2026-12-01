#!/usr/bin/env node
import process from "node:process";
import { runCli } from "./index.js";

const exitCode = await runCli(process.argv);
if (exitCode !== 0) {
  process.exitCode = exitCode;
}
