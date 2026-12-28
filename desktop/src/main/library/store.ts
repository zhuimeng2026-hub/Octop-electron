/**
 * Local-first product library store — the Electron port of the Go shell's
 * `library_store.go`.
 *
 * Invariants kept from the Go shell (docs/PRD.md §3.7):
 * - Material bytes and classification live on the client machine; the remote
 *   server is used only transiently for AI recognition.
 * - One owner's library is isolated under a root derived from two hashes, so
 *   neither the base URL nor the owner id appears on disk.
 * - Assets are content-addressed by a sha256 prefix: re-importing the same
 *   bytes is idempotent.
 * - The index is written atomically (tmp + rename), files are 0600 / dirs 0700.
 * - Stored names are sanitised; a forged StoredName cannot escape the assets
 *   directory.
 */

import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";

import { writeFileAtomic } from "../storage/atomic-write";
import {
  legacyLibraryRoot,
  migrateLegacyIfPresent,
  migrationManifestPath,
  opaqueUserId,
  userLibraryRoot,
} from "../storage/user-data-root";

import {
  LibraryError,
  type ArchiveResult,
  type AssetMeta,
  type LocalArchiveGroup,
  type LocalAsset,
  type LocalProduct,
  type LocalProductWithCount,
} from "./library-types";

const INDEX_VERSION = 1;
const INDEX_NAME = "index.json";
const ASSETS_DIR = "assets";

interface LibraryIndex {
  version: number;
  assets: LocalAsset[];
  products: LocalProduct[];
}

function hashPrefix(value: string, bytes: number): string {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, bytes * 2);
}

function assetIDFor(data: Buffer): string {
  return "L" + createHash("sha256").update(data).digest("hex").slice(0, 12);
}

function newProductID(name: string, salt: number, ts: number): string {
  return "P" + createHash("sha256").update(`${name}|${salt}|${ts}`, "utf8").digest("hex").slice(0, 12);
}

/**
 * A filename that cannot escape the assets directory. Matches Go's
 * `safeAssetName`: strip to basename, replace separators/NUL, drop empty.
 */
export function safeAssetName(name: string): string {
  const base = basename(name.replace(/\\/g, "/"));
  const cleaned = base.replace(/[\/\\\0]/g, "_");
  return cleaned === "" || cleaned === "." || cleaned === ".." ? "asset" : cleaned;
}

function stringField(meta: AssetMeta | undefined, key: keyof AssetMeta): string {
  const value = meta?.[key];
  return value === undefined || value === null ? "" : String(value);
}

function stringSliceField(meta: AssetMeta | undefined, key: keyof AssetMeta): string[] | undefined {
  const raw = meta?.[key];
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((item) => item !== undefined && item !== null).map((item) => String(item));
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Owns one owner's library under a stable root.
 *
 * The caller serialises access through an internal mutex-like queue so the
 * index is never read and written concurrently. JS is single-threaded, but
 * the awaits inside a method can interleave, so each mutating method runs its
 * load-modify-save sequence inside `exclusive()`.
 */
export class LocalLibraryStore {
  readonly root: string;
  private readonly indexPath: string;
  private readonly base: string;
  private readonly owner: string;
  private readonly rootParent: string;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(base: string, owner: string, rootParent: string) {
    if (!base || !owner) throw new LibraryError("LIBRARY_INVALID");
    this.base = base;
    this.owner = owner;
    this.rootParent = rootParent;
    // One opaque per-user root: users/<hash>/video... never the raw id.
    this.root = userLibraryRoot(rootParent, owner, base);
    this.indexPath = join(this.root, INDEX_NAME);
  }

  /** Serialise an operation that reads and rewrites the index. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<LibraryIndex> {
    let data: string;
    try {
      data = await readFile(this.indexPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: INDEX_VERSION, assets: [], products: [] };
      }
      throw new LibraryError("LIBRARY_IO");
    }
    let idx: LibraryIndex;
    try {
      idx = JSON.parse(data) as LibraryIndex;
    } catch {
      throw new LibraryError("LIBRARY_INVALID");
    }
    if (idx.version !== INDEX_VERSION || !Array.isArray(idx.assets)) {
      throw new LibraryError("LIBRARY_INVALID");
    }
    if (!Array.isArray(idx.products)) idx.products = [];
    return idx;
  }

  private async save(idx: LibraryIndex): Promise<void> {
    idx.version = INDEX_VERSION;
    idx.assets.sort((a, b) => a.createdAt - b.createdAt);
    const data = JSON.stringify(idx, null, 2);
    try {
      // The atomic write retries the rename, so a reader holding the index
      // open — the dashboard polls the library while the shell writes it —
      // does not turn into a spurious LIBRARY_IO.
      await writeFileAtomic(this.indexPath, data);
    } catch {
      throw new LibraryError("LIBRARY_IO");
    }
  }

  /** Ensure the assets directory exists (called once at construction time). */
  async init(): Promise<void> {
    // Migrate a legacy desktop-library root for this verified owner once.
    // Files are copied without overwriting and the old root stays untouched.
    try {
      await migrateLegacyIfPresent({
        legacyDir: legacyLibraryRoot(this.rootParent, this.base, this.owner),
        targetDir: this.root,
        manifestPath: migrationManifestPath(this.rootParent, this.owner, "library", this.base),
        kind: "library",
        userDir: opaqueUserId(this.owner),
        targetPopulated: async (dir) =>
          Boolean(await stat(join(dir, INDEX_NAME)).catch(() => null)),
      });
    } catch {
      throw new LibraryError("LIBRARY_IO");
    }
    try {
      await mkdir(join(this.root, ASSETS_DIR), { recursive: true, mode: 0o700 });
    } catch {
      throw new LibraryError("LIBRARY_IO");
    }
  }

  /**
   * Write bytes to disk and record (or refresh) their metadata. Re-importing
   * the same bytes keeps the first import's identity and any classification
   * the caller did not supply again.
   */
  async add(filename: string, mediaType: string, data: Buffer, meta?: AssetMeta): Promise<LocalAsset> {
    if (data.length === 0) throw new LibraryError("LIBRARY_INVALID");
    return this.exclusive(async () => {
      const idx = await this.load();
      const id = assetIDFor(data);
      const stored = `${id}-${safeAssetName(filename)}`;
      const dst = join(this.root, ASSETS_DIR, stored);
      try {
        const info = await stat(dst);
        if (!info.isFile() || info.size !== data.length) await writeFile(dst, data, { mode: 0o600 });
      } catch {
        await writeFile(dst, data, { mode: 0o600 }).catch(() => {
          throw new LibraryError("LIBRARY_IO");
        });
      }

      const asset: LocalAsset = {
        id,
        filename,
        mediaType,
        bytes: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
        storedName: stored,
        createdAt: nowSeconds(),
        group: stringField(meta, "group") || undefined,
        category: stringField(meta, "category") || undefined,
        description: stringField(meta, "description") || undefined,
        recognitionError: stringField(meta, "recognitionError") || undefined,
        usage: stringField(meta, "usage") || undefined,
        tags: stringSliceField(meta, "tags"),
      };
      // Drop keys whose value is empty so the JSON stays close to Go's
      // `omitempty` shape.
      pruneEmpty(asset);

      const existingIndex = idx.assets.findIndex((item) => item.id === id);
      if (existingIndex >= 0) {
        const existing = idx.assets[existingIndex] as LocalAsset;
        asset.filename = existing.filename;
        asset.storedName = existing.storedName;
        asset.createdAt = existing.createdAt;
        asset.productId = existing.productId;
        if (meta?.recognitionError === undefined) asset.recognitionError = existing.recognitionError;
        if (!asset.group) asset.group = existing.group;
        if (!asset.category) asset.category = existing.category;
        if (!asset.description) asset.description = existing.description;
        if (!asset.tags?.length) asset.tags = existing.tags;
        pruneEmpty(asset);
        idx.assets[existingIndex] = asset;
      } else {
        idx.assets.push(asset);
      }
      await this.save(idx);
      return asset;
    });
  }

  /** Patch classification fields without touching bytes. */
  async updateMeta(id: string, meta: AssetMeta): Promise<LocalAsset> {
    return this.exclusive(async () => {
      const idx = await this.load();
      const asset = idx.assets.find((item) => item.id === id);
      if (!asset) throw new LibraryError("LIBRARY_NOT_FOUND");
      if (meta.group !== undefined) asset.group = String(meta.group);
      if (meta.category !== undefined) asset.category = String(meta.category);
      if (meta.recognitionError !== undefined) asset.recognitionError = String(meta.recognitionError);
      if (meta.description !== undefined) asset.description = String(meta.description);
      if (meta.tags !== undefined) asset.tags = stringSliceField(meta, "tags");
      pruneEmpty(asset);
      await this.save(idx);
      return { ...asset };
    });
  }

  /** Metadata only — never raw bytes. */
  async list(): Promise<LocalAsset[]> {
    const idx = await this.load();
    const out = idx.assets.map((item) => ({ ...item }));
    out.sort((a, b) => a.createdAt - b.createdAt);
    return out;
  }

  /** Commit a reviewed grouping plan into local products. Idempotent. */
  async archiveGroups(groups: LocalArchiveGroup[]): Promise<ArchiveResult> {
    return this.exclusive(async () => {
      const idx = await this.load();
      const assetByID = new Map(idx.assets.map((asset, i) => [asset.id, i]));
      const productByID = new Set(idx.products.map((product) => product.id));
      let created = 0;
      let reused = 0;
      let filed = 0;
      const missing: string[] = [];

      for (const group of groups) {
        const productID = (group.productId ?? "").trim();
        let target: string;
        if (productID) {
          if (!productByID.has(productID)) throw new LibraryError("LIBRARY_NOT_FOUND");
          reused++;
          target = productID;
        } else {
          const name = (group.name ?? "").trim();
          if (!name) continue;
          target = newProductID(name, idx.products.length, Date.now());
          const product: LocalProduct = {
            id: target,
            name: name.slice(0, 200),
            model: group.model,
            category: group.category,
            sellingPoints: group.sellingPoints,
            createdAt: nowSeconds(),
          };
          pruneEmpty(product);
          idx.products.push(product);
          productByID.add(target);
          created++;
        }
        for (const aid of group.itemIds ?? []) {
          const pos = assetByID.get(aid);
          if (pos === undefined) {
            missing.push(aid);
            continue;
          }
          const asset = idx.assets[pos] as LocalAsset;
          asset.productId = target;
          asset.usage = "scene";
          filed++;
        }
      }
      await this.save(idx);
      return { createdProducts: created, reusedProducts: reused, filedAssets: filed, missingAssets: missing };
    });
  }

  async listProducts(): Promise<LocalProductWithCount[]> {
    const idx = await this.load();
    const counts = new Map<string, number>();
    for (const asset of idx.assets) {
      if (asset.productId) counts.set(asset.productId, (counts.get(asset.productId) ?? 0) + 1);
    }
    const out = idx.products.map((product) => ({
      id: product.id,
      name: product.name,
      model: product.model ?? "",
      category: product.category ?? "",
      sellingPoints: product.sellingPoints ?? [],
      assetCount: counts.get(product.id) ?? 0,
      createdAt: product.createdAt,
    }));
    out.sort((a, b) => a.createdAt - b.createdAt);
    return out;
  }

  async productAssets(productID: string): Promise<LocalAsset[]> {
    const idx = await this.load();
    const out = idx.assets
      .filter((asset) => asset.productId === productID)
      .map((asset) => ({ ...asset }));
    out.sort((a, b) => a.createdAt - b.createdAt);
    return out;
  }

  /** Resolve an asset id to a guarded absolute path. */
  private assetPath(id: string, idx: LibraryIndex): { path: string; asset: LocalAsset } {
    const asset = idx.assets.find((item) => item.id === id);
    if (!asset) throw new LibraryError("LIBRARY_NOT_FOUND");
    const path = join(this.root, ASSETS_DIR, basename(asset.storedName));
    return { path, asset };
  }

  /** Absolute path of one stored asset, checking it is a regular file. */
  async pathFor(id: string): Promise<{ path: string; asset: LocalAsset }> {
    const idx = await this.load();
    const { path, asset } = this.assetPath(id, idx);
    try {
      const info = await stat(path);
      if (!info.isFile()) throw new LibraryError("LIBRARY_NOT_FOUND");
    } catch (error) {
      if (error instanceof LibraryError) throw error;
      throw new LibraryError("LIBRARY_NOT_FOUND");
    }
    return { path, asset };
  }

  /** Raw bytes of one asset, for preview and recognition. */
  async read(id: string): Promise<{ data: Buffer; asset: LocalAsset }> {
    const idx = await this.load();
    const { path, asset } = this.assetPath(id, idx);
    let data: Buffer;
    try {
      data = await readFile(path);
    } catch {
      throw new LibraryError("LIBRARY_IO");
    }
    return { data, asset };
  }

  /** Delete one asset's bytes and metadata. */
  async remove(id: string): Promise<void> {
    await this.exclusive(async () => {
      const idx = await this.load();
      const pos = idx.assets.findIndex((item) => item.id === id);
      if (pos < 0) throw new LibraryError("LIBRARY_NOT_FOUND");
      const asset = idx.assets[pos] as LocalAsset;
      await unlink(join(this.root, ASSETS_DIR, basename(asset.storedName))).catch(() => undefined);
      idx.assets.splice(pos, 1);
      await this.save(idx);
    });
  }

  /**
   * Copy the referenced assets into a render project's assets directory.
   * `wanted` maps an export name (scene asset basename) to a local asset id.
   */
  async copyInto(destDir: string, wanted: Record<string, string>): Promise<void> {
    const names = Object.keys(wanted);
    if (names.length === 0) return;
    await mkdir(destDir, { recursive: true, mode: 0o700 });
    const idx = await this.load();
    for (const exportName of names) {
      if (exportName !== safeAssetName(exportName)) throw new LibraryError("LIBRARY_INVALID");
      const { path } = this.assetPath(wanted[exportName] ?? "", idx);
      const dest = join(destDir, exportName);
      // Guard against a symlink or a path that resolves outside destDir.
      const root = resolve(destDir);
      if (!resolve(dest).startsWith(root + sep)) throw new LibraryError("LIBRARY_INVALID");
      let data: Buffer;
      try {
        data = await readFile(path);
      } catch {
        throw new LibraryError("LIBRARY_IO");
      }
      // wx = create exclusively; an existing export name is skipped, matching
      // Go's O_EXCL behaviour.
      try {
        await writeFile(dest, data, { mode: 0o600, flag: "wx" });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new LibraryError("LIBRARY_IO");
      }
    }
  }

  /** List stored asset ids — used by tests and diagnostics. */
  async storedNames(): Promise<string[]> {
    try {
      return await readdir(join(this.root, ASSETS_DIR));
    } catch {
      return [];
    }
  }
}

/** Drop empty optional fields so records mirror Go's `omitempty` output. */
function pruneEmpty(obj: object): void {
  const record = obj as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (value === "" || value === undefined || (Array.isArray(value) && value.length === 0)) {
      delete record[key];
    }
  }
}

/** A stable pseudo-owner for local render jobs, derived from the store root. */
export function storeJobOwner(root: string): string {
  return "local-" + hashPrefix(root, 8);
}

/** An unguessable token for library render jobs. */
export function libraryToken(): string {
  return randomBytes(16).toString("hex");
}
