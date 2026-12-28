/**
 * Per-user local data roots under `<baseDir>/users/<opaque-user-id>/...`.
 *
 * The directory name is a one-way hash of the server-verified Octop user id, so
 * usernames, WeChat openids and nicknames never become path segments. Each app
 * and server keeps its own subdirectory below that root.
 *
 * Legacy roots written before this layout stay untouched. When the owner is
 * known the files are copied (never moved, never overwritten) into the user
 * root with a checksum manifest; roots whose owner is uncertain are listed
 * read-only and only copied by an explicit claim.
 */

import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { writeFileAtomic } from "./atomic-write";

export const USERS_DIR = "users";
export const USER_DIR_PREFIX = "u-";

export type UserDataKind = "library" | "video-jobs";

function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function hashPrefix(value: string, chars: number): string {
  return sha256Hex(Buffer.from(value, "utf8")).slice(0, chars);
}

/** Opaque directory name for a server-verified user id. */
export function opaqueUserId(userId: string): string {
  const trimmed = userId.trim();
  if (!trimmed) throw new Error("USER_ID_REQUIRED");
  return USER_DIR_PREFIX + hashPrefix("octop-user\0" + trimmed, 16);
}

/** `<baseDir>/users/<opaque-user-id>`. */
export function userDataRoot(baseDir: string, userId: string): string {
  return join(baseDir, USERS_DIR, opaqueUserId(userId));
}

/** Library directory for one user and API base. */
export function userLibraryRoot(baseDir: string, userId: string, apiBase: string): string {
  return join(userDataRoot(baseDir, userId), "library", hashPrefix(apiBase, 16));
}

/** Video-job directory for one user and server scope. */
export function userVideoJobsRoot(baseDir: string, userId: string, serverScope: string): string {
  return join(userDataRoot(baseDir, userId), "video-jobs", hashPrefix(serverScope, 16));
}

/** Legacy library root from before the users/<id> layout. */
export function legacyLibraryRoot(baseDir: string, apiBase: string, owner: string): string {
  return join(baseDir, "desktop-library", hashPrefix(apiBase, 16), hashPrefix(owner, 16));
}

/** Legacy video-job root from before the users/<id> layout. */
export function legacyVideoJobsRoot(baseDir: string, serverScope: string, owner: string): string {
  return join(baseDir, "desktop-video-jobs", sha256Hex(serverScope), sha256Hex(owner));
}

/** Where the checksum manifest for one user/scope migration lives. */
export function migrationManifestPath(
  baseDir: string,
  userId: string,
  kind: UserDataKind,
  scope: string,
): string {
  return join(
    userDataRoot(baseDir, userId),
    "migrations",
    kind + "-" + hashPrefix(scope, 16) + ".json",
  );
}

export interface MigrationFileRecord {
  path: string;
  bytes: number;
  sha256: string;
}

export interface MigrationSkipRecord {
  path: string;
  reason: "exists" | "already-present" | "symlink" | "target-populated" | "unsupported";
}

export interface MigrationEntry {
  kind: UserDataKind;
  from: string;
  to: string;
  status: "copied" | "skipped";
  files: MigrationFileRecord[];
  skipped: MigrationSkipRecord[];
  recordedAt: string;
}

export interface MigrationManifest {
  schema: 1;
  /** Only the opaque directory name is stored, never the raw user id. */
  userDir: string;
  entries: MigrationEntry[];
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

async function fileExists(path: string): Promise<boolean> {
  const info = await lstat(path).catch(() => null);
  return Boolean(info && info.isFile());
}

async function dirExists(path: string): Promise<boolean> {
  const info = await lstat(path).catch(() => null);
  return Boolean(info && info.isDirectory() && !info.isSymbolicLink());
}

async function hasEntries(dir: string): Promise<boolean> {
  const entries = await readdir(dir).catch(() => [] as string[]);
  return entries.length > 0;
}

/**
 * Copy one tree into another without ever overwriting a file.
 *
 * Identical files already present are recorded as `already-present`; different
 * files are recorded as `exists` and left alone. Symlinks are skipped, never
 * followed.
 */
async function copyTreeNoOverwrite(
  fromDir: string,
  toDir: string,
): Promise<{ files: MigrationFileRecord[]; skipped: MigrationSkipRecord[] }> {
  const files: MigrationFileRecord[] = [];
  const skipped: MigrationSkipRecord[] = [];
  const base = resolve(fromDir);
  const target = resolve(toDir);
  await mkdir(target, { recursive: true });

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const source = join(dir, entry.name);
      const rel = relative(base, source).split(sep).join("/");
      const dest = join(target, ...rel.split("/"));
      const info = await lstat(source).catch(() => null);
      if (!info || info.isSymbolicLink()) {
        skipped.push({ path: rel, reason: "symlink" });
        continue;
      }
      if (info.isDirectory()) {
        await mkdir(dest, { recursive: true });
        await walk(source);
        continue;
      }
      if (!info.isFile()) {
        skipped.push({ path: rel, reason: "unsupported" });
        continue;
      }
      let data: Buffer;
      try {
        data = await readFile(source);
      } catch {
        skipped.push({ path: rel, reason: "unsupported" });
        continue;
      }
      const digest = sha256Hex(data);
      if (await fileExists(dest)) {
        const existing = await readFile(dest).catch(() => null);
        skipped.push({
          path: rel,
          reason: existing && sha256Hex(existing) === digest ? "already-present" : "exists",
        });
        continue;
      }
      try {
        await copyFile(source, dest, fsConstants.COPYFILE_EXCL);
        files.push({ path: rel, bytes: info.size, sha256: digest });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          skipped.push({ path: rel, reason: "exists" });
        } else {
          throw error;
        }
      }
    }
  }
  await walk(base);
  return { files, skipped };
}

async function writeManifest(path: string, manifest: MigrationManifest): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomic(path, JSON.stringify(manifest, null, 2));
}

/**
 * Copy a legacy root into the user's new root once, recording a checksum
 * manifest. Returns null when there is no legacy root or it was already
 * handled. The legacy directory is never modified or deleted.
 */
export async function migrateLegacyIfPresent(input: {
  legacyDir: string;
  targetDir: string;
  manifestPath: string;
  kind: UserDataKind;
  userDir: string;
  /** Whether the target already holds data of its own (migration then skips). */
  targetPopulated?: (targetDir: string) => Promise<boolean>;
}): Promise<MigrationEntry | null> {
  if (await fileExists(input.manifestPath)) return null;
  if (!(await dirExists(input.legacyDir))) return null;
  const populated = input.targetPopulated
    ? await input.targetPopulated(input.targetDir)
    : await hasEntries(input.targetDir);
  let entry: MigrationEntry;
  if (populated) {
    entry = {
      kind: input.kind,
      from: input.legacyDir,
      to: input.targetDir,
      status: "skipped",
      files: [],
      skipped: [{ path: ".", reason: "target-populated" }],
      recordedAt: new Date().toISOString(),
    };
  } else {
    const { files, skipped } = await copyTreeNoOverwrite(input.legacyDir, input.targetDir);
    entry = {
      kind: input.kind,
      from: input.legacyDir,
      to: input.targetDir,
      status: "copied",
      files,
      skipped,
      recordedAt: new Date().toISOString(),
    };
  }
  await writeManifest(input.manifestPath, {
    schema: 1,
    userDir: input.userDir,
    entries: [entry],
  });
  return entry;
}

/** Re-hash every recorded file to verify a migration manifest. */
export async function verifyMigrationManifest(
  manifestPath: string,
): Promise<{ ok: boolean; missing: string[]; mismatched: string[] }> {
  const raw = await readFile(manifestPath, "utf8").catch(() => null);
  if (!raw) return { ok: false, missing: [manifestPath], mismatched: [] };
  let manifest: MigrationManifest;
  try {
    manifest = JSON.parse(raw) as MigrationManifest;
  } catch {
    return { ok: false, missing: [manifestPath], mismatched: [] };
  }
  const missing: string[] = [];
  const mismatched: string[] = [];
  for (const entry of manifest.entries ?? []) {
    for (const file of entry.files ?? []) {
      const target = join(entry.to, ...file.path.split("/"));
      const data = await readFile(target).catch(() => null);
      if (!data) missing.push(file.path);
      else if (sha256Hex(data) !== file.sha256) mismatched.push(file.path);
    }
  }
  return { ok: missing.length === 0 && mismatched.length === 0, missing, mismatched };
}

export interface LegacyRootInfo {
  kind: UserDataKind;
  path: string;
  scopeHash: string;
  ownerHash: string;
  files: number;
  bytes: number;
  claimed: boolean;
}

async function dirStats(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(dir, entry.name);
    const info = await lstat(path).catch(() => null);
    if (!info || info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      const nested = await dirStats(path);
      files += nested.files;
      bytes += nested.bytes;
    } else if (info.isFile()) {
      files += 1;
      bytes += info.size;
    }
  }
  return { files, bytes };
}

async function claimedLegacyPaths(baseDir: string): Promise<Set<string>> {
  const claimed = new Set<string>();
  const usersDir = join(baseDir, USERS_DIR);
  const users = await readdir(usersDir).catch(() => [] as string[]);
  for (const user of users) {
    const migrations = await readdir(join(usersDir, user, "migrations")).catch(() => [] as string[]);
    for (const name of migrations) {
      if (!name.endsWith(".json")) continue;
      const raw = await readFile(join(usersDir, user, "migrations", name), "utf8").catch(() => null);
      if (!raw) continue;
      try {
        const manifest = JSON.parse(raw) as MigrationManifest;
        for (const entry of manifest.entries ?? []) claimed.add(resolve(entry.from));
      } catch {
        // An unreadable manifest marks nothing as claimed.
      }
    }
  }
  return claimed;
}

/**
 * List legacy data roots read-only. Nothing is copied, indexed or uploaded; a
 * root whose owner is uncertain stays listed with claimed=false until the user
 * explicitly claims it.
 */
export async function listLegacyRoots(baseDir: string): Promise<LegacyRootInfo[]> {
  const out: LegacyRootInfo[] = [];
  const claimed = await claimedLegacyPaths(baseDir);
  const roots: Array<[UserDataKind, string]> = [
    ["library", join(baseDir, "desktop-library")],
    ["video-jobs", join(baseDir, "desktop-video-jobs")],
  ];
  for (const [kind, parent] of roots) {
    const scopes = await readdir(parent).catch(() => [] as string[]);
    for (const scopeHash of scopes) {
      const scopeDir = join(parent, scopeHash);
      if (!(await dirExists(scopeDir))) continue;
      const owners = await readdir(scopeDir).catch(() => [] as string[]);
      for (const ownerHash of owners) {
        const ownerDir = join(scopeDir, ownerHash);
        if (!(await dirExists(ownerDir))) continue;
        const stats = await dirStats(ownerDir);
        out.push({
          kind,
          path: ownerDir,
          scopeHash,
          ownerHash,
          files: stats.files,
          bytes: stats.bytes,
          claimed: claimed.has(resolve(ownerDir)),
        });
      }
    }
  }
  return out;
}

/**
 * Explicitly claim one legacy root for a signed-in user.
 *
 * The source must sit under the legacy tree for its kind and the target under
 * the user's own opaque directory; files are copied without overwriting and a
 * checksum manifest is written under the user's migrations directory.
 */
export async function claimLegacyRoot(input: {
  baseDir: string;
  userId: string;
  kind: UserDataKind;
  legacyDir: string;
  targetDir: string;
}): Promise<MigrationEntry> {
  const legacyBase = resolve(
    input.baseDir,
    input.kind === "library" ? "desktop-library" : "desktop-video-jobs",
  );
  const legacy = resolve(input.legacyDir);
  if (!isInside(legacyBase, legacy)) throw new Error("LEGACY_ROOT_OUTSIDE_BASE");
  if (!(await dirExists(legacy))) throw new Error("LEGACY_ROOT_MISSING");
  const userRoot = resolve(userDataRoot(input.baseDir, input.userId));
  const target = resolve(input.targetDir);
  if (!isInside(userRoot, target)) throw new Error("TARGET_OUTSIDE_USER_ROOT");
  const { files, skipped } = await copyTreeNoOverwrite(legacy, target);
  const entry: MigrationEntry = {
    kind: input.kind,
    from: legacy,
    to: target,
    status: "copied",
    files,
    skipped,
    recordedAt: new Date().toISOString(),
  };
  const manifestPath = join(
    userRoot,
    "migrations",
    "claim-" + input.kind + "-" + hashPrefix(legacy, 12) + ".json",
  );
  await writeManifest(manifestPath, {
    schema: 1,
    userDir: opaqueUserId(input.userId),
    entries: [entry],
  });
  return entry;
}
