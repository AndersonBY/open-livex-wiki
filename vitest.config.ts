import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "@open-livex-wiki/mcp/pdf-runtime",
        replacement: path.resolve(rootDir, "packages/mcp/src/pdf-runtime.ts"),
      },
      {
        find: /^@open-livex-wiki\/core\/browser$/,
        replacement: path.resolve(rootDir, "packages/core/src/browser.ts"),
      },
      {
        find: /^@open-livex-wiki\/core$/,
        replacement: path.resolve(rootDir, "packages/core/src/index.ts"),
      },
      {
        find: /^@open-livex-wiki\/mcp$/,
        replacement: path.resolve(rootDir, "packages/mcp/src/index.ts"),
      },
      {
        find: /^@open-livex-wiki\/eval$/,
        replacement: path.resolve(rootDir, "packages/eval/src/index.ts"),
      },
      {
        find: /^@open-livex-wiki\/graph-ui$/,
        replacement: path.resolve(rootDir, "packages/graph-ui/src/index.ts"),
      },
    ],
  },
  test: {
    include: [
      "packages/*/test/**/*.test.ts",
      "packages/*/test/**/*.test.tsx",
      "packages/*/src/**/*.test.ts",
      "packages/*/src/**/*.test.tsx",
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "**/dist-lib/**", "ref/**"],
    environment: "node",
    maxWorkers: Math.min(6, Math.max(1, os.availableParallelism())),
    testTimeout: 60000,
  },
});
