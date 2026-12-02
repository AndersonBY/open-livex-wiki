import { escapeRegExp } from "./regexp.js";

export const KEBAB_CASE_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const SCENE_REF_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const COMMIT_SHA_REGEX = /^[0-9a-f]{7,40}$/i;

export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

/**
 * Normalizes filesystem path separators (`\`) to POSIX forward slashes (`/`).
 */
export function toPosixPath(p: string): string {
  return p.replace(/\\/g, "/");
}

function hasAsciiControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Returns `true` iff `rawPath` is a non-empty relative path strictly contained inside a root
 * directory (rejects POSIX/Windows absolute paths, UNC paths, NUL/control chars, `.` root alias,
 * and `..` traversal segments). Browser-safe (zero `node:*` imports).
 */
export function isSafeContainedRelativePath(rawPath: string): boolean {
  if (typeof rawPath !== "string") {
    return false;
  }
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || hasAsciiControlChars(trimmed)) {
    return false;
  }
  const posix = toPosixPath(trimmed);
  if (posix.startsWith("/") || /^[a-zA-Z]:/.test(posix)) {
    return false;
  }
  const rawSegments = posix.split("/");
  let meaningfulCount = 0;
  for (const seg of rawSegments) {
    if (seg === "..") {
      return false;
    }
    if (seg.length > 0 && seg !== ".") {
      meaningfulCount += 1;
    }
  }
  return meaningfulCount > 0;
}

function globToRegExp(globPattern: string): RegExp {
  let regexStr = "^";
  let i = 0;

  while (i < globPattern.length) {
    const ch = globPattern[i]!;
    if (ch === "*") {
      if (globPattern[i + 1] === "*") {
        if (globPattern[i + 2] === "/") {
          // `**/` matches zero or more directories
          regexStr += "(?:.+/)?";
          i += 3;
          continue;
        }
        if (i > 0 && globPattern[i - 1] === "/" && i + 2 === globPattern.length) {
          // Trailing `/**` matches anything inside directory
          regexStr += ".*";
          i += 2;
          continue;
        }
        regexStr += ".*";
        i += 2;
        continue;
      }
      regexStr += "[^/]*";
      i += 1;
      continue;
    }

    if (ch === "?") {
      regexStr += "[^/]";
      i += 1;
      continue;
    }

    if (ch === "{") {
      const closeBrace = globPattern.indexOf("}", i + 1);
      if (closeBrace !== -1) {
        const alternatives = globPattern
          .slice(i + 1, closeBrace)
          .split(",")
          .map((alt) => escapeRegExp(alt.trim()));
        regexStr += `(?:${alternatives.join("|")})`;
        i = closeBrace + 1;
        continue;
      }
    }

    regexStr += escapeRegExp(ch);
    i += 1;
  }

  regexStr += "$";
  return new RegExp(regexStr);
}

/**
 * Matches a POSIX-normalized changed file path against optional `RepositoryRef.paths`
 * entries, supporting both directory/file prefixes (`src/checkin`) and globs (`src/checkin/**`, `*.yaml`).
 */
export function matchesWatchPaths(changedFile: string, watchPaths?: string[]): boolean {
  if (!watchPaths || watchPaths.length === 0) {
    return true;
  }

  const normalizedChanged = toPosixPath(changedFile).replace(/^(?:\.\/|\/)+/, "");

  return watchPaths.some((rawPattern) => {
    const normalizedPattern = toPosixPath(rawPattern)
      .trim()
      .replace(/^(?:\.\/|\/)+/, "")
      .replace(/\/+$/, "");

    if (!normalizedPattern || normalizedPattern === "." || normalizedPattern === "**") {
      return true;
    }

    if (/[*?[{]/.test(normalizedPattern)) {
      if (normalizedPattern.endsWith("/**")) {
        const baseDir = normalizedPattern.slice(0, -3).replace(/\/+$/, "");
        if (
          !baseDir ||
          normalizedChanged === baseDir ||
          normalizedChanged.startsWith(`${baseDir}/`)
        ) {
          return true;
        }
      }
      return globToRegExp(normalizedPattern).test(normalizedChanged);
    }

    return (
      normalizedChanged === normalizedPattern ||
      normalizedChanged.startsWith(`${normalizedPattern}/`)
    );
  });
}

/**
 * Strips embedded credentials (`username` / `password` / PAT tokens) from Git remote URLs
 * so sanitized URLs are safe to persist in `wiki.config.yaml`, frontmatter, JSON, and logs.
 * Browser-safe (zero `node:*` imports).
 *
 * - For `http://`, `https://`, `ssh://`, `git://` (and `git+...://`) URLs: parses via `new URL(...)`,
 *   clears `username` and `password`, and returns the clean URL string.
 * - For SCP-style SSH URLs (`user@host:path` or `user:secret@host:path`): preserves `user@host:path`
 *   (e.g. `git@github.com:org/repo.git`) while stripping `:secret`!
 */
export function sanitizeGitRemoteUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string") {
    return "";
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return "";
  }

  // 1. Standard scheme:// URLs (http://, https://, ssh://, git://, git+https://, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      parsed.username = "";
      parsed.password = "";
      return parsed.toString();
    } catch {
      return trimmed.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)(?:[^@/\s]+@)+/, "$1");
    }
  }

  // 2. SCP-style SSH URLs: [user[:secret]@]host:path (excluding Windows drive paths like E:\... or C:/...)
  if (!/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    const scpWithUser = /^([^@/\s]*)@([a-zA-Z0-9.-]+|\[[^\]]+\]):(.+)$/.exec(trimmed);
    if (scpWithUser) {
      const rawUserInfo = scpWithUser[1] ?? "";
      const host = scpWithUser[2] ?? "";
      const repoPath = scpWithUser[3] ?? "";
      const cleanUser = (rawUserInfo.split(":")[0] ?? "").trim();
      return cleanUser ? `${cleanUser}@${host}:${repoPath}` : `${host}:${repoPath}`;
    }
  }

  return trimmed;
}

function decodeUriPathSafe(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

function isDefaultPortForScheme(baseScheme: string, port: string): boolean {
  return (
    (baseScheme === "http" && port === "80") ||
    (baseScheme === "https" && port === "443") ||
    (baseScheme === "ssh" && port === "22") ||
    (baseScheme === "git" && port === "9418")
  );
}

/**
 * Normalizes a Git remote URL or `<org>/<repo>` identifier into a canonical lowercase key
 * so SSH (`git@host:group/sub/repo.git`), HTTPS (`https://host/group/sub/repo.git`), and `ssh://`
 * URLs compare identically (`host/group/sub/repo`), while preserving explicit non-default ports
 * (`host:port/group/sub/repo`) and full multi-segment namespace paths.
 */
export function normalizeGitUrlKey(url: string): string {
  const sanitized = sanitizeGitRemoteUrl(url);
  if (!sanitized) {
    return "";
  }

  // 1. Standard protocol URLs: https://, http://, ssh://, git://, git+https://, git+ssh://
  const schemeMatch = /^(?:git\+)?(https?|ssh|git):\/\//i.exec(sanitized);
  if (schemeMatch?.[1]) {
    const baseScheme = schemeMatch[1].toLowerCase();
    try {
      const parsed = new URL(sanitized);
      const hostname = parsed.hostname.toLowerCase();
      const port = parsed.port;
      const hostPart =
        port && !isDefaultPortForScheme(baseScheme, port) ? `${hostname}:${port}` : hostname;
      const repoPath = toPosixPath(decodeUriPathSafe(parsed.pathname))
        .replace(/^\/+|\/+$/g, "")
        .replace(/\.git$/i, "")
        .toLowerCase();
      return repoPath ? `${hostPart}/${repoPath}` : hostPart;
    } catch {
      const protoFallback =
        /^(?:git\+)?(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::(\d+))?\/(.+)$/i.exec(
          sanitized,
        );
      if (protoFallback?.[1] && protoFallback[3]) {
        const hostname = protoFallback[1].toLowerCase();
        const port = protoFallback[2] ?? "";
        const hostPart =
          port && !isDefaultPortForScheme(baseScheme, port) ? `${hostname}:${port}` : hostname;
        const repoPath = toPosixPath(protoFallback[3])
          .replace(/^\/+|\/+$/g, "")
          .replace(/\.git$/i, "")
          .toLowerCase();
        return repoPath ? `${hostPart}/${repoPath}` : hostPart;
      }
    }
  }

  // 2. Already-normalized `host:port/namespace/repo` key (without `user@`): keep `:port` intact!
  if (!sanitized.includes("@") && /^[a-zA-Z0-9.-]+\.[a-zA-Z0-9-]+:\d+\/.+$/.test(sanitized)) {
    const idx = sanitized.indexOf("/");
    const hostPort = sanitized.slice(0, idx).toLowerCase();
    const repoPath = toPosixPath(sanitized.slice(idx + 1))
      .replace(/^\/+|\/+$/g, "")
      .replace(/\.git$/i, "")
      .toLowerCase();
    return repoPath ? `${hostPort}/${repoPath}` : hostPort;
  }

  // 3. SCP-style SSH URLs: git@host:group/subgroup/repo.git (excluding Windows drive paths like E:\... or C:/...)
  if (!/^[a-zA-Z]:[\\/]/.test(sanitized)) {
    const scpMatch = /^(?:[^@/\s]+@)?([a-zA-Z0-9.-]+\.[a-zA-Z0-9-]+):(.+)$/.exec(sanitized);
    if (scpMatch?.[1] && scpMatch[2]) {
      const host = scpMatch[1].toLowerCase();
      const repoPath = toPosixPath(scpMatch[2])
        .replace(/^\/+|\/+$/g, "")
        .replace(/\.git$/i, "")
        .toLowerCase();
      return repoPath ? `${host}/${repoPath}` : host;
    }
  }

  // 4. Plain `<org>/<repo>` or `<group>/<subgroup>/<repo>` identifier
  return toPosixPath(sanitized)
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
}
