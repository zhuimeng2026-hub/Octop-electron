/**
 * Fill in rea-video's optional OCR/ASR dependencies from the small extras
 * archive on the distribution point.
 *
 * The MCP `install_extras` tool shells out to `pip install -e .[ocr,asr]`,
 * which reaches the public index and is rejected by PEP 668 on the bundled
 * interpreter. This path instead downloads a verified, unpack-ready archive
 * from the same private release as the component, using the read-only token
 * the server hands to the shell. No pip, no public network, no PEP 668.
 */

import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  promises as fs,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import AdmZip from "adm-zip";
import type { ReaVideoExtrasInstallResult } from "../../shared/ipc-contract";
import { fetchComponentDownloadConfig } from "./component-download";
import { resolvePartURLs } from "./component-installer";
import { downloadToFile } from "../update/download";
import { desktopLog } from "../log/desktop-log";

/** Filename of the extras archive, relative to the distribution manifest. */
const EXTRAS_ARCHIVE = (version: string) => `rea-video-extras-${version}.zip`;

/** Expected SHA-256 of the extras archive contents. */
export const EXTRAS_SHA256 =
  "838cdfd61d8496795df5d2d82ffff3d45cb5f139b2f5d68e6f06e6015b552d6c";

const FETCH_TIMEOUT_MS = 120_000;
const MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;

export interface InstallExtrasOptions {
  /** Server base URL and the caller's login token, for coordinate lookup. */
  backendBase: string | null;
  loginToken: string;
  /** App data root, used only for the download scratch directory. */
  appDataDirectory: string;
  /** Root of the rea-video copy the shell actually resolves right now. */
  componentDirectory: string;
  /** Interpreter of that copy, when the registry resolved one. */
  runtimePath?: string;
  /** True for a developer source checkout (its venv is not the packaged layout). */
  developerOverride?: boolean;
  /** Locked rea-video version (also the archive filename suffix). */
  version: string;
  /** fetch implementation; defaults to global fetch (Electron net.fetch in the shell). */
  fetchImpl?: typeof fetch;
}

/**
 * Where the archive's `site-packages/` contents have to land.
 *
 * A packaged component carries its own portable Python at `<component>/python`
 * and its imports already search `python/Lib`. A developer checkout instead
 * runs from its own venv, so writing to `<checkout>/python/Lib` would create a
 * directory nothing imports from — the exact "installed but still ❌" state.
 * Derive the venv's site-packages from the interpreter the registry resolved.
 */
export function resolveExtrasTargetDir(options: {
  componentDirectory: string;
  runtimePath?: string;
  developerOverride?: boolean;
}): string {
  const runtime = options.runtimePath?.trim() ?? "";
  if (options.developerOverride && runtime) {
    const runtimeDir = dirname(runtime);
    const folder = basename(runtimeDir).toLowerCase();
    if (folder === "scripts" || folder === "bin") {
      const venvRoot = dirname(runtimeDir);
      if (process.platform === "win32") {
        return join(venvRoot, "Lib", "site-packages");
      }
      const libRoot = join(venvRoot, "lib");
      if (existsSync(libRoot)) {
        const pyDir = readdirSync(libRoot).find((name) =>
          /^python\d+\.\d+$/.test(name),
        );
        if (pyDir) return join(libRoot, pyDir, "site-packages");
      }
    }
  }
  return join(options.componentDirectory, "python", "Lib");
}

function fail(
  errorCode: NonNullable<ReaVideoExtrasInstallResult["errorCode"]>,
  message: string,
): ReaVideoExtrasInstallResult {
  return { ok: false, errorCode, message };
}

/** SHA-256 of a file, streamed so a 30 MB archive is never buffered whole. */
async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/**
 * Unpack the archive's `site-packages/` tree into the component's python/Lib/.
 * Rejects absolute paths, traversal and symlinks; only entries under the
 * `site-packages/` root are written.
 */
export function extractSitePackages(
  zipPath: string,
  componentLibDir: string,
): void {
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  if (entries.length === 0) throw new Error("empty archive");
  let total = 0;
  for (const entry of entries) {
    const name = entry.entryName.replace(/\\/g, "/");
    if (!name.startsWith("site-packages/")) continue;
    if (name.includes("..") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
      throw new Error(`unsafe entry: ${name}`);
    }
    if (entry.attr && (entry.attr & 0o170000) === 0o120000) {
      throw new Error(`symlink entry: ${name}`);
    }
    const rel = name.slice("site-packages/".length);
    if (!rel) continue;
    const target = resolve(join(componentLibDir, rel));
    if (!target.startsWith(resolve(componentLibDir) + sep)) {
      throw new Error(`entry escapes target: ${name}`);
    }
    total += entry.header.size;
    if (total > MAX_UNCOMPRESSED_BYTES) throw new Error("archive too large");
  }
  for (const entry of entries) {
    const name = entry.entryName.replace(/\\/g, "/");
    if (!name.startsWith("site-packages/")) continue;
    const rel = name.slice("site-packages/".length);
    if (!rel) continue;
    const target = join(componentLibDir, rel);
    if (entry.isDirectory) {
      mkdirSync(target, { recursive: true });
    } else {
      mkdirSync(resolve(target, ".."), { recursive: true });
      writeFileSync(target, entry.getData());
    }
  }
}

/**
 * Download and install the OCR/ASR extras into the installed rea-video
 * component. Idempotent: unpacking over an existing install just overwrites
 * the same module files.
 */
export async function installReaVideoExtras(
  options: InstallExtrasOptions,
): Promise<ReaVideoExtrasInstallResult> {
  const libDir = resolveExtrasTargetDir(options);
  try {
    await fs.access(libDir);
  } catch {
    return fail(
      "NO_COMPONENT",
      `未找到可安装依赖的目录：${libDir}（组件目录：${options.componentDirectory}）`,
    );
  }

  // Coordinates come from the server on every install so an operator can
  // repoint the repository or rotate the read-only token without a rebuild.
  const coordinates = await fetchComponentDownloadConfig(
    options.backendBase,
    options.loginToken,
  );
  if (!coordinates?.manifestURL || !coordinates.token) {
    return fail("NO_COORDINATES", "服务端未下发分发地址或只读令牌");
  }
  const archive = EXTRAS_ARCHIVE(options.version);
  const urls = resolvePartURLs([archive], [coordinates.manifestURL]);
  if (urls.length === 0) return fail("NO_COORDINATES", "无法解析 extras 下载地址");

  const fetchImpl = options.fetchImpl ?? fetch;
  const authedFetch: typeof fetch = (url, init) =>
    fetchImpl(url, {
      ...init,
      headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${coordinates.token}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

  const tmpDir = join(options.appDataDirectory, "components", ".extras-tmp");
  await fs.mkdir(tmpDir, { recursive: true });
  const zipPath = join(tmpDir, archive);
  let lastError = "";
  for (const url of urls) {
    try {
      await downloadToFile(url, zipPath, authedFetch as Parameters<typeof downloadToFile>[2]);
      const digest = await sha256File(zipPath);
      if (digest.toLowerCase() !== EXTRAS_SHA256) {
        lastError = `sha256 不匹配：${digest.slice(0, 12)}`;
        desktopLog().warn(`[extras] ${basename(url)} ${lastError}`);
        continue;
      }
      extractSitePackages(zipPath, libDir);
      await fs.rm(zipPath, { force: true });
      desktopLog().info(`[extras] installed OCR/ASR extras from ${basename(url)}`);
      return { ok: true, installed: "ocr,asr" };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      desktopLog().warn(`[extras] download/extract failed from ${basename(url)}: ${lastError}`);
      await fs.rm(zipPath, { force: true }).catch(() => undefined);
    }
  }
  return fail("DOWNLOAD_FAILED", lastError || "extras 下载/安装失败");
}
