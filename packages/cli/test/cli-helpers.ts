import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type CliIo, runCli } from "../src/index.js";

export const execFileAsync = promisify(execFile);

export async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "commit.gpgsign=false", ...args], { cwd });
  return stdout.trim();
}

export async function invokeCli(args: string[]): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
  };
  const exitCode = await runCli(args, { io, from: "user" });
  return { exitCode, stdout, stderr };
}
