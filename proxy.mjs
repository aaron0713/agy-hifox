import http from "node:http";
import { readFileSync } from "node:fs";
import { WebSocket, WebSocketServer } from "ws";
import { BOARD_CONTEXT_CHANNEL, installBoardContext } from "./src/board-context.js";
import { installDetailNavigation } from "./src/detail-navigation.js";
import { ACTIVE_STATUS_NAMES } from "./src/task-status.js";

// Embed the small LobeHub icon locally; the iframe never contacts an icon CDN.
const antigravityIcon = "data:image/svg+xml;base64," +
  readFileSync(new URL("./assets/antigravity-color.svg", import.meta.url)).toString("base64");

const DEFAULT_APP_ORIGIN = "https://app.hifox.com";
const DEFAULT_API_ORIGIN = "https://api.hifox.com";
const DEFAULT_WS_ORIGIN = "wss://api.hifox.com";

const SKIP_REQUEST_HEADERS = new Set([
  "host",
  "origin",
  "referer",
  "connection",
  "content-length",
  "accept-encoding",
  "cookie",
]);

const SKIP_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "x-frame-options",
  "content-security-policy",
  "content-security-policy-report-only",
  "referrer-policy",
]);

function buildBootstrapScript() {
  return `(() => {
  const API_PREFIX = "/__hifox_api";
  const WS_PREFIX = "/__hifox_ws";
  const APP_HOSTS = new Set(["app.hifox.com", "app.hifox.cn"]);
  const API_HOSTS = new Set(["api.hifox.com", "api.hifox.cn"]);

  function installStorageShim(name) {
    try {
      const store = window[name];
      const probe = "__hifox_storage_probe__";
      store.setItem(probe, "1");
      store.removeItem(probe);
    } catch {
      const data = new Map();
      const shim = {
        get length() {
          return data.size;
        },
        clear() {
          data.clear();
        },
        getItem(k) {
          const key = String(k);
          return data.has(key) ? data.get(key) : null;
        },
        key(i) {
          return Array.from(data.keys())[i] ?? null;
        },
        removeItem(k) {
          data.delete(String(k));
        },
        setItem(k, v) {
          data.set(String(k), String(v));
        },
      };
      try {
        Object.defineProperty(window, name, {
          configurable: true,
          enumerable: true,
          get: () => shim,
        });
      } catch {
        // Ignore if host locks the property descriptor.
      }
    }
  }

  installStorageShim("localStorage");
  installStorageShim("sessionStorage");

  function rewriteHttpUrl(raw) {
    try {
      const url = new URL(String(raw), window.location.href);
      if (API_HOSTS.has(url.hostname)) {
        const suffix = url.pathname === "/" ? "" : url.pathname;
        return window.location.origin + API_PREFIX + suffix + url.search + url.hash;
      }
      if (APP_HOSTS.has(url.hostname)) {
        return window.location.origin + url.pathname + url.search + url.hash;
      }
    } catch {
      // Leave unparseable URLs unchanged.
    }
    return null;
  }

  const nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    if (typeof input === "string" || input instanceof URL) {
      const rewritten = rewriteHttpUrl(input);
      if (rewritten) {
        return nativeFetch(rewritten, init);
      }
      return nativeFetch(input, init);
    }
    if (input instanceof Request) {
      const rewritten = rewriteHttpUrl(input.url);
      if (rewritten) {
        return nativeFetch(new Request(rewritten, input), init);
      }
    }
    return nativeFetch(input, init);
  };

  const NativeWebSocket = window.WebSocket;
  function ProxiedWebSocket(url, protocols) {
    let targetUrl = url;
    try {
      const parsed = new URL(String(url), window.location.href);
      if (API_HOSTS.has(parsed.hostname)) {
        const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
        let suffix = parsed.pathname;
        if (suffix === "/ws" || suffix.startsWith("/ws/")) {
          suffix = suffix.slice(3);
        }
        targetUrl = wsProto + "//" + window.location.host + WS_PREFIX + suffix + parsed.search;
      }
    } catch {
      // Use original URL if parsing fails.
    }
    return protocols !== undefined
      ? new NativeWebSocket(targetUrl, protocols)
      : new NativeWebSocket(targetUrl);
  }
  ProxiedWebSocket.prototype = NativeWebSocket.prototype;
  ProxiedWebSocket.CONNECTING = NativeWebSocket.CONNECTING;
  ProxiedWebSocket.OPEN = NativeWebSocket.OPEN;
  ProxiedWebSocket.CLOSING = NativeWebSocket.CLOSING;
  ProxiedWebSocket.CLOSED = NativeWebSocket.CLOSED;
  window.WebSocket = ProxiedWebSocket;

  (${installDetailNavigation.toString()})();
  (${installBoardContext.toString()})(${JSON.stringify(BOARD_CONTEXT_CHANNEL)}, ${JSON.stringify(ACTIVE_STATUS_NAMES)}, ${JSON.stringify(antigravityIcon)});
})();`;
}

function injectBootstrapHtml(html) {
  const headInjection = `<meta name="referrer" content="no-referrer"><script>${buildBootstrapScript()}</script>`;
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (match) => `${match}${headInjection}`);
  }
  return `${headInjection}${html}`;
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function isSafeCloseCode(code) {
  return (
    typeof code === "number" &&
    (code === 1000 || (code >= 3000 && code <= 4999))
  );
}

function rewriteLocationHeader(locationValue, proxyOrigin, appOrigin, apiOrigin) {
  try {
    const resolved = new URL(locationValue, appOrigin);
    if (resolved.origin === appOrigin) {
      return `${proxyOrigin}${resolved.pathname}${resolved.search}${resolved.hash}`;
    }
    if (resolved.origin === apiOrigin) {
      const suffix = resolved.pathname === "/" ? "" : resolved.pathname;
      return `${proxyOrigin}/__hifox_api${suffix}${resolved.search}${resolved.hash}`;
    }
  } catch {
    // Preserve unparseable redirects as-is.
  }
  return locationValue;
}

/**
 * Starts a loopback-only HTTP + WebSocket reverse proxy for HiFox with
 * persistent cookie jar and CSRF header injection.
 */
export async function createHifoxProxy({
  cookieJar,
  appOrigin = DEFAULT_APP_ORIGIN,
  apiOrigin = DEFAULT_API_ORIGIN,
  wsOrigin = DEFAULT_WS_ORIGIN,
}) {
  const wss = new WebSocketServer({ noServer: true });
  const activeSockets = new Set();
  let proxyOrigin = "";

  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url || "/";
    const isApi =
      rawUrl === "/__hifox_api" ||
      rawUrl.startsWith("/__hifox_api/") ||
      rawUrl.startsWith("/__hifox_api?");

    const upstreamBase = isApi ? apiOrigin : appOrigin;
    let upstreamPath = isApi ? rawUrl.slice("/__hifox_api".length) : rawUrl;
    if (!upstreamPath || upstreamPath.startsWith("?")) {
      upstreamPath = `/${upstreamPath}`;
    }
    const upstreamUrl = new URL(upstreamPath, upstreamBase);

    try {
      const method = (req.method || "GET").toUpperCase();
      const hasBody = method !== "GET" && method !== "HEAD";
      const body = hasBody ? await readRequestBody(req) : undefined;

      const upstreamHeaders = {};
      for (const [key, value] of Object.entries(req.headers)) {
        const lower = key.toLowerCase();
        if (
          SKIP_REQUEST_HEADERS.has(lower) ||
          lower.startsWith("x-forwarded-") ||
          value === undefined
        ) {
          continue;
        }
        upstreamHeaders[lower] = Array.isArray(value) ? value.join(", ") : value;
      }

      upstreamHeaders.origin = appOrigin;
      upstreamHeaders.referer = `${appOrigin}/`;
      upstreamHeaders["accept-encoding"] = "identity";

      const cookieHeader = cookieJar.getCookieHeader(
        upstreamUrl.hostname,
        upstreamUrl.pathname,
      );
      if (cookieHeader) {
        upstreamHeaders.cookie = cookieHeader;
      }

      if (isApi && !["GET", "HEAD", "OPTIONS"].includes(method)) {
        const csrfToken = cookieJar.getCsrfToken(upstreamUrl.hostname);
        if (csrfToken) {
          upstreamHeaders["x-csrf-token"] = csrfToken;
        }
      }

      const upstreamRes = await fetch(upstreamUrl, {
        method,
        headers: upstreamHeaders,
        body: hasBody && body.length > 0 ? body : undefined,
        redirect: "manual",
      });

      const setCookies =
        typeof upstreamRes.headers.getSetCookie === "function"
          ? upstreamRes.headers.getSetCookie()
          : [];
      if (setCookies.length > 0) {
        await cookieJar.setFromHeaders(
          upstreamUrl.hostname,
          upstreamUrl.pathname,
          setCookies,
        );
      }

      const outHeaders = {};
      upstreamRes.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (SKIP_RESPONSE_HEADERS.has(lower)) {
          return;
        }
        if (lower === "location") {
          outHeaders[lower] = rewriteLocationHeader(
            value,
            proxyOrigin,
            appOrigin,
            apiOrigin,
          );
          return;
        }
        outHeaders[lower] = value;
      });

      if (upstreamRes.status === 204 || upstreamRes.status === 304) {
        res.writeHead(upstreamRes.status, outHeaders);
        res.end();
        return;
      }

      const contentType = upstreamRes.headers.get("content-type") || "";
      let outBuf = Buffer.from(await upstreamRes.arrayBuffer());

      if (!isApi && contentType.toLowerCase().includes("text/html")) {
        outHeaders["content-type"] = "text/html; charset=utf-8";
        outHeaders["referrer-policy"] = "no-referrer";
        const rewritten = injectBootstrapHtml(outBuf.toString("utf8"));
        outBuf = Buffer.from(rewritten, "utf8");
      }

      outHeaders["content-length"] = String(outBuf.length);
      res.writeHead(upstreamRes.status, outHeaders);
      res.end(outBuf);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Upstream proxy error";
      const payload = Buffer.from(
        JSON.stringify({ error: { message } }),
        "utf8",
      );
      if (!res.headersSent) {
        res.writeHead(502, {
          "content-type": "application/json; charset=utf-8",
          "content-length": String(payload.length),
        });
      }
      res.end(payload);
    }
  });

  server.on("upgrade", (req, socket, head) => {
    const rawUrl = req.url || "/";
    const isWsProxy =
      rawUrl === "/__hifox_ws" ||
      rawUrl.startsWith("/__hifox_ws/") ||
      rawUrl.startsWith("/__hifox_ws?");

    if (!isWsProxy) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }

    const suffix = rawUrl.slice("/__hifox_ws".length);
    const upstreamBase = new URL(wsOrigin);
    const basePath =
      upstreamBase.pathname === "/"
        ? "/ws"
        : upstreamBase.pathname.replace(/\/$/, "");
    const upstreamWsUrl = `${upstreamBase.origin}${basePath}${suffix}`;
    const cookieHeader = cookieJar.getCookieHeader(
      upstreamBase.hostname,
      basePath,
    );

    wss.handleUpgrade(req, socket, head, (clientWs) => {
      activeSockets.add(clientWs);
      const pendingFrames = [];
      const upstreamHeaders = { Origin: appOrigin };
      if (cookieHeader) {
        upstreamHeaders.Cookie = cookieHeader;
      }

      const upstreamWs = new WebSocket(upstreamWsUrl, {
        headers: upstreamHeaders,
      });
      activeSockets.add(upstreamWs);

      upstreamWs.on("upgrade", (upgradeRes) => {
        const rawSetCookie = upgradeRes.headers["set-cookie"];
        if (rawSetCookie) {
          const list = Array.isArray(rawSetCookie)
            ? rawSetCookie
            : [rawSetCookie];
          void cookieJar.setFromHeaders(upstreamBase.hostname, basePath, list);
        }
      });

      upstreamWs.on("open", () => {
        while (pendingFrames.length > 0) {
          const frame = pendingFrames.shift();
          if (upstreamWs.readyState === WebSocket.OPEN) {
            upstreamWs.send(frame.data, { binary: frame.isBinary });
          }
        }
      });

      clientWs.on("message", (data, isBinary) => {
        if (upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(data, { binary: isBinary });
        } else if (upstreamWs.readyState === WebSocket.CONNECTING) {
          pendingFrames.push({ data, isBinary });
        }
      });

      upstreamWs.on("message", (data, isBinary) => {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: isBinary });
        }
      });

      const cleanup = () => {
        activeSockets.delete(clientWs);
        activeSockets.delete(upstreamWs);
      };

      clientWs.on("close", (code, reason) => {
        cleanup();
        if (
          upstreamWs.readyState === WebSocket.OPEN ||
          upstreamWs.readyState === WebSocket.CONNECTING
        ) {
          if (isSafeCloseCode(code)) {
            upstreamWs.close(code, reason);
          } else {
            upstreamWs.close();
          }
        }
      });

      upstreamWs.on("close", (code, reason) => {
        cleanup();
        if (
          clientWs.readyState === WebSocket.OPEN ||
          clientWs.readyState === WebSocket.CONNECTING
        ) {
          if (isSafeCloseCode(code)) {
            clientWs.close(code, reason);
          } else {
            clientWs.close();
          }
        }
      });

      clientWs.on("error", () => {
        cleanup();
        upstreamWs.terminate();
      });

      upstreamWs.on("error", () => {
        cleanup();
        clientWs.terminate();
      });
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  proxyOrigin = `http://127.0.0.1:${port}`;

  return {
    server,
    origin: proxyOrigin,
    port,
    async close() {
      for (const ws of activeSockets) {
        try {
          ws.terminate();
        } catch {
          // Ignore teardown errors.
        }
      }
      activeSockets.clear();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
