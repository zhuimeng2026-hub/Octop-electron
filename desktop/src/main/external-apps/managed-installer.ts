import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ManagedComponentManifest } from "../../shared/ipc-contract";
import { resolveManagedComponentPaths } from "./managed-components";
import type { ManagedComponentRegistration, ManagedComponentState } from "./managed-registry";
import { ManagedComponentRegistry } from "./managed-registry";

export interface ManagedActiveVersion {
  id: string;
  version: string;
  activatedAt: string;
}

export interface ManagedComponentInstallResult {
  id: string;
  version: string;
  state: ManagedComponentState | "active";
  message: string;
  activeVersion: string | null;
  registration: ManagedComponentRegistration;
}

const ACTIVE_FILE = "active.json";

/** Remove .env / .env.* injection files from an installed component tree. */
export async function stripDotEnvFiles(root: string): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      await stripDotEnvFiles(full);
      continue;
    }
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (lower === ".env.example" || lower === ".env.sample") continue;
    if (lower === ".env" || lower.startsWith(".env.")) {
      await rm(full, { force: true }).catch(() => undefined);
    }
  }
}

/**
 * Local-only installer for already available component files.
 *
 * It deliberately does not download anything. A future downloader can place
 * files into this service through installFromDirectory without changing the
 * activation and rollback guarantees.
 */
export class ManagedComponentInstaller {
  private readonly appDataDirectory: string;

  constructor(appDataDirectory: string) {
    this.appDataDirectory = appDataDirectory;
  }

  async inspect(manifest: ManagedComponentManifest): Promise<ManagedComponentInstallResult> {
    const activeVersion = await this.readActiveVersion(manifest.id);
    const registration = this.resolve(manifest);
    const isActive =
      registration.state === "ready" && activeVersion === manifest.version;

    return {
      id: manifest.id,
      version: manifest.version,
      state: isActive ? "active" : registration.state,
      message: isActive ? "受管组件已激活" : registration.message,
      activeVersion,
      registration,
    };
  }

  /**
   * Copy a prepared local component directory into a staging directory,
   * validate the promoted version, then activate it atomically.
   */
  async installFromDirectory(
    manifest: ManagedComponentManifest,
    sourceDirectory: string,
  ): Promise<ManagedComponentInstallResult> {
    const paths = resolveManagedComponentPaths(manifest, this.appDataDirectory);
    if (!paths) throw new Error("受管组件清单未提供");

    const finalDirectory = paths.componentDirectory;
    const stagingDirectory = join(
      this.appDataDirectory,
      "components",
      ".staging",
      manifest.id,
      `${manifest.version}-${randomUUID()}`,
    );
    const activeBefore = await this.readActiveVersion(manifest.id);

    try {
      await mkdir(dirname(stagingDirectory), { recursive: true });
      await cp(sourceDirectory, stagingDirectory, { recursive: true });
      // A component must not carry a .env file that injects an upstream
      // provider key or token into its own process. Remove every .env and
      // .env.* from the staged copy; .env.example stays as documentation.
      await stripDotEnvFiles(stagingDirectory);
      await mkdir(dirname(finalDirectory), { recursive: true });

      // Never replace an existing version in place. It may be the active one.
      await rename(stagingDirectory, finalDirectory);

      const checked = await this.inspect(manifest);
      if (checked.registration.state !== "ready") {
        await rm(finalDirectory, { recursive: true, force: true });
        return {
          ...checked,
          activeVersion: activeBefore,
          message: `安装健康检查失败：${checked.registration.message}`,
        };
      }

      return await this.activate(manifest);
    } catch (error) {
      await rm(stagingDirectory, { recursive: true, force: true });
      // If validation failed after promotion, the caller's active version is
      // still untouched; only this newly installed, non-active version may be
      // removed.
      if (activeBefore !== manifest.version) {
        const current = await this.readActiveVersion(manifest.id);
        if (current === activeBefore) {
          // No state repair is needed; this branch documents the invariant.
        }
      }
      throw error;
    }
  }

  async activate(
    manifest: ManagedComponentManifest,
  ): Promise<ManagedComponentInstallResult> {
    const checked = await this.inspect(manifest);
    if (checked.registration.state !== "ready" && checked.state !== "active") {
      return {
        ...checked,
        message: `无法激活：${checked.registration.message}`,
      };
    }

    await this.writeActiveVersion({
      id: manifest.id,
      version: manifest.version,
      activatedAt: new Date().toISOString(),
    });
    return {
      ...checked,
      state: "active",
      activeVersion: manifest.version,
      message: "受管组件已激活",
    };
  }

  async rollback(
    manifest: ManagedComponentManifest,
    version: string,
  ): Promise<ManagedComponentInstallResult> {
    const target = { ...manifest, version };
    const checked = await this.inspect(target);
    if (checked.registration.state !== "ready") {
      return {
        ...checked,
        message: `无法回滚：${checked.registration.message}`,
      };
    }
    return this.activate(target);
  }

  private resolve(manifest: ManagedComponentManifest): ManagedComponentRegistration {
    return new ManagedComponentRegistry(this.appDataDirectory, [manifest]).resolve(
      manifest.id,
    );
  }

  private activeFile(id: string): string {
    return join(this.appDataDirectory, "components", id, ACTIVE_FILE);
  }

  private async readActiveVersion(id: string): Promise<string | null> {
    try {
      const raw = JSON.parse(await readFile(this.activeFile(id), "utf8")) as Partial<ManagedActiveVersion>;
      return raw.id === id && typeof raw.version === "string" ? raw.version : null;
    } catch {
      return null;
    }
  }

  private async writeActiveVersion(state: ManagedActiveVersion): Promise<void> {
    const target = this.activeFile(state.id);
    const temporary = `${target}.tmp-${randomUUID()}`;
    await mkdir(dirname(target), { recursive: true });
    await writeFile(temporary, JSON.stringify(state, null, 2) + "\n", "utf8");
    await rename(temporary, target);
  }
}
