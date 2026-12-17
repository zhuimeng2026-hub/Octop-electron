/** Process-level runtime shard state shared by first-boot and the dashboard bridge. */

import { join } from "node:path";
import { promises as fs } from "node:fs";
import { installRuntime, loadRuntimeManifest, runtimeManifestURLs, runtimePlatform } from "./download";
import {
  ComponentNetwork,
} from "../video/network";
import type { RuntimeErrorCode, RuntimeManifest, RuntimePartsSnapshot, RuntimePartStatus } from "./types";
import { RuntimeInstallError, runtimeErrorCode } from "./types";

export interface RuntimeManagerOptions {
  root: string;
  cacheDir: string;
  manifestURL: string;
  manifestSHA256?: string;
  logger: (line: string) => void;
}

/** Tracks one manifest's parts and serializes all installs into one slot. */
export class RuntimeManager {
  private readonly root: string;
  private readonly cacheDir: string;
  private readonly manifestURL: string;
  private readonly manifestSHA256?: string;
  private readonly logger: (line: string) => void;
  private manifest: RuntimeManifest | null = null;
  private network: ComponentNetwork | null = null;
  private readonly status = new Map<string, RuntimePartStatus>();
  private running: Promise<void> | null = null;

  constructor(options: RuntimeManagerOptions) {
    this.root = options.root;
    this.cacheDir = options.cacheDir;
    this.manifestURL = options.manifestURL;
    this.manifestSHA256 = options.manifestSHA256;
    this.logger = options.logger;
  }

  private async ensureManifest(): Promise<{ manifest: RuntimeManifest; network: ComponentNetwork }> {
    if (this.manifest && this.network) return { manifest: this.manifest, network: this.network };
    const urls = runtimeManifestURLs(this.manifestURL);
    if (!urls.length) throw new RuntimeInstallError("RUNTIME_UNAVAILABLE");
    const network = new ComponentNetwork(urls, this.logger);
    await network.initialize();
    const manifest = await loadRuntimeManifest(urls, network, this.logger, this.manifestSHA256);
    this.manifest = manifest;
    this.network = network;
    return { manifest, network };
  }

  private seed(manifest: RuntimeManifest): void {
    for (const part of manifest.parts) {
      if (!this.status.has(part.id)) {
        this.status.set(part.id, {
          id: part.id,
          required: part.required === true,
          state: "pending",
          received: 0,
          total: part.size ?? 0,
        });
      }
    }
  }

  snapshot(): RuntimePartsSnapshot {
    return {
      version: 1,
      ready: [...this.status.values()].some((part) => part.state === "done"),
      parts: [...this.status.values()].map((part) => ({ ...part })),
    };
  }

  /** Install all required parts (first boot). Concurrent calls share one run. */
  installRequired(): Promise<void> {
    return this.install(undefined);
  }

  /** Install one optional part; root parts are rejected. */
  installPart(part: string): Promise<void> {
    if (!part || typeof part !== "string") {
      return Promise.reject(new RuntimeInstallError("NOT_FOUND"));
    }
    return this.install([part]);
  }

  private install(partIDs?: string[]): Promise<void> {
    if (this.running) return this.running;
    const run = this.run(partIDs).finally(() => {
      this.running = null;
    });
    this.running = run;
    return run;
  }

  private async run(partIDs?: string[]): Promise<void> {
    const { manifest, network } = await this.ensureManifest();
    this.seed(manifest);
    const targets = partIDs ?? manifest.parts.filter((part) => part.required).map((part) => part.id);
    for (const id of targets) {
      const entry = this.status.get(id);
      if (entry) {
        entry.state = "active";
        entry.received = 0;
        entry.errorCode = undefined;
      }
    }
    try {
      await installRuntime({
        root: this.root,
        cacheDir: this.cacheDir,
        manifest,
        network,
        logger: this.logger,
        partIDs,
        defaultConnections: 4,
        onProgress: (progress) => {
          const entry = this.status.get(progress.partId);
          if (!entry) return;
          entry.received = progress.received;
          entry.total = progress.total;
        },
      });
      for (const id of targets) {
        const entry = this.status.get(id);
        if (entry) {
          entry.state = "done";
          entry.received = entry.total;
        }
      }
      await writeRuntimeVersion(this.root, manifest.version);
    } catch (error) {
      const code: RuntimeErrorCode = runtimeErrorCode(error);
      for (const id of targets) {
        const entry = this.status.get(id);
        if (entry) {
          entry.state = "failed";
          entry.errorCode = code;
        }
      }
      throw new RuntimeInstallError(code);
    }
  }
}

async function writeRuntimeVersion(root: string, version: string): Promise<void> {
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(join(root, "version.json"), JSON.stringify({ version }, null, 2), "utf8");
}

/** The manager created during boot, read by the runtime IPC bridge. */
let runtimeManager: RuntimeManager | null = null;

export function setRuntimeManager(manager: RuntimeManager | null): void {
  runtimeManager = manager;
}

export function getRuntimeManager(): RuntimeManager | null {
  return runtimeManager;
}

export { runtimePlatform };
