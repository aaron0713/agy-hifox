import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";

const execFileAsync = promisify(execFile);

const DEFAULT_OWNER = "aaron0713";
const DEFAULT_REPO = "agy-hifox";
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
const API_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const NPM_TIMEOUT_MS = 120_000;
const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const PRESERVED_DIRS = new Set([".git", ".data", "node_modules"]);
const STABLE_VERSION_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buffer) {
  if (typeof zlib.crc32 === "function") {
    return zlib.crc32(buffer) >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Parses a GitHub owner/repo pair from plugin.json repository metadata.
 */
export function parseGitHubRepo(repository) {
  const raw =
    typeof repository === "string"
      ? repository
      : typeof repository?.url === "string"
        ? repository.url
        : "";
  const cleaned = raw.trim().replace(/^git\+/, "");
  const match = cleaned.match(
    /(?:https?:\/\/|ssh:\/\/git@|git@)github\.com[:/]([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i,
  );
  if (match) {
    return { owner: match[1], repo: match[2] };
  }
  return { owner: DEFAULT_OWNER, repo: DEFAULT_REPO };
}

/**
 * Returns normalized "X.Y.Z" only for strict stable semver tags (no prerelease/build suffix).
 */
export function parseStableVersion(raw) {
  const match = String(raw ?? "")
    .trim()
    .match(STABLE_VERSION_RE);
  if (!match) {
    return null;
  }
  return `${match[1]}.${match[2]}.${match[3]}`;
}

/**
 * Compares two "X.Y.Z" semver strings numerically, returning -1, 0, or 1.
 */
export function compareVersions(a, b) {
  const verA = parseStableVersion(a);
  const verB = parseStableVersion(b);
  if (!verA || !verB) {
    throw new Error(`Invalid stable version comparison: "${a}" vs "${b}"`);
  }
  const partsA = verA.split(".").map(Number);
  const partsB = verB.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (partsA[i] > partsB[i]) return 1;
    if (partsA[i] < partsB[i]) return -1;
  }
  return 0;
}

function sanitizeZipEntryPath(rawName, isDirEntry) {
  if (!rawName || rawName.includes("\0")) {
    throw new Error(`Unsafe ZIP entry name: "${rawName}"`);
  }
  if (rawName.includes("\\") || rawName.startsWith("/") || /^[a-zA-Z]:/.test(rawName)) {
    throw new Error(`Unsafe ZIP entry path: "${rawName}"`);
  }
  const trimmed = isDirEntry ? rawName.replace(/\/+$/, "") : rawName;
  if (!trimmed) {
    return null;
  }
  const segments = trimmed.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new Error(`Path traversal in ZIP entry: "${rawName}"`);
  }
  return segments.join("/");
}

function findEocdOffset(buffer) {
  const minOffset = Math.max(0, buffer.length - 22 - 65535);
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== 0x06054b50) {
      continue;
    }
    const commentLen = buffer.readUInt16LE(offset + 20);
    if (offset + 22 + commentLen === buffer.length) {
      return offset;
    }
  }
  throw new Error("Invalid ZIP archive: End of Central Directory not found");
}

/**
 * Extracts a standard PKZIP buffer (stored/deflate) into destDir with Zip-Slip,
 * symlink, size, and CRC32 checks.
 */
export async function extractZip(buffer, destDir) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error("Invalid ZIP archive buffer");
  }
  const resolvedDest = path.resolve(destDir);
  await fs.mkdir(resolvedDest, { recursive: true });

  const eocdOffset = findEocdOffset(buffer);
  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdStartDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error("Unsupported multi-disk ZIP archive");
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error("Unsupported ZIP64 archive");
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error("Corrupted ZIP central directory bounds");
  }

  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Corrupted ZIP central directory header");
    }

    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const extAttrs = buffer.readUInt32LE(cursor + 38);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    cursor += 46;

    if (cursor + nameLen + extraLen + commentLen > buffer.length) {
      throw new Error("Truncated ZIP central directory entry");
    }
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new Error("Unsupported ZIP64 entry");
    }
    if ((flags & 0x01) !== 0) {
      throw new Error("Encrypted ZIP entries are not supported");
    }

    const rawName = buffer.subarray(cursor, cursor + nameLen).toString("utf8");
    cursor += nameLen + extraLen + commentLen;

    const unixMode = (extAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Refusing symlink entry in ZIP: "${rawName}"`);
    }

    const isDirEntry = rawName.endsWith("/") || unixMode === 0o040000;
    const relPath = sanitizeZipEntryPath(rawName, isDirEntry);
    if (!relPath) {
      continue;
    }

    const targetPath = path.resolve(resolvedDest, relPath);
    if (!targetPath.startsWith(resolvedDest + path.sep)) {
      throw new Error(`ZIP entry escapes target directory: "${rawName}"`);
    }

    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Corrupted local file header for "${rawName}"`);
    }
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) {
      throw new Error(`Truncated data for ZIP entry "${rawName}"`);
    }

    if (isDirEntry) {
      await fs.mkdir(targetPath, { recursive: true });
      continue;
    }

    const compressedSlice = buffer.subarray(dataStart, dataEnd);
    let content;
    if (method === 0) {
      content = Buffer.from(compressedSlice);
    } else if (method === 8) {
      content = zlib.inflateRawSync(compressedSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for "${rawName}"`);
    }

    if (content.length !== uncompressedSize) {
      throw new Error(`Size mismatch for ZIP entry "${rawName}"`);
    }
    if (computeCrc32(content) !== expectedCrc) {
      throw new Error(`CRC32 mismatch for ZIP entry "${rawName}"`);
    }

    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, content);
    if (process.platform !== "win32" && ((extAttrs >>> 16) & 0o100) !== 0) {
      await fs.chmod(targetPath, 0o755);
    }
  }
}

async function pathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonSafe(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function stableDepsSignature(pkg) {
  const deps = pkg?.dependencies && typeof pkg.dependencies === "object" ? pkg.dependencies : {};
  const sorted = Object.keys(deps)
    .sort()
    .map((key) => [key, deps[key]]);
  return JSON.stringify(sorted);
}

async function defaultRunNpm(pluginRoot) {
  const execNpm = async (args) => {
    if (process.platform === "win32") {
      await execFileAsync("cmd.exe", ["/d", "/s", "/c", "npm", ...args], {
        cwd: pluginRoot,
        timeout: NPM_TIMEOUT_MS,
      });
    } else {
      await execFileAsync("npm", args, {
        cwd: pluginRoot,
        timeout: NPM_TIMEOUT_MS,
      });
    }
  };

  if (await pathExists(path.join(pluginRoot, "package-lock.json"))) {
    try {
      await execNpm(["ci", "--omit=dev"]);
      return;
    } catch {
      // Fall back to npm install --omit=dev if lockfile sync fails.
    }
  }
  await execNpm(["install", "--omit=dev"]);
}

function isAllowedAssetUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") {
      return false;
    }
    return (
      parsed.hostname === "github.com" ||
      parsed.hostname.endsWith(".github.com") ||
      parsed.hostname === "githubusercontent.com" ||
      parsed.hostname.endsWith(".githubusercontent.com")
    );
  } catch {
    return false;
  }
}

function selectZipAsset(release, latestVersion) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const exactName = `agy-hifox.${latestVersion}.zip`;
  return (
    assets.find((asset) => asset?.name === exactName) ||
    assets.find((asset) => typeof asset?.name === "string" && /^agy-hifox.*\.zip$/i.test(asset.name)) ||
    null
  );
}

async function resolvePackageRoot(extractDir) {
  const preferred = path.join(extractDir, "agy-hifox");
  if (await pathExists(path.join(preferred, "plugin.json"))) {
    return preferred;
  }
  if (await pathExists(path.join(extractDir, "plugin.json"))) {
    return extractDir;
  }
  const entries = await fs.readdir(extractDir, { withFileTypes: true });
  const subdirs = entries.filter((entry) => entry.isDirectory());
  if (subdirs.length === 1) {
    const candidate = path.join(extractDir, subdirs[0].name);
    if (await pathExists(path.join(candidate, "plugin.json"))) {
      return candidate;
    }
  }
  throw new Error("更新包中未找到有效的 plugin.json");
}

async function copyDirRecursive(srcDir, destDir) {
  await fs.mkdir(destDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, destPath);
      if (process.platform !== "win32") {
        const stat = await fs.stat(srcPath);
        if ((stat.mode & 0o111) !== 0) {
          await fs.chmod(destPath, 0o755);
        }
      }
    }
  }
}

async function writeFileAtomic(srcPath, destPath, { forceExecutable = false } = {}) {
  const rand = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmpPath = path.join(path.dirname(destPath), `.update-tmp-${rand}-${path.basename(destPath)}`);
  await fs.copyFile(srcPath, tmpPath);
  if (process.platform !== "win32") {
    const stat = await fs.stat(srcPath);
    if (forceExecutable || (stat.mode & 0o111) !== 0) {
      await fs.chmod(tmpPath, 0o755);
    }
  }
  await fs.rename(tmpPath, destPath);
}

async function swapDirectory(srcDir, targetDir) {
  const parentDir = path.dirname(targetDir);
  const name = path.basename(targetDir);
  const rand = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const stageDir = path.join(parentDir, `.update-stage-${rand}-${name}`);
  const backupDir = path.join(parentDir, `.update-backup-${rand}-${name}`);

  await copyDirRecursive(srcDir, stageDir);
  const hadTarget = await pathExists(targetDir);
  try {
    if (hadTarget) {
      await fs.rename(targetDir, backupDir);
    }
    await fs.rename(stageDir, targetDir);
  } catch (error) {
    if (hadTarget && !(await pathExists(targetDir)) && (await pathExists(backupDir))) {
      await fs.rename(backupDir, targetDir).catch(() => {});
    }
    await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  if (hadTarget) {
    await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Creates a stable-only GitHub Release checker & auto-installer for agy-hifox.
 */
export function createPluginUpdater({
  pluginRoot,
  currentVersion,
  repository,
  fetchImpl = globalThis.fetch,
  runNpm = defaultRunNpm,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  now = () => Date.now(),
}) {
  const { owner, repo } = parseGitHubRepo(repository);
  const normalizedCurrent = parseStableVersion(currentVersion) || String(currentVersion || "0.0.0");

  let state = {
    status: "idle",
    currentVersion: normalizedCurrent,
    effectiveVersion: normalizedCurrent,
    latestVersion: null,
    installedVersion: null,
    checkedAt: null,
    message: "",
    error: null,
    releaseUrl: null,
  };
  let lastCheckedMs = 0;
  let inFlight = null;

  function buildHeaders() {
    return {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": `agy-hifox/${normalizedCurrent}`,
    };
  }

  async function fetchJson(url) {
    const response = await fetchImpl(url, {
      headers: buildHeaders(),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (response.status === 404) {
      return { notFound: true, data: null };
    }
    if (response.status === 403 || response.status === 429) {
      throw new Error("GitHub API 请求受限，请稍后重试");
    }
    if (!response.ok) {
      throw new Error(`检查更新失败 (HTTP ${response.status})`);
    }
    return { notFound: false, data: await response.json() };
  }

  async function fetchLatestStableRelease() {
    const latestUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;
    const latestRes = await fetchJson(latestUrl);
    if (!latestRes.notFound && latestRes.data) {
      const release = latestRes.data;
      const version = parseStableVersion(release.tag_name);
      if (!release.draft && !release.prerelease && version) {
        return { release, version };
      }
    }

    // Fall back to listing releases when /releases/latest is absent or non-semver.
    const listUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=20`;
    const listRes = await fetchJson(listUrl);
    if (listRes.notFound || !Array.isArray(listRes.data)) {
      return null;
    }

    let best = null;
    for (const release of listRes.data) {
      if (!release || release.draft || release.prerelease) {
        continue;
      }
      const version = parseStableVersion(release.tag_name);
      if (!version) {
        continue;
      }
      if (!best || compareVersions(version, best.version) > 0) {
        best = { release, version };
      }
    }
    return best;
  }

  async function downloadZipAsset(downloadUrl) {
    if (!isAllowedAssetUrl(downloadUrl)) {
      throw new Error("更新包下载地址不受信任");
    }
    const response = await fetchImpl(downloadUrl, {
      headers: { "User-Agent": `agy-hifox/${normalizedCurrent}` },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`下载更新包失败 (HTTP ${response.status})`);
    }
    const contentLength = Number(response.headers?.get?.("content-length") || 0);
    if (contentLength > MAX_ZIP_BYTES) {
      throw new Error("更新包体积超出限制 (50 MiB)");
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0 || buffer.length > MAX_ZIP_BYTES) {
      throw new Error("更新包体积无效或超出限制");
    }
    return buffer;
  }

  async function determineNeedsNpm(packageRoot) {
    if (!(await pathExists(path.join(pluginRoot, "node_modules")))) {
      return true;
    }
    const oldPkg = await readJsonSafe(path.join(pluginRoot, "package.json"));
    const newPkg = await readJsonSafe(path.join(packageRoot, "package.json"));
    if (stableDepsSignature(oldPkg) !== stableDepsSignature(newPkg)) {
      return true;
    }

    const oldLockPath = path.join(pluginRoot, "package-lock.json");
    const newLockPath = path.join(packageRoot, "package-lock.json");
    const [hasOldLock, hasNewLock] = await Promise.all([
      pathExists(oldLockPath),
      pathExists(newLockPath),
    ]);
    if (hasOldLock !== hasNewLock) {
      return true;
    }
    if (hasOldLock && hasNewLock) {
      const [oldLock, newLock] = await Promise.all([
        fs.readFile(oldLockPath, "utf8"),
        fs.readFile(newLockPath, "utf8"),
      ]);
      if (oldLock !== newLock) {
        return true;
      }
    }
    return false;
  }

  async function installExtractedPackage(packageRoot, expectedVersion) {
    const manifestPath = path.join(packageRoot, "plugin.json");
    const manifest = await readJsonSafe(manifestPath);
    if (!manifest || manifest.name !== "agy-hifox") {
      throw new Error("更新包校验失败：plugin.json 无效");
    }
    if (parseStableVersion(manifest.version) !== expectedVersion) {
      throw new Error(`更新包版本不匹配：期望 v${expectedVersion}`);
    }
    for (const requiredFile of ["server.mjs", "package.json", path.join("dist", "app.html")]) {
      if (!(await pathExists(path.join(packageRoot, requiredFile)))) {
        throw new Error(`更新包缺少关键文件：${requiredFile}`);
      }
    }

    const needsNpm = await determineNeedsNpm(packageRoot);
    const entries = await fs.readdir(packageRoot, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (PRESERVED_DIRS.has(entry.name)) {
          continue;
        }
        await swapDirectory(path.join(packageRoot, entry.name), path.join(pluginRoot, entry.name));
      } else if (entry.isFile() && entry.name !== "plugin.json") {
        await writeFileAtomic(
          path.join(packageRoot, entry.name),
          path.join(pluginRoot, entry.name),
          { forceExecutable: entry.name === "install.sh" },
        );
      }
    }

    if (needsNpm) {
      await runNpm(pluginRoot);
    }

    // Write plugin.json last so failed/interrupted updates retry on next check.
    await writeFileAtomic(manifestPath, path.join(pluginRoot, "plugin.json"));
  }

  async function runCheck({ force }) {
    const timestamp = now();
    if (!force && lastCheckedMs > 0 && state.status !== "error" && timestamp - lastCheckedMs < cooldownMs) {
      return { ...state };
    }

    const effectiveVersion = state.installedVersion || normalizedCurrent;
    state = {
      ...state,
      status: "checking",
      effectiveVersion,
      error: null,
      message: "正在检查正式版更新…",
    };

    try {
      const latest = await fetchLatestStableRelease();
      const checkedAt = new Date(now()).toISOString();
      lastCheckedMs = now();

      if (!latest) {
        state = {
          ...state,
          status: state.installedVersion ? "installed" : "up-to-date",
          effectiveVersion,
          latestVersion: state.installedVersion || null,
          checkedAt,
          error: null,
          message: state.installedVersion
            ? `已安装最新正式版 v${state.installedVersion}，重启或刷新插件生效`
            : "暂无已发布的正式版更新",
        };
        return { ...state };
      }

      const { release, version: latestVersion } = latest;
      const cmp = parseStableVersion(effectiveVersion)
        ? compareVersions(latestVersion, effectiveVersion)
        : 1;

      if (cmp <= 0) {
        state = {
          ...state,
          status: state.installedVersion ? "installed" : "up-to-date",
          effectiveVersion,
          latestVersion,
          checkedAt,
          error: null,
          releaseUrl: release.html_url || null,
          message: state.installedVersion
            ? `已安装最新正式版 v${state.installedVersion}，重启或刷新插件生效`
            : `已是最新正式版 (v${effectiveVersion})`,
        };
        return { ...state };
      }

      const asset = selectZipAsset(release, latestVersion);
      if (!asset?.browser_download_url) {
        throw new Error(`正式版 v${latestVersion} 缺少可用的 ZIP 安装包`);
      }

      const zipBuffer = await downloadZipAsset(asset.browser_download_url);
      const tempExtractDir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-hifox-update-"));
      try {
        await extractZip(zipBuffer, tempExtractDir);
        const packageRoot = await resolvePackageRoot(tempExtractDir);
        await installExtractedPackage(packageRoot, latestVersion);
      } finally {
        await fs.rm(tempExtractDir, { recursive: true, force: true }).catch(() => {});
      }

      const completedAt = new Date(now()).toISOString();
      lastCheckedMs = now();
      state = {
        ...state,
        status: "installed",
        effectiveVersion: latestVersion,
        latestVersion,
        installedVersion: latestVersion,
        checkedAt: completedAt,
        error: null,
        releaseUrl: release.html_url || null,
        message: `已自动更新到 v${latestVersion}，重启或刷新插件生效`,
      };
      return { ...state };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const checkedAt = new Date(now()).toISOString();
      lastCheckedMs = now();
      state = {
        ...state,
        status: "error",
        effectiveVersion: state.installedVersion || normalizedCurrent,
        checkedAt,
        error: errorMessage,
        message: errorMessage,
      };
      return { ...state };
    }
  }

  return {
    getState() {
      return { ...state };
    },
    checkAndInstall({ force = false } = {}) {
      if (inFlight) {
        return inFlight;
      }
      inFlight = runCheck({ force }).finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}
