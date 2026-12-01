import crypto from "node:crypto";
import fs from "node:fs/promises";
import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import {
  analyzeDiffImpact,
  type BuildGraphDataOptions,
  buildGraphData,
  type GraphData,
  loadWiki,
  toPosixPath,
} from "@open-livex-wiki/core";
import { getGraphUiDistDir } from "@open-livex-wiki/graph-ui";
import pc from "picocolors";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";
import { resolveReposDirOption } from "../repo-utils.js";

export const GRAPH_SESSION_COOKIE_NAME = "olw_graph_session";

export interface GraphBuildCommandOptions {
  out?: string;
  reposDir?: string;
  wiki?: string;
  markdown?: boolean;
  json?: boolean;
}

export interface GraphBuildResult {
  ok: true;
  outDir: string;
  graphJsonPath: string;
  wikiName: string;
  staleCount: number;
  stats: GraphData["stats"];
}

export interface StartGraphServerOptions {
  wikiDir: string;
  port?: number;
  host?: string;
  allowRemote?: boolean;
  authToken?: string;
  reposDir?: string;
  uiDistDir?: string;
  includeMarkdown?: boolean;
}

export interface GraphServerHandle {
  server: Server;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? "application/octet-stream";
}

function isWithinRootPath(rootPath: string, candidatePath: string, allowEqual = false): boolean {
  const normRoot =
    process.platform === "win32" ? path.resolve(rootPath).toLowerCase() : path.resolve(rootPath);
  const normCandidate =
    process.platform === "win32"
      ? path.resolve(candidatePath).toLowerCase()
      : path.resolve(candidatePath);
  const rel = path.relative(normRoot, normCandidate);
  if (rel === "") {
    return allowEqual;
  }
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Returns `true` iff `host` is a loopback interface (`127.0.0.0/8`, `::1`, or `localhost`).
 */
export function isLoopbackHost(host: string): boolean {
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "0:0:0:0:0:0:0:1" ||
    /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(normalized)
  );
}

function timingSafeStringEqual(expected: string, provided: string): boolean {
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function parseCookieHeader(
  cookieHeader: string | undefined,
  targetName: string,
): string | undefined {
  if (!cookieHeader) {
    return undefined;
  }
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) {
      continue;
    }
    const name = part.slice(0, eqIdx).trim();
    if (name !== targetName) {
      continue;
    }
    const rawVal = part.slice(eqIdx + 1).trim();
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return rawVal;
    }
  }
  return undefined;
}

function authenticateGraphRequest(
  req: IncomingMessage,
  reqUrl: URL,
  expectedToken: string,
  expectedSessionCookie: string,
): { authorized: boolean; issueSessionCookie: boolean } {
  const authHeader = req.headers.authorization ?? "";
  let explicitProvided: string | undefined;
  if (/^bearer\s+/i.test(authHeader)) {
    explicitProvided = authHeader.replace(/^bearer\s+/i, "").trim();
  } else if (typeof req.headers["x-olw-token"] === "string") {
    explicitProvided = req.headers["x-olw-token"].trim();
  } else if (reqUrl.searchParams.has("token")) {
    explicitProvided = (reqUrl.searchParams.get("token") ?? "").trim();
  }

  if (explicitProvided !== undefined) {
    if (explicitProvided.length > 0 && timingSafeStringEqual(expectedToken, explicitProvided)) {
      return { authorized: true, issueSessionCookie: true };
    }
    return { authorized: false, issueSessionCookie: false };
  }

  const sessionCookie = parseCookieHeader(req.headers.cookie, GRAPH_SESSION_COOKIE_NAME);
  if (sessionCookie && timingSafeStringEqual(expectedSessionCookie, sessionCookie)) {
    return { authorized: true, issueSessionCookie: false };
  }

  return { authorized: false, issueSessionCookie: false };
}

async function assertValidGraphUiDistDir(uiDistDir: string): Promise<string> {
  const indexPath = path.join(uiDistDir, "index.html");
  try {
    const [dirStat, indexStat, dirReal, indexReal] = await Promise.all([
      fs.stat(uiDistDir),
      fs.stat(indexPath),
      fs.realpath(uiDistDir),
      fs.realpath(indexPath),
    ]);
    if (
      !dirStat.isDirectory() ||
      !indexStat.isFile() ||
      !isWithinRootPath(dirReal, indexReal, false)
    ) {
      throw new Error("Missing or escaping index.html");
    }
    return dirReal;
  } catch {
    throw new Error(
      `Graph UI static assets are missing or incomplete at "${uiDistDir}" (expected index.html). Run "pnpm --filter @open-livex-wiki/graph-ui build" first.`,
    );
  }
}

async function generateLiveGraphData(
  wikiDir: string,
  reposDir?: string,
  includeMarkdown = true,
): Promise<GraphData> {
  const wiki = await loadWiki(wikiDir, { strict: false });
  const staleSceneIds = new Set<string>();
  const unverifiedSceneIds = new Set<string>();
  const staleReasons: Record<string, string> = {};

  if (reposDir) {
    const impact = await analyzeDiffImpact(wiki, {
      reposDir: path.resolve(reposDir),
      includeDependents: true,
    });
    for (const scene of impact.impactedScenes) {
      if (scene.impactType === "direct" || scene.impactType === "dependent") {
        staleSceneIds.add(scene.sceneId);
        staleReasons[scene.sceneId] = scene.reasons.join("; ");
      } else if (scene.impactType === "unverified_source") {
        unverifiedSceneIds.add(scene.sceneId);
      }
    }
  }

  const buildOptions: BuildGraphDataOptions = {
    includeMarkdown,
    verifiedAgainstRepos: Boolean(reposDir),
    ...(staleSceneIds.size > 0 ? { staleSceneIds, staleReasons } : {}),
    ...(unverifiedSceneIds.size > 0 ? { unverifiedSceneIds } : {}),
  };

  return buildGraphData(wiki, buildOptions);
}

export async function buildGraphBundle(options: {
  wikiDir: string;
  outDir: string;
  reposDir?: string;
  uiDistDir?: string;
  includeMarkdown?: boolean;
}): Promise<GraphBuildResult> {
  const wikiDir = path.resolve(options.wikiDir);
  const outDir = path.resolve(options.outDir);
  const uiDistDir = path.resolve(options.uiDistDir ?? getGraphUiDistDir());
  const includeMarkdown = options.includeMarkdown ?? true;
  const effectiveReposDir = resolveReposDirOption(options.reposDir);

  await assertValidGraphUiDistDir(uiDistDir);

  const graphData = await generateLiveGraphData(wikiDir, effectiveReposDir, includeMarkdown);

  await fs.mkdir(outDir, { recursive: true });
  await fs.cp(uiDistDir, outDir, { recursive: true, force: true });

  const graphJsonPath = path.join(outDir, "graph.json");
  await fs.writeFile(graphJsonPath, `${JSON.stringify(graphData, null, 2)}\n`, "utf8");

  const staleCount = graphData.nodes.filter((n) => n.stale).length;

  return {
    ok: true,
    outDir,
    graphJsonPath,
    wikiName: graphData.wikiName,
    staleCount,
    stats: graphData.stats,
  };
}

export async function runGraphBuildCommand(
  options: GraphBuildCommandOptions,
  ctx: CliContext,
): Promise<void> {
  const wikiDir = path.resolve(options.wiki ?? process.cwd());
  const outDir = path.resolve(options.out ?? path.join(wikiDir, "dist-graph"));

  const result = await buildGraphBundle({
    wikiDir,
    outDir,
    reposDir: resolveReposDirOption(options.reposDir),
    includeMarkdown: options.markdown ?? true,
  });

  if (options.json) {
    writeJson(ctx.io, result);
    return;
  }

  writeLine(ctx.io, pc.green(`Built LiveX Wiki graph bundle in ${result.outDir}`));
  writeLine(
    ctx.io,
    pc.dim(
      `Wiki: ${result.wikiName} | Nodes: ${result.stats.totalNodes} (domains=${result.stats.domainCount}, scenes=${result.stats.sceneCount}, infra=${result.stats.infrastructureCount}) | Edges: ${result.stats.totalEdges} | Stale: ${result.staleCount}`,
    ),
  );
  writeLine(ctx.io, pc.dim(`graph.json: ${result.graphJsonPath}`));
}

const NODE_MARKDOWN_PREFIX = "/api/nodes/";
const NODE_MARKDOWN_SUFFIX = "/markdown";

async function handleGraphRequest(
  req: IncomingMessage,
  res: ServerResponse,
  wikiDir: string,
  uiDistDir: string,
  uiRootReal: string,
  reposDir?: string,
  includeMarkdown = true,
  authToken?: string,
  expectedSessionCookie?: string,
): Promise<void> {
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
    return;
  }

  const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");

  if (authToken && expectedSessionCookie) {
    const auth = authenticateGraphRequest(req, reqUrl, authToken, expectedSessionCookie);
    if (!auth.authorized) {
      res.writeHead(401, {
        "Content-Type": "application/json; charset=utf-8",
        "WWW-Authenticate": 'Bearer realm="open-livex-wiki"',
      });
      res.end(method === "HEAD" ? undefined : JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    if (auth.issueSessionCookie) {
      res.setHeader(
        "Set-Cookie",
        `${GRAPH_SESSION_COOKIE_NAME}=${expectedSessionCookie}; HttpOnly; SameSite=Strict; Path=/`,
      );
    }
  }

  if (
    reqUrl.pathname.startsWith(NODE_MARKDOWN_PREFIX) &&
    reqUrl.pathname.endsWith(NODE_MARKDOWN_SUFFIX) &&
    reqUrl.pathname.length > NODE_MARKDOWN_PREFIX.length + NODE_MARKDOWN_SUFFIX.length
  ) {
    const rawEncodedId = reqUrl.pathname.slice(
      NODE_MARKDOWN_PREFIX.length,
      -NODE_MARKDOWN_SUFFIX.length,
    );
    let nodeId: string;
    try {
      nodeId = toPosixPath(decodeURIComponent(rawEncodedId).trim());
    } catch {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Invalid encoded node ID" }));
      return;
    }

    try {
      const wiki = await loadWiki(wikiDir, { strict: false });
      const domain = wiki.domains.get(nodeId);
      if (domain) {
        const body = `${JSON.stringify({ id: domain.domainId, markdown: domain.content.trim() })}\n`;
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(method === "HEAD" ? undefined : body);
        return;
      }

      const scene = wiki.scenes.get(nodeId);
      if (scene) {
        const body = `${JSON.stringify({ id: scene.id, markdown: scene.content.trim() })}\n`;
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(method === "HEAD" ? undefined : body);
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        method === "HEAD"
          ? undefined
          : JSON.stringify({ error: `Node "${nodeId}" not found`, id: nodeId }),
      );
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  let pathname: string;
  try {
    pathname = decodeURIComponent(reqUrl.pathname);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }

  if (pathname === "/graph.json") {
    try {
      const graphData = await generateLiveGraphData(wikiDir, reposDir, includeMarkdown);
      const body = `${JSON.stringify(graphData, null, 2)}\n`;
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(method === "HEAD" ? undefined : body);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  const normalizedRoot = path.resolve(uiDistDir);
  const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const resolvedPath = path.resolve(normalizedRoot, relPath);

  if (!isWithinRootPath(normalizedRoot, resolvedPath, true)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  let fileToServe = resolvedPath;
  try {
    const resolvedReal = await fs.realpath(fileToServe);
    if (!isWithinRootPath(uiRootReal, resolvedReal, true)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
    const stat = await fs.stat(resolvedReal);
    fileToServe = stat.isDirectory() ? path.join(resolvedReal, "index.html") : resolvedReal;
  } catch {
    // Check whether any existing ancestor directory is a symlink/junction escaping uiRootReal
    let ancestor = path.dirname(resolvedPath);
    while (isWithinRootPath(normalizedRoot, ancestor, false)) {
      try {
        const ancestorReal = await fs.realpath(ancestor);
        if (!isWithinRootPath(uiRootReal, ancestorReal, true)) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Forbidden");
          return;
        }
        break;
      } catch {
        ancestor = path.dirname(ancestor);
      }
    }

    // Also check if resolvedPath itself is a dangling symlink pointing outside uiRootReal
    try {
      const lstat = await fs.lstat(resolvedPath);
      if (lstat.isSymbolicLink()) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }
    } catch {
      // Path genuinely does not exist
    }

    if (pathname === "/favicon.ico") {
      res.writeHead(204, { "Cache-Control": authToken ? "no-store" : "public, max-age=86400" });
      res.end();
      return;
    }
    // SPA fallback for routes without a file extension
    if (!path.extname(relPath)) {
      fileToServe = path.join(uiRootReal, "index.html");
    } else {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
  }

  try {
    const finalRealPath = await fs.realpath(fileToServe);
    if (!isWithinRootPath(uiRootReal, finalRealPath, false)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
    const content = await fs.readFile(finalRealPath);
    const cacheHeader = authToken
      ? "private, no-cache"
      : path.basename(finalRealPath) === "index.html"
        ? "no-cache"
        : "public, max-age=3600";
    res.writeHead(200, {
      "Content-Type": getMimeType(finalRealPath),
      "Cache-Control": cacheHeader,
    });
    res.end(method === "HEAD" ? undefined : content);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  }
}

export async function startGraphServer(
  options: StartGraphServerOptions,
): Promise<GraphServerHandle> {
  const wikiDir = path.resolve(options.wikiDir);
  const uiDistDir = path.resolve(options.uiDistDir ?? getGraphUiDistDir());
  const host = (options.host ?? "127.0.0.1").trim() || "127.0.0.1";
  const requestedPort = options.port ?? 4173;
  const includeMarkdown = options.includeMarkdown ?? true;
  const authToken = (options.authToken ?? process.env.OLW_GRAPH_TOKEN ?? "").trim() || undefined;
  const sessionSecretKey = crypto.randomBytes(32);
  const expectedSessionCookie = authToken
    ? crypto.createHmac("sha256", sessionSecretKey).update(authToken, "utf8").digest("hex")
    : undefined;

  if (!isLoopbackHost(host) && !options.allowRemote) {
    throw new Error(
      `Refusing to bind Graph Server to non-loopback host "${host}" without --allow-remote (exposes /graph.json and wiki Markdown over the network). Pass --allow-remote (and optionally --token <secret> or OLW_GRAPH_TOKEN) to confirm.`,
    );
  }

  const uiRootReal = await assertValidGraphUiDistDir(uiDistDir);
  const effectiveReposDir = resolveReposDirOption(options.reposDir);

  const server = http.createServer((req, res) => {
    void handleGraphRequest(
      req,
      res,
      wikiDir,
      uiDistDir,
      uiRootReal,
      effectiveReposDir,
      includeMarkdown,
      authToken,
      expectedSessionCookie,
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo | null;
  const port = address?.port ?? requestedPort;
  const url = `http://${host}:${port}`;

  return {
    server,
    host,
    port,
    url,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      }),
  };
}

export interface GraphServeCommandOptions {
  port?: string | number;
  host?: string;
  allowRemote?: boolean;
  token?: string;
  authToken?: string;
  reposDir?: string;
  wiki?: string;
  markdown?: boolean;
}

export async function runGraphServeCommand(
  options: GraphServeCommandOptions,
  ctx: CliContext,
): Promise<void> {
  const wikiDir = path.resolve(options.wiki ?? process.cwd());
  const host = (options.host ?? "127.0.0.1").trim() || "127.0.0.1";
  const parsedPort =
    typeof options.port === "number"
      ? options.port
      : options.port !== undefined
        ? Number.parseInt(options.port, 10)
        : 4173;

  if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
    writeErrorLine(ctx.io, pc.red(`Error: Invalid --port "${options.port}".`));
    ctx.exitCode = 1;
    return;
  }

  if (!isLoopbackHost(host) && !options.allowRemote) {
    writeErrorLine(
      ctx.io,
      pc.red(
        `Error: Refusing to bind Graph Server to non-loopback host "${host}" without --allow-remote. Pass --allow-remote (and optionally --token <secret> or OLW_GRAPH_TOKEN) to expose the server on a network interface.`,
      ),
    );
    ctx.exitCode = 1;
    return;
  }

  const effectiveToken =
    (options.token ?? options.authToken ?? process.env.OLW_GRAPH_TOKEN ?? "").trim() || undefined;
  if (!isLoopbackHost(host) && options.allowRemote) {
    writeErrorLine(
      ctx.io,
      pc.yellow(
        `[SECURITY WARNING] Binding Graph Server to non-loopback interface "${host}" (--allow-remote). ${
          effectiveToken
            ? "Bearer/query/cookie token authentication is enabled."
            : "No --token / OLW_GRAPH_TOKEN is set — wiki graph & Markdown are unauthenticated on this network!"
        }`,
      ),
    );
  }

  const handle = await startGraphServer({
    wikiDir,
    host,
    port: parsedPort,
    allowRemote: options.allowRemote,
    authToken: effectiveToken,
    reposDir: resolveReposDirOption(options.reposDir),
    includeMarkdown: options.markdown ?? true,
  });

  writeLine(ctx.io, pc.green(`Open LiveX Wiki Graph Viewer running at ${pc.bold(handle.url)}`));
  writeLine(ctx.io, pc.dim(`Wiki: ${wikiDir} | Live data: ${handle.url}/graph.json`));
  writeLine(ctx.io, pc.dim("Press Ctrl+C to stop."));

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      void handle.close().finally(resolve);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
}
