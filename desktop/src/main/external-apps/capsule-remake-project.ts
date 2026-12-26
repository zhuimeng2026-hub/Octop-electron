import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { ExternalAppConfig } from "../../shared/ipc-contract";
import { resolveCommand } from "./validate";

const run = promisify(execFile);
const requiredFiles = ["remake_brief.md", "remake_brief.json", "recipe_options.md", "inputs/reference_sheet.json"];

async function hasFile(path: string): Promise<boolean> {
  const stat = await fs.lstat(path).catch(() => null);
  return Boolean(stat?.isFile() && stat.size > 0);
}

export async function findCapsuleRemakeRunner(entries: ExternalAppConfig[]) {
  for (const entry of entries) {
    const script = join(entry.path, "scripts", "remake_reference.py");
    if (await hasFile(script)) {
      return { root: entry.path, command: resolveCommand(entry), script };
    }
  }
  return null;
}

type RemakeRunner = NonNullable<Awaited<ReturnType<typeof findCapsuleRemakeRunner>>>;

async function isComplete(directory: string): Promise<boolean> {
  return (await Promise.all(requiredFiles.map((file) => hasFile(join(directory, file))))).every(Boolean);
}

function projectDirectoryName(packageDir: string, jobId: string): string {
  const key = createHash("sha256").update(jobId).update("\0").update(packageDir).digest("hex").slice(0, 20);
  return `remake-${key}`;
}

export async function findCapsuleRemakeWorkspaceJob(runner: RemakeRunner, workspace: string, jobs: unknown[]) {
  const project = await fs.realpath(workspace).catch(() => null);
  const output = join(await fs.realpath(runner.root), "output");
  if (!project || dirname(project) !== output || !/^remake-[a-f0-9]{20}$/.test(basename(project))) return null;
  for (const item of jobs) {
    if (!item || typeof item !== "object") continue;
    const { job_id: jobId, out_dir: directory, status } = item as Record<string, unknown>;
    if (status !== "completed" || typeof jobId !== "string" || !jobId || typeof directory !== "string" || !isAbsolute(directory)) continue;
    const outDir = await fs.realpath(directory).catch(() => null);
    if (outDir && projectDirectoryName(outDir, jobId) === basename(project) &&
        await capsuleRemakeProject(runner, outDir, jobId, "open") === project) {
      return { jobId, outDir };
    }
  }
  return null;
}

/**
 * The product a commerce remake is built around.
 *
 * The studio's brief reads it from a file, so the caller passes the product
 * as data and the shell writes it next to the project.
 */
export interface RemakeProduct {
  name: string;
  selling_points?: string[];
  images: string[];
}

/** The package directory must already have been confirmed against the rea-video job. */
export async function capsuleRemakeProject(
  runner: RemakeRunner,
  packageDir: string,
  jobId: string,
  action: "create" | "open",
  product?: RemakeProduct | null,
): Promise<string | null> {
  const root = await fs.realpath(runner.root);
  const output = join(root, "output");
  if (action === "create") await fs.mkdir(output, { recursive: true });
  if (await fs.realpath(output).catch(() => null) !== output) return null;

  const project = join(output, projectDirectoryName(packageDir, jobId));
  const existing = await fs.lstat(project).catch(() => null);
  if (existing) return existing.isDirectory() && await isComplete(project) ? project : null;
  if (action === "open") return null;

  const staged = await fs.mkdtemp(join(output, ".remake-"));
  try {
    const args = [runner.script, "start", "--package", packageDir, "-o", staged];
    if (product && (product.name || product.images?.length)) {
      // The brief reads the product from a file, so it never has to survive a
      // command line. It sits beside the brief it belongs to.
      const productFile = join(staged, "inputs", "product.json");
      await fs.mkdir(join(staged, "inputs"), { recursive: true });
      await fs.writeFile(
        productFile,
        JSON.stringify(
          {
            name: product.name ?? "",
            selling_points: product.selling_points ?? [],
            images: product.images ?? [],
          },
          null,
          2,
        ),
        "utf8",
      );
      args.push("--product", productFile);
    }
    args.push("--", packageDir);
    await run(runner.command, args, {
      cwd: root,
      timeout: 120_000,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
    });
    if (!await isComplete(staged)) return null;
    try {
      await fs.rename(staged, project);
    } catch (error) {
      // A concurrent request may already have published the same project.
      if (await fs.realpath(project).catch(() => null) !== project || !await isComplete(project)) throw error;
    }
    return project;
  } finally {
    if (dirname(staged) === output) await fs.rm(staged, { recursive: true, force: true });
  }
}
