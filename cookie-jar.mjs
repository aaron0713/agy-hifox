import fs from "node:fs/promises";
import path from "node:path";

const CSRF_COOKIE_NAMES = ["csrfToken", "staging.csrfToken", "sharkly_csrf"];

function defaultCookiePath(requestPath) {
  if (!requestPath || !requestPath.startsWith("/")) {
    return "/";
  }
  if (requestPath === "/") {
    return "/";
  }
  const lastSlash = requestPath.lastIndexOf("/");
  return lastSlash <= 0 ? "/" : requestPath.slice(0, lastSlash);
}

function domainMatches(requestHost, cookieDomain, hostOnly) {
  const host = requestHost.toLowerCase();
  const domain = cookieDomain.toLowerCase();
  if (hostOnly) {
    return host === domain;
  }
  return host === domain || host.endsWith(`.${domain}`);
}

function pathMatches(requestPath, cookiePath) {
  const pathname = requestPath || "/";
  if (cookiePath === "/") {
    return true;
  }
  if (pathname === cookiePath) {
    return true;
  }
  const prefix = cookiePath.endsWith("/") ? cookiePath : `${cookiePath}/`;
  return pathname.startsWith(prefix);
}

function parseSetCookie(rawHeader, requestHost, requestPath) {
  if (!rawHeader || typeof rawHeader !== "string") {
    return null;
  }
  const parts = rawHeader.split(";");
  const nameValue = parts.shift()?.trim();
  if (!nameValue) {
    return null;
  }
  const eqIdx = nameValue.indexOf("=");
  if (eqIdx <= 0) {
    return null;
  }
  const name = nameValue.slice(0, eqIdx).trim();
  const value = nameValue.slice(eqIdx + 1).trim();

  let domain = requestHost.toLowerCase();
  let hostOnly = true;
  let cookiePath = defaultCookiePath(requestPath);
  let expires = null;
  let maxAgeSeen = false;
  let httpOnly = false;
  let secure = false;

  for (const rawAttr of parts) {
    const attr = rawAttr.trim();
    if (!attr) {
      continue;
    }
    const attrEq = attr.indexOf("=");
    const attrName = (attrEq === -1 ? attr : attr.slice(0, attrEq))
      .trim()
      .toLowerCase();
    const attrVal = attrEq === -1 ? "" : attr.slice(attrEq + 1).trim();

    if (attrName === "domain" && attrVal) {
      const normalized = attrVal.replace(/^\.+/, "").toLowerCase();
      if (normalized && domainMatches(requestHost, normalized, false)) {
        domain = normalized;
        hostOnly = false;
      } else if (normalized) {
        // Reject cookies for unrelated domains per RFC 6265.
        return null;
      }
    } else if (attrName === "path" && attrVal.startsWith("/")) {
      cookiePath = attrVal;
    } else if (attrName === "max-age") {
      const seconds = Number.parseInt(attrVal, 10);
      if (!Number.isNaN(seconds)) {
        maxAgeSeen = true;
        expires = seconds <= 0 ? 0 : Date.now() + seconds * 1000;
      }
    } else if (attrName === "expires" && !maxAgeSeen) {
      const parsed = Date.parse(attrVal);
      if (!Number.isNaN(parsed)) {
        expires = parsed;
      }
    } else if (attrName === "httponly") {
      httpOnly = true;
    } else if (attrName === "secure") {
      secure = true;
    }
  }

  return {
    name,
    value,
    domain,
    hostOnly,
    path: cookiePath,
    expires,
    httpOnly,
    secure,
  };
}

/**
 * Persistent RFC-style cookie jar stored atomically on disk.
 */
export class CookieJar {
  constructor(filePath) {
    this.filePath = filePath;
    this.cookies = new Map();
    this.saveQueue = Promise.resolve();
  }

  #key(cookie) {
    return `${cookie.name}\0${cookie.domain}\0${cookie.path}`;
  }

  #pruneExpired() {
    const now = Date.now();
    let changed = false;
    for (const [key, cookie] of this.cookies.entries()) {
      if (cookie.expires !== null && cookie.expires <= now) {
        this.cookies.delete(key);
        changed = true;
      }
    }
    return changed;
  }

  async load() {
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.cookies.clear();
        for (const entry of parsed) {
          if (
            entry &&
            typeof entry.name === "string" &&
            typeof entry.domain === "string" &&
            typeof entry.path === "string"
          ) {
            this.cookies.set(this.#key(entry), entry);
          }
        }
        this.#pruneExpired();
      }
    } catch (error) {
      if (error?.code !== "ENOENT") {
        // Ignore corrupt/unreadable cookie store and start clean.
        this.cookies.clear();
      }
    }
  }

  async save() {
    const task = this.saveQueue.then(async () => {
      this.#pruneExpired();
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const tmpPath = `${this.filePath}.tmp`;
      const serialized = JSON.stringify([...this.cookies.values()], null, 2);
      await fs.writeFile(tmpPath, serialized, { mode: 0o600 });
      await fs.rename(tmpPath, this.filePath);
    });
    this.saveQueue = task.catch(() => {});
    return task;
  }

  async setFromHeaders(requestHost, requestPath, setCookieHeaders) {
    if (!Array.isArray(setCookieHeaders) || setCookieHeaders.length === 0) {
      return false;
    }
    let changed = false;
    const now = Date.now();

    for (const rawHeader of setCookieHeaders) {
      const parsed = parseSetCookie(rawHeader, requestHost, requestPath);
      if (!parsed) {
        continue;
      }
      const key = this.#key(parsed);
      if (parsed.expires !== null && parsed.expires <= now) {
        if (this.cookies.delete(key)) {
          changed = true;
        }
      } else {
        this.cookies.set(key, parsed);
        changed = true;
      }
    }

    if (changed) {
      await this.save();
    }
    return changed;
  }

  getCookies(hostname, pathname = "/") {
    this.#pruneExpired();
    const matched = [];
    for (const cookie of this.cookies.values()) {
      if (
        domainMatches(hostname, cookie.domain, cookie.hostOnly) &&
        pathMatches(pathname, cookie.path)
      ) {
        matched.push(cookie);
      }
    }
    matched.sort((a, b) => b.path.length - a.path.length);
    return matched;
  }

  getCookieHeader(hostname, pathname = "/") {
    return this.getCookies(hostname, pathname)
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  }

  getCsrfToken(hostname) {
    const cookies = this.getCookies(hostname, "/");
    for (const name of CSRF_COOKIE_NAMES) {
      const match = cookies.find((c) => c.name === name && c.value);
      if (match) {
        return match.value;
      }
    }
    return null;
  }
}
