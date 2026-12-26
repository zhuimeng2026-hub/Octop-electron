/**
 * Local-material library bridge — the Electron port of the retired Go shell's
 * `library_bridge.go` action dispatcher.
 *
 * The dashboard reaches this through `window.octopDesktopLibrary.request(action, token, payload)`.
 * Two rules shape this module:
 *
 * - **The owner is never taken from the page.** The bearer token is resolved
 *   against the server (`/api/auth/me`) so two accounts on one machine never
 *   share a library directory — the same guard the Go shell had.
 * - **Bytes never leave the machine.** The server is only used for stateless
 *   AI recognition; the material itself is read and stored locally.
 */

import { readFile } from "node:fs/promises";

import { LibraryError, type AssetMeta, type LocalArchiveGroup } from "./library-types";
import { LocalLibraryStore } from "./store";
import {
  claimLegacyRoot,
  listLegacyRoots,
  userLibraryRoot,
  userVideoJobsRoot,
} from "../storage/user-data-root";
import { runCapsuleConversationLibrary } from "../video/capsule-conversation-library";
import {
  collectImagePaths,
  libraryPathsPayload,
  mimeTypeFor,
  normalizeMode,
  recognizeBytes,
} from "./recognize";

/** Actions the dashboard may invoke. */
export type LibraryAction =
  | "pickFiles"
  | "pickDirectory"
  | "ingest"
  | "recognizeExisting"
  | "list"
  | "updateMeta"
  | "remove"
  | "listProducts"
  | "productAssets"
  | "archiveGroups"
  | "read"
  | "assetPath"
  | "renderLocal"
  | "saveLocal"
  | "saveLocalBatch"
  | "jobStatus"
  | "listLegacyRoots"
  | "claimLegacyRoot"
  | "capsuleDraft";

/**
 * The pieces of the shell this module needs. Declared structurally so the
 * wiring can be unit tested without booting Electron.
 */
export interface LibraryBridgeDeps {
  /** Resolve the owner id for a bearer token; throws when the token is bad. */
  owner(token: string): Promise<string>;
  /** Base URL of the Octop API, used for the stateless recognize call. */
  apiBaseURL(): string | null;
  /** Root under which one owner's library directory is created. */
  octopHome: string;
  /** Directory holding the video runtime (node + desktop-worker.mjs). */
  runtimeDir: string;
  /** Native file/directory pickers; both resolve to null when cancelled. */
  pickFiles(): Promise<string[] | null>;
  pickDirectory(): Promise<string | null>;
  /** Native save dialog for a finished render. */
  save(fileName: string, sourcePath: string): Promise<boolean>;
  /** The local render bridge (see `render.ts`). */
  render: {
    renderLocal(
      store: LocalLibraryStore,
      body: Record<string, unknown>,
    ): Promise<{ jobId: string; state: string }>;
    saveLocal(store: LocalLibraryStore, id: string, batch: boolean): Promise<{ saved: boolean }>;
    jobStatus(store: LocalLibraryStore, id: string): Promise<unknown>;
  };
  /** Called once per owner so the shell can find local renders by job id. */
  onStore?(owner: string, store: LocalLibraryStore): void;
  logger(line: string): void;
}

/** The store for one owner, created on demand and cached per owner. */
const stores = new Map<string, LocalLibraryStore>();

function storeFor(deps: LibraryBridgeDeps, owner: string): LocalLibraryStore {
  const cached = stores.get(owner);
  if (cached) return cached;
  const base = deps.apiBaseURL();
  if (!base) throw new LibraryError("INTERNAL");
  const store = new LocalLibraryStore(base, owner, deps.octopHome);
  stores.set(owner, store);
  deps.onStore?.(owner, store);
  return store;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function stringPayload(payload: Record<string, unknown>, key: string): string {
  return asString(payload[key]);
}

/**
 * Dispatch one library action.
 *
 * `token` is the page's bearer token; `payload` carries the action's own
 * arguments. Every failure is thrown as a {@link LibraryError} so the IPC
 * layer can hand the code to the dashboard unchanged.
 */
export async function libraryAction(
  deps: LibraryBridgeDeps,
  action: string,
  token: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  if (!token) throw new LibraryError("AUTH_REQUIRED");
  const owner = await deps.owner(token);
  const store = storeFor(deps, owner);
  await store.init();

  switch (action) {
    case "list":
      return store.list();

    case "pickFiles": {
      const paths = await deps.pickFiles();
      if (!paths) throw new LibraryError("CANCELLED");
      return libraryPathsPayload(paths);
    }

    case "pickDirectory": {
      const chosen = await deps.pickDirectory();
      if (!chosen) throw new LibraryError("CANCELLED");
      return libraryPathsPayload(await collectImagePaths(chosen));
    }

    case "ingest":
      return ingest(deps, store, token, asRecord(payload["body"]));

    case "recognizeExisting":
      return recognizeExisting(deps, store, token, asRecord(payload["body"]));

    case "updateMeta": {
      const body = asRecord(payload["body"]);
      const id = asString(body["id"]);
      if (!id) throw new LibraryError("LIBRARY_INVALID");
      return store.updateMeta(id, asRecord(body["meta"]) as AssetMeta);
    }

    case "archiveGroups": {
      const body = asRecord(payload["body"]);
      const groups = body["groups"];
      if (!Array.isArray(groups) || groups.length === 0) {
        throw new LibraryError("LIBRARY_INVALID");
      }
      return store.archiveGroups(groups as LocalArchiveGroup[]);
    }

    case "listProducts":
      return store.listProducts();

    case "capsuleDraft":
      return runCapsuleConversationLibrary(store, payload);

    case "productAssets": {
      const id = stringPayload(payload, "id");
      if (!id) throw new LibraryError("LIBRARY_INVALID");
      return store.productAssets(id);
    }

    case "remove": {
      const id = stringPayload(payload, "id");
      if (!id) throw new LibraryError("LIBRARY_INVALID");
      await store.remove(id);
      return { ok: true };
    }

    case "read": {
      const id = stringPayload(payload, "id");
      if (!id) throw new LibraryError("LIBRARY_INVALID");
      const { data, asset } = await store.read(id);
      return { id, mediaType: asset.mediaType, data: data.toString("base64") };
    }

    // The absolute path of one stored asset. A downstream local tool — the
    // video studio, for instance — needs a real file path, not the bytes.
    case "assetPath": {
      const id = stringPayload(payload, "id");
      if (!id) throw new LibraryError("LIBRARY_INVALID");
      const { path, asset } = await store.pathFor(id);
      return { id, path, mediaType: asset.mediaType, filename: asset.filename };
    }

    case "renderLocal": {
      const body = asRecord(payload["body"]);
      return deps.render.renderLocal(store, body);
    }

    case "saveLocal": {
      const id = stringPayload(payload, "id");
      if (!id) throw new LibraryError("LIBRARY_INVALID");
      return deps.render.saveLocal(store, id, false);
    }

    case "saveLocalBatch": {
      const id = stringPayload(payload, "id");
      if (!id) throw new LibraryError("LIBRARY_INVALID");
      return deps.render.saveLocal(store, id, true);
    }

    case "jobStatus": {
      const id = stringPayload(payload, "id");
      if (!id) throw new LibraryError("LIBRARY_INVALID");
      return deps.render.jobStatus(store, id);
    }

    // Legacy roots whose owner is uncertain: list read-only, then copy one
    // into the signed-in user's opaque root only after an explicit claim.
    case "listLegacyRoots":
      return listLegacyRoots(deps.octopHome);

    case "claimLegacyRoot": {
      const body = asRecord(payload["body"]);
      const kind = body["kind"] === "video-jobs"
        ? "video-jobs"
        : body["kind"] === "library"
          ? "library"
          : null;
      const legacyDir = asString(body["path"]);
      const base = deps.apiBaseURL();
      if (!kind || !legacyDir || !base) throw new LibraryError("LIBRARY_INVALID");
      const targetDir = kind === "library"
        ? userLibraryRoot(deps.octopHome, owner, base)
        : userVideoJobsRoot(deps.octopHome, owner, base);
      try {
        return await claimLegacyRoot({
          baseDir: deps.octopHome,
          userId: owner,
          kind,
          legacyDir,
          targetDir,
        });
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        if (
          code === "LEGACY_ROOT_OUTSIDE_BASE" ||
          code === "LEGACY_ROOT_MISSING" ||
          code === "TARGET_OUTSIDE_USER_ROOT" ||
          code === "USER_ID_REQUIRED"
        ) {
          throw new LibraryError("LIBRARY_INVALID");
        }
        throw new LibraryError("LIBRARY_IO");
      }
    }

    default:
      throw new LibraryError("LIBRARY_INVALID");
  }
}

/**
 * Import the picked files into the library, optionally classifying each one.
 *
 * A recognition failure does not abort the import: the bytes are still stored
 * and the asset records the error, so the user can retry the classification
 * later instead of losing the material.
 */
async function ingest(
  deps: LibraryBridgeDeps,
  store: LocalLibraryStore,
  token: string,
  body: Record<string, unknown>,
): Promise<{ items: unknown[] }> {
  const paths = Array.isArray(body["paths"]) ? (body["paths"] as unknown[]) : [];
  const wantRecognize = body["recognize"] !== false;
  const mode = normalizeMode(body["mode"]);
  const items: unknown[] = [];
  for (const raw of paths) {
    const path = asString(raw);
    if (!path) continue;
    let data: Buffer;
    try {
      data = await readFile(path);
    } catch {
      throw new LibraryError("LIBRARY_IO");
    }
    if (data.length === 0) continue;
    const mediaType = mimeTypeFor(path);
    let meta: AssetMeta = {};
    if (wantRecognize) {
      try {
        const recognized = await recognizeBytes(
          token,
          data,
          mediaType,
          folderHintOf(path),
          mode,
          deps.apiBaseURL,
        );
        meta = recognizedMeta(recognized);
      } catch (error) {
        meta = { recognitionError: libraryErrorMessage(error) };
      }
    }
    const asset = await store.add(path.split(/[\\/]/).pop() ?? "asset", mediaType, data, meta);
    items.push(asset);
  }
  return { items };
}

/** Re-classify assets that are already in the library. */
async function recognizeExisting(
  deps: LibraryBridgeDeps,
  store: LocalLibraryStore,
  token: string,
  body: Record<string, unknown>,
): Promise<{ items: unknown[] }> {
  const ids = Array.isArray(body["ids"]) ? (body["ids"] as unknown[]) : [];
  const mode = normalizeMode(body["mode"]);
  const items: unknown[] = [];
  for (const raw of ids) {
    const id = asString(raw);
    if (!id) continue;
    const { data, asset } = await store.read(id);
    try {
      const recognized = await recognizeBytes(
        token,
        data,
        asset.mediaType,
        "",
        mode,
        deps.apiBaseURL,
      );
      items.push(await store.updateMeta(id, recognizedMeta(recognized)));
    } catch (error) {
      items.push(await store.updateMeta(id, { recognitionError: libraryErrorMessage(error) }));
    }
  }
  return { items };
}

/** The parent directory of a picked file — the server's `paths` hint. */
function folderHintOf(path: string): string {
  const parts = path.split(/[\\/]/);
  parts.pop();
  return parts.join("/");
}

/** Pick the classification fields the server returned. */
function recognizedMeta(recognized: Record<string, unknown>): AssetMeta {
  const meta: AssetMeta = {};
  const group = recognized["group"];
  const category = recognized["category"];
  const description = recognized["description"];
  const tags = recognized["tags"];
  if (typeof group === "string" && group) meta.group = group;
  if (typeof category === "string" && category) meta.category = category;
  if (typeof description === "string" && description) meta.description = description;
  if (Array.isArray(tags)) meta.tags = tags.map((tag) => String(tag));
  return meta;
}

function libraryErrorMessage(error: unknown): string {
  if (error instanceof LibraryError) return error.code;
  return "RECOGNITION_FAILED";
}
