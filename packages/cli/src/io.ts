import process from "node:process";

export interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
}

export interface CliContext {
  io: CliIo;
  exitCode: number;
}

export function createDefaultCliIo(): CliIo {
  return {
    stdout: (chunk: string) => {
      process.stdout.write(chunk);
    },
    stderr: (chunk: string) => {
      process.stderr.write(chunk);
    },
  };
}

export function writeLine(io: CliIo, line = ""): void {
  io.stdout(`${line}\n`);
}

export function writeErrorLine(io: CliIo, line: string): void {
  io.stderr(`${line}\n`);
}

export function writeJson(io: CliIo, data: unknown): void {
  io.stdout(`${JSON.stringify(data, null, 2)}\n`);
}
