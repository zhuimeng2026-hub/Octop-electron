import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type {
  LocalRemakeDraft,
  LocalRemakeEditorState,
  LocalRemakeOriginalShot,
  LocalRemakeProductState,
} from "../../shared/ipc-contract";
import { needsCommandInterpreter } from "./spawn";
import { listMediaToolCandidates, resolveMediaTool } from "./tool-paths";
import { isPhysicalInside } from "./validate";

const execFileAsync = promisify(execFile);

/**
 * Run a media tool and capture its output.
 *
 * `ffmpeg` is often on PATH as a `.bat` or `.cmd` shim — a toolchain wrapper
 * that forwards to the real binary. Windows refuses to spawn those directly
 * (`EINVAL`), so they go through the command interpreter instead. Every other
 * executable is spawned as-is, which keeps the argument list free of shell
 * quoting surprises.
 */
async function run(
  command: string,
  args: string[],
  options: { cwd?: string; timeout?: number },
): Promise<{ stdout: string; stderr: string }> {
  const spawnOptions = {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    timeout: options.timeout,
    windowsHide: true,
  };
  if (needsCommandInterpreter(command)) {
    const interpreter = process.env.ComSpec ?? "cmd.exe";
    return execFileAsync(interpreter, ["/c", command, ...args], spawnOptions);
  }
  return execFileAsync(command, args, spawnOptions);
}

type Shot = LocalRemakeDraft["shots"][number];
type ReferenceShot = { shot: number; start: number; end: number };
/**
 * The product a commerce remake is built around.
 *
 * The sheet carries it so the editor can offer the product photo as a picture
 * for the shots that show the product. The photos are absolute paths on this
 * machine: the studio read them from the product library.
 */
type ReferenceProduct = {
  name?: string;
  selling_points?: string[];
  images?: string[];
  /**
   * The shots the reference video shows a product in.
   *
   * The breakdown named them, either by reading the material text or by
   * looking at the picture. These are the shots a product photo could
   * replace; they say nothing about what the editor has already done.
   */
  shots?: number[];
};
type ReferenceSheet = {
  shots: ReferenceShot[];
  captions?: Array<{ start: number; end: number; text: string }>;
  transcript?: Array<{ start: number; end: number; text: string }>;
  aspect?: string;
  product?: ReferenceProduct | null;
};
type Media = "video" | "voice" | "music";

export class LocalRemakeError extends Error {
  readonly status: "invalidDraft" | "missingMedia" | "missingRuntime" | "busy";
  /**
   * Machine-readable detail about a runtime problem.
   *
   * The renderer turns this into a message the user can act on, so it has to
   * say *which* tool was missing and *where* the shell looked. Without it the
   * only thing the user sees is "FFmpeg 不可用", which reads as "the machine
   * has no FFmpeg" even when the shell simply looked in the wrong place.
   */
  readonly detail?: string;

  constructor(status: LocalRemakeError["status"], detail?: string) {
    super(status);
    this.status = status;
    this.detail = detail;
  }
}

export const localRemakeOutput = (project: string) =>
  join(project, "release", "local-remake.mp4");
const draftPath = (project: string) => join(project, "local-draft.json");

/**
 * A rendered version of the remake.
 *
 * Every "apply and render" produces its own file so an older take stays
 * playable and a failed render never overwrites a finished one. The version
 * number is the identity: it never moves backwards, and a retry reuses the
 * number it was given instead of burning a new one.
 */
export interface LocalRemakeVersion {
  /** 1-based version number. */
  version: number;
  /** Where the rendered file lives, relative to the project. */
  relativePath: string;
  /** Whether the render finished. A version can exist without its video. */
  rendered: boolean;
  /** Byte size of the rendered file, or 0 when it is missing. */
  size: number;
  /** Modification time of the rendered file, or 0 when it is missing. */
  modifiedAt: number;
}

const VERSION_DIR = "release";
const VERSION_PATTERN = /^v(\d+)$/;

const versionDir = (project: string, version: number) =>
  join(project, VERSION_DIR, `v${version}`);
/** Where the render of one version lives. */
export const localRemakeVersionOutput = (project: string, version: number) =>
  join(versionDir(project, version), "local-remake.mp4");
const versionOutput = localRemakeVersionOutput;
const versionDraftPath = (project: string, version: number) =>
  join(project, `local-draft.v${version}.json`);

/**
 * The version to render next.
 *
 * The highest version on disk wins, so a version whose render failed still
 * counts: the retry targets the same number instead of skipping ahead.
 */
export async function nextLocalRemakeVersion(project: string): Promise<number> {
  let highest = 0;
  const releases = await fs.readdir(join(project, VERSION_DIR), { withFileTypes: true }).catch(() => []);
  for (const entry of releases) {
    if (!entry.isDirectory()) continue;
    const match = VERSION_PATTERN.exec(entry.name);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  const drafts = await fs.readdir(project).catch(() => []);
  for (const name of drafts) {
    const match = /^local-draft\.v(\d+)\.json$/.exec(name);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return highest + 1;
}

/** Every version of this remake, oldest first. */
export async function listLocalRemakeVersions(project: string): Promise<LocalRemakeVersion[]> {
  const releases = await fs.readdir(join(project, VERSION_DIR), { withFileTypes: true }).catch(() => []);
  const versions: LocalRemakeVersion[] = [];
  for (const entry of releases) {
    if (!entry.isDirectory()) continue;
    const match = VERSION_PATTERN.exec(entry.name);
    if (!match) continue;
    const version = Number(match[1]);
    const file = versionOutput(project, version);
    const stat = await fs.stat(file).catch(() => null);
    versions.push({
      version,
      relativePath: `${VERSION_DIR}/v${version}/local-remake.mp4`,
      rendered: Boolean(stat?.isFile() && stat.size > 0),
      size: stat?.size ?? 0,
      modifiedAt: stat?.mtimeMs ?? 0,
    });
  }
  return versions.sort((a, b) => a.version - b.version);
}

const activeRenders = new Set<string>();

export function localRemakeAsset(project: string, kind: Media, id = 0): string {
  return join(project, "local-assets", `${id}-${kind}.media`);
}

async function isFile(path: string): Promise<boolean> {
  if (!path) return false;
  const stat = await fs.stat(path).catch(() => null);
  return Boolean(stat?.isFile() && stat.size > 0);
}

async function writableDirectory(path: string): Promise<void> {
  await fs.mkdir(path, { recursive: true });
  if ((await fs.realpath(path)) !== path)
    throw new Error("Invalid project directory");
}

export async function importLocalRemakeAsset(
  project: string,
  kind: Media,
  shotId: number,
  path: string,
) {
  const target = localRemakeAsset(project, kind, shotId);
  if (!(await isFile(path))) throw new LocalRemakeError("missingMedia");
  if (activeRenders.has(project)) throw new LocalRemakeError("busy");
  await writableDirectory(dirname(target));
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.copyFile(path, temp);
    await fs.rename(temp, target);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

/**
 * Put the product photo in place of a shot's picture.
 *
 * The picture is a still, and the renderer already knows how to hold one for
 * the length of a shot. The shot is switched to the local picture, so the
 * product replaces whatever the reference video showed there.
 */
export async function applyLocalRemakeProduct(
  project: string,
  shotId: number,
  image: string,
) {
  await importLocalRemakeAsset(project, "video", shotId, image);
  const draft = await readLocalDraft(project);
  const shots = draft.shots.map((shot) =>
    shot.id === shotId ? { ...shot, video: "local" as const } : shot,
  );
  await writeLocalDraft(project, { ...draft, shots });
}

/**
 * Put the product photo in every named shot at once.
 *
 * The breakdown names the shots where the reference video showed a product.
 * Replacing all of them in one go saves the user a click per shot, and the
 * picture of a shot is a file of its own, so the shots do not depend on each
 * other.
 */
export async function applyLocalRemakeProductToAll(
  project: string,
  shotIds: number[],
  image: string,
) {
  if (!shotIds.length) return;
  for (const shotId of shotIds) {
    await importLocalRemakeAsset(project, "video", shotId, image);
  }
  const wanted = new Set(shotIds);
  const draft = await readLocalDraft(project);
  const shots = draft.shots.map((shot) =>
    wanted.has(shot.id) ? { ...shot, video: "local" as const } : shot,
  );
  await writeLocalDraft(project, { ...draft, shots });
}

function isAspect(value: unknown): value is LocalRemakeDraft["aspect"] {
  return value === "9:16" || value === "16:9" || value === "1:1";
}

function normalizeDraft(
  input: unknown,
  reference: ReferenceShot[],
  legacyMusic: LocalRemakeDraft["musicSource"],
): LocalRemakeDraft {
  const draft = input as
    | (Omit<LocalRemakeDraft, "shots"> & {
        shots: Array<Shot & { voice?: boolean }>;
      })
    | null;
  const musicSource = draft?.musicSource ?? legacyMusic;
  // Drafts saved before dialogue volume existed fall back to full loudness.
  const dialogueVolume =
    typeof draft?.dialogueVolume === "number" &&
    Number.isFinite(draft.dialogueVolume)
      ? draft.dialogueVolume
      : 1;
  const musicVolume = draft?.musicVolume ?? 0.2;
  if (
    !draft ||
    !isAspect(draft.aspect) ||
    (draft.resolution !== 720 && draft.resolution !== 1080) ||
    (draft.fit !== "crop" && draft.fit !== "pad") ||
    !Number.isFinite(dialogueVolume) ||
    dialogueVolume < 0 ||
    dialogueVolume > 1 ||
    !Number.isFinite(musicVolume) ||
    musicVolume < 0 ||
    musicVolume > 1 ||
    !["none", "original", "reference", "local"].includes(musicSource) ||
    !Array.isArray(draft.shots) ||
    draft.shots.length !== reference.length
  ) {
    throw new LocalRemakeError("invalidDraft");
  }
  const ids = new Set(reference.map((shot) => shot.shot));
  const shots = draft.shots.map((shot): Shot => {
    const dialogue = shot?.dialogue ?? "";
    const dialogueSource =
      shot?.dialogueSource ?? (shot?.voice === true ? "local" : "original");
    // Older drafts only had whole-video audio settings. Filling the per-shot
    // values here means the editor always shows a real default and the
    // renderer never has to guess which volume a shot should use.
    const shotDialogueVolume = shot?.dialogueVolume ?? dialogueVolume;
    const shotMusicSource = shot?.musicSource ?? musicSource;
    const shotMusicVolume = shot?.musicVolume ?? musicVolume;
    if (
      !shot ||
      !ids.delete(shot.id) ||
      !Number.isFinite(shot.duration) ||
      shot.duration < 0.1 ||
      shot.duration > 120 ||
      typeof shot.caption !== "string" ||
      shot.caption.length > 300 ||
      !["none", "source", "local"].includes(shot.video) ||
      typeof dialogue !== "string" ||
      dialogue.length > 1000 ||
      !["original", "reference", "local", "none"].includes(dialogueSource) ||
      !Number.isFinite(shotDialogueVolume) ||
      shotDialogueVolume < 0 ||
      shotDialogueVolume > 1 ||
      !["none", "original", "reference", "local"].includes(shotMusicSource) ||
      !Number.isFinite(shotMusicVolume) ||
      shotMusicVolume < 0 ||
      shotMusicVolume > 1
    ) {
      throw new LocalRemakeError("invalidDraft");
    }
    const { id, duration, caption, video } = shot;
    return {
      id,
      duration,
      caption,
      video,
      dialogue,
      dialogueSource,
      dialogueVolume: shotDialogueVolume,
      musicSource: shotMusicSource,
      musicVolume: shotMusicVolume,
    };
  });
  return {
    aspect: draft.aspect,
    resolution: draft.resolution,
    fit: draft.fit,
    dialogueVolume,
    musicVolume,
    musicSource,
    shots,
  };
}

async function referenceStem(packageDir: string, name: "vocals" | "music") {
  if (!packageDir) return "";
  const path = join(packageDir, "stems", `${name}.wav`);
  return (await fs.realpath(path).catch(() => "")) === path &&
    (await isFile(path))
    ? path
    : "";
}

export async function readLocalRemake(
  project: string,
  source: string,
  input?: unknown,
  packageDir = "",
  version?: number,
) {
  const sheet = JSON.parse(
    await fs.readFile(join(project, "inputs", "reference_sheet.json"), "utf8"),
  ) as ReferenceSheet;
  const shots = sheet.shots;
  // The breakdown package never contains per-shot MP4s. When the original
  // video is still on disk we can reconstruct every shot from its start/end
  // times, so the editor should open with usable footage already filled in
  // instead of asking the user to confirm 24 "missing" shots.
  const sourceAvailable = await isFile(source);
  if (
    !Array.isArray(shots) ||
    shots.length === 0 ||
    shots.length > 300 ||
    shots.some(
      (shot) =>
        !Number.isSafeInteger(shot?.shot) ||
        shot.shot < 1 ||
        !Number.isFinite(shot.start) ||
        !Number.isFinite(shot.end) ||
        shot.start < 0 ||
        shot.end <= shot.start,
    )
  ) {
    throw new LocalRemakeError("invalidDraft");
  }
  const saved = await fs
    .readFile(version === undefined ? draftPath(project) : versionDraftPath(project, version), "utf8")
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  const [hasMusic, vocals, music] = await Promise.all([
    isFile(localRemakeAsset(project, "music")),
    referenceStem(packageDir, "vocals"),
    referenceStem(packageDir, "music"),
  ]);
  const separated = Boolean(vocals && music);
  const draft = normalizeDraft(
    input ??
      (saved === null
        ? {
            aspect: isAspect(sheet.aspect) ? sheet.aspect : "9:16",
            resolution: 720,
            fit: "pad",
            dialogueVolume: 1,
            musicVolume: 0.2,
            musicSource: separated ? "reference" : "none",
            shots: shots.map((shot) => ({
              id: shot.shot,
              duration:
                Math.round(
                  Math.min(120, Math.max(0.1, shot.end - shot.start)) * 1000,
                ) / 1000,
              caption: (sheet.captions ?? [])
                .filter(
                  (caption) =>
                    caption.start >= shot.start && caption.start < shot.end,
                )
                .map((caption) => caption.text)
                .join("\n")
                .slice(0, 300),
              video: sourceAvailable ? "source" : "none",
              dialogue: (sheet.transcript ?? [])
                .filter(
                  (line) => line.start >= shot.start && line.start < shot.end,
                )
                .map((line) => line.text)
                .join("\n")
                .slice(0, 1000),
              dialogueSource: separated ? "reference" : "original",
              dialogueVolume: 1,
              musicSource: separated ? "reference" : "none",
              musicVolume: 0.2,
            })),
          }
        : JSON.parse(saved)),
    shots,
    hasMusic ? "local" : "none",
  );
  if (sourceAvailable && draft.shots.some((shot) => shot.video === "none")) {
    draft.shots = draft.shots.map((shot) =>
      shot.video === "none" ? { ...shot, video: "source" as const } : shot,
    );
  }
  const [videoIds, voiceIds] = await Promise.all([
    Promise.all(
      draft.shots.map(async ({ id }) =>
        (await isFile(localRemakeAsset(project, "video", id))) ? id : 0,
      ),
    ),
    Promise.all(
      draft.shots.map(async ({ id }) =>
        (await isFile(localRemakeAsset(project, "voice", id))) ? id : 0,
      ),
    ),
  ]);
  const state: LocalRemakeEditorState = {
    draft,
    sourceAvailable,
    hasMusic,
    hasReferenceDialogue: Boolean(vocals),
    hasReferenceMusic: Boolean(music),
    videoIds: videoIds.filter(Boolean),
    voiceIds: voiceIds.filter(Boolean),
    originalShots: originalShotTexts(sheet, shots),
    versions: await listLocalRemakeVersions(project),
    product: await readProduct(sheet, project),
  };
  return { state, shots };
}

/**
 * The product this remake is built around, with the shots that show one and
 * the shots that already use it.
 *
 * Two different questions, kept apart on purpose:
 *
 * - `suggestedShots` is what the breakdown said: the shots where the
 *   reference video shows a product, so a product photo could go there.
 * - `shots` is what the editor already did: a shot counts as using the
 *   product when the picture file in the project is one of the product
 *   photos. The picture is copied into the project when the user applies it,
 *   so the copy is what identifies the shot.
 *
 * Mixing them up would make the editor label a shot as already replaced
 * because the breakdown mentioned a product in it.
 */
async function readProduct(
  sheet: ReferenceSheet,
  project: string,
): Promise<LocalRemakeProductState | undefined> {
  const product = sheet.product;
  if (!product) return undefined;
  const images = (product.images ?? []).filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
  const name = (product.name ?? "").trim();
  if (!name && !images.length) return undefined;
  const productShots: number[] = [];
  for (const shot of sheet.shots ?? []) {
    const asset = localRemakeAsset(project, "video", shot.shot);
    if (!(await isFile(asset))) continue;
    const copied = await fs.readFile(asset).catch(() => null);
    if (!copied) continue;
    for (const image of images) {
      const original = await fs.readFile(image).catch(() => null);
      if (original && original.equals(copied)) {
        productShots.push(shot.shot);
        break;
      }
    }
  }
  const known = new Set((sheet.shots ?? []).map((shot) => shot.shot));
  const suggestedShots = (product.shots ?? []).filter((number) =>
    known.has(number),
  );
  return {
    name,
    sellingPoints: (product.selling_points ?? []).filter(
      (item): item is string => typeof item === "string",
    ),
    images,
    shots: productShots,
    suggestedShots,
  };
}

/**
 * The wording the breakdown produced, per shot.
 *
 * The draft holds what the project says now; a change card has to show what
 * it said before, and the reference sheet is the only place the original
 * captions and dialogue survive once the draft is edited.
 */
function originalShotTexts(
  sheet: ReferenceSheet,
  shots: ReferenceShot[],
): LocalRemakeOriginalShot[] {
  return shots.map((shot) => ({
    id: shot.shot,
    caption: (sheet.captions ?? [])
      .filter((caption) => caption.start >= shot.start && caption.start < shot.end)
      .map((caption) => caption.text)
      .join("\n")
      .slice(0, 300),
    dialogue: (sheet.transcript ?? [])
      .filter((line) => line.start >= shot.start && line.start < shot.end)
      .map((line) => line.text)
      .join("\n")
      .slice(0, 1000),
  }));
}

/** The draft as it is saved, so a change can be made without the editor. */
export async function readLocalDraft(project: string): Promise<LocalRemakeDraft> {
  const raw = await fs.readFile(draftPath(project), "utf8").catch(() => null);
  if (!raw) throw new LocalRemakeError("invalidDraft");
  const draft = JSON.parse(raw) as LocalRemakeDraft;
  if (!draft || !Array.isArray(draft.shots)) throw new LocalRemakeError("invalidDraft");
  return draft;
}

async function writeLocalDraft(project: string, draft: LocalRemakeDraft, version?: number) {
  const target = draftPath(project);
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(draft, null, 2), { flag: "wx" });
    await fs.rename(temp, target);
  } finally {
    await fs.rm(temp, { force: true });
  }
  // The version snapshot is what a change card compares against: without it
  // the previous wording is gone the moment the draft is overwritten.
  if (version === undefined) return;
  const snapshot = versionDraftPath(project, version);
  const snapshotTemp = `${snapshot}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(snapshotTemp, JSON.stringify(draft, null, 2), { flag: "wx" });
    await fs.rename(snapshotTemp, snapshot);
  } finally {
    await fs.rm(snapshotTemp, { force: true });
  }
}

export async function saveLocalRemake(
  project: string,
  draft: LocalRemakeDraft,
  version?: number,
) {
  if (activeRenders.has(project)) throw new LocalRemakeError("busy");
  await writeLocalDraft(project, draft, version);
}

function dimensions(draft: LocalRemakeDraft): [number, number] {
  const short = draft.resolution;
  const long = (short * 16) / 9;
  return draft.aspect === "9:16"
    ? [short, long]
    : draft.aspect === "16:9"
    ? [long, short]
    : [short, short];
}

/**
 * The filters the render relies on.
 *
 * `ffmpeg` on PATH is not always a full build: a toolchain shim may point at
 * a trimmed binary (Remotion's bundled compositor, for one) that ships
 * without the video filters. The render would then fail deep inside ffmpeg
 * with a filter-parse error, so the capability is checked up front and
 * reported as a missing runtime instead.
 */
const REQUIRED_FFMPEG_FILTERS = ["pad", "scale", "drawtext", "tpad", "apad", "amix"];

/**
 * Check that the ffmpeg can run the filters the render needs.
 *
 * Throws `missingRuntime` when the binary is unusable or too limited. The
 * detail names the binary and the filters that were missing, so the user is
 * told which tool to replace instead of guessing.
 */
async function missingFfmpegFilters(ffmpeg: string): Promise<string[] | null> {
  let listing: string;
  try {
    const { stdout, stderr } = await run(
      ffmpeg,
      ["-hide_banner", "-filters"],
      { timeout: 20_000 },
    );
    listing = `${stdout}\n${stderr}`;
  } catch {
    // The binary does not run at all — unusable, but not "missing filters".
    return null;
  }
  return REQUIRED_FFMPEG_FILTERS.filter(
    (name) => !new RegExp(`\\b${name}\\b`).test(listing),
  );
}

/**
 * Find the font used to burn the captions in.
 *
 * A green build must not depend on the fonts installed on the machine: a
 * colleague's Windows may be a Server core image without the Chinese UI
 * fonts, and the render would then produce boxes instead of captions. The
 * application directory wins — a font shipped next to the application is the
 * one the release was tested with — and the system font is only a fallback
 * for development machines.
 *
 * The candidates are the ones that carry the Chinese glyphs the captions
 * need. `msyh.ttc` (Microsoft YaHei) is the default; the others cover the
 * cases where only a simplified-Chinese or traditional-Chinese face is
 * installed.
 */
const CAPTION_FONT_FILES = ["msyh.ttc", "simhei.ttf", "simsun.ttc"];

export function findCaptionFont(
  applicationDirectory: string,
  platform: NodeJS.Platform = process.platform,
  windir: string = process.env.WINDIR ?? "C:/Windows",
  strictGreen = false,
): string {
  const root = applicationDirectory.trim();
  if (root) {
    for (const dir of ["data/tools", "tools", "resources/tools"]) {
      for (const name of CAPTION_FONT_FILES) {
        const candidate = join(root, dir, name);
        if (existsSync(candidate) && (!strictGreen || isPhysicalInside(candidate, root)))
          return candidate;
      }
    }
  }
  if (strictGreen || platform !== "win32") return "";
  for (const name of CAPTION_FONT_FILES) {
    const candidate = join(windir, "Fonts", name);
    if (existsSync(candidate)) return candidate;
  }
  return "";
}

/**
 * Resolve the render tools, skipping the ones that cannot do the job.
 *
 * Every ffmpeg candidate is tried until one has the required filters. A
 * toolchain shim on `PATH` (`ffmpeg.bat`) often points at a trimmed build
 * without `pad` / `drawtext`; stopping at the first `PATH` hit would report
 * "this machine has no FFmpeg" while a complete build sits further down the
 * same `PATH`.
 *
 * When nothing qualifies, the error names every candidate it rejected and why,
 * so the user can see that the machine *does* have FFmpeg — just not one this
 * render can use.
 */
async function resolveRenderToolsChecked(
  applicationDirectory: string,
  strictGreen = false,
): Promise<{ ffmpeg: string; ffprobe: string }> {
  const candidates = listMediaToolCandidates("ffmpeg", applicationDirectory, strictGreen);
  const searched = strictGreen
    ? `应用目录 ${applicationDirectory}`
    : applicationDirectory.trim()
      ? `应用目录 ${applicationDirectory} 与系统 PATH`
      : "系统 PATH";
  const rejected: string[] = [];
  for (const candidate of candidates) {
    const missing = await missingFfmpegFilters(candidate.path);
    if (missing === null) {
      rejected.push(`${candidate.path}（无法运行）`);
      continue;
    }
    if (missing.length === 0) {
      const ffprobe = await resolveMediaTool("ffprobe", applicationDirectory, undefined, strictGreen);
      if (!ffprobe) {
        throw new LocalRemakeError(
          "missingRuntime",
          `未找到 ffprobe，已查找${searched}。`,
        );
      }
      return { ffmpeg: candidate.path, ffprobe: ffprobe.path };
    }
    rejected.push(`${candidate.path}（缺少滤镜：${missing.join("、")}）`);
  }

  if (rejected.length === 0) {
    throw new LocalRemakeError(
      "missingRuntime",
      `未找到 ffmpeg（已查找${searched}）`,
    );
  }
  throw new LocalRemakeError(
    "missingRuntime",
    `已找到 ffmpeg，但没有一份具备所需滤镜（已查找${searched}）：${rejected.join("；")}`,
  );
}

/**
 * Whether the file carries an audio track.
 *
 * A file that is not media at all — a product photo, for one — makes the
 * probe fail rather than answer. That is not an audio track; it is simply
 * no audio, so the caller can go on without it.
 */
export async function hasAudio(probe: string, path: string): Promise<boolean> {
  try {
    const { stdout } = await run(
      probe,
      [
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "stream=index",
        "-of",
        "csv=p=0",
        path,
      ],
      { timeout: 20_000 },
    );
    return Boolean(stdout.trim());
  } catch {
    return false;
  }
}

export async function renderLocalRemake(
  project: string,
  source: string,
  state: LocalRemakeEditorState,
  reference: ReferenceShot[],
  packageDir = "",
  applicationDirectory = "",
  strictGreen = false,
  version?: number,
) {
  if (activeRenders.has(project)) throw new LocalRemakeError("busy");
  const { draft } = state;
  const [vocals, music] = await Promise.all([
    referenceStem(packageDir, "vocals"),
    referenceStem(packageDir, "music"),
  ]);
  if (
    draft.shots.some(
      (shot) =>
        shot.video === "none" ||
        (shot.video === "source" && !state.sourceAvailable) ||
        (shot.video === "local" && !state.videoIds.includes(shot.id)) ||
        (shot.dialogueSource === "local" &&
          !state.voiceIds.includes(shot.id)) ||
        (shot.dialogueSource === "reference" && !vocals) ||
        (shot.musicSource === "reference" && !music) ||
        (shot.musicSource === "local" && !state.hasMusic) ||
        (shot.musicSource === "original" && !state.sourceAvailable),
    ) ||
    (draft.musicSource === "reference" && !music) ||
    (draft.musicSource === "original" && !state.sourceAvailable) ||
    (draft.musicSource === "local" && !state.hasMusic)
  )
    throw new LocalRemakeError("missingMedia");
  const { ffmpeg, ffprobe } = await resolveRenderToolsChecked(applicationDirectory, strictGreen);
  if (activeRenders.has(project)) throw new LocalRemakeError("busy");
  activeRenders.add(project);
  let staging: string | undefined;
  try {
    await writeLocalDraft(project, draft, version);
    // The versioned file is the result; the flat path is a copy that keeps
    // the older "has a render" probe working.
    const output = version === undefined
      ? localRemakeOutput(project)
      : versionOutput(project, version);
    await writableDirectory(dirname(output));
    const cwd = (staging = await fs.mkdtemp(join(project, ".local-render-")));
    const ff = (args: string[]) =>
      run(ffmpeg, ["-nostdin", "-v", "error", "-y", ...args], {
        cwd,
        timeout: 180_000,
      });
    const [width, height] = dimensions(draft);
    const fit = draft.fit === "crop" ? "increase" : "decrease";
    const resize =
      draft.fit === "crop"
        ? `crop=${width}:${height}`
        : `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`;
    const hasCaptions = draft.shots.some((shot) => shot.caption.trim());
    const font = hasCaptions
      ? findCaptionFont(applicationDirectory, process.platform, process.env.WINDIR, strictGreen)
      : "";
    const hasFont = !!font && (await isFile(font));
    if (strictGreen && hasCaptions && !hasFont)
      throw new LocalRemakeError("missingRuntime", "应用目录中缺少字幕字体，请安装媒体工具及字体。");
    if (hasFont) await fs.copyFile(font, join(cwd, "caption-font.ttc"));
    const fontOption = hasFont ? "fontfile=caption-font.ttc:" : "";
    const segments: string[] = [];
    // Imported music is one continuous file: each shot picks up where the
    // previous one stopped instead of restarting from the beginning.
    let musicOffset = 0;
    for (const [index, shot] of draft.shots.entries()) {
      const ref = reference.find((item) => item.shot === shot.id)!;
      const shotDialogueVolume = shot.dialogueVolume ?? draft.dialogueVolume;
      const shotMusicSource = shot.musicSource ?? draft.musicSource;
      const shotMusicVolume = shot.musicVolume ?? draft.musicVolume;
      const clip =
        shot.video === "source"
          ? source
          : localRemakeAsset(project, "video", shot.id);
      const offset = shot.video === "source" ? ["-ss", String(ref.start)] : [];
      const sourceDuration =
        shot.video === "source"
          ? Math.min(shot.duration, ref.end - ref.start)
          : shot.duration;
      const audio =
        shot.dialogueSource === "local"
          ? localRemakeAsset(project, "voice", shot.id)
          : shot.dialogueSource === "reference"
          ? vocals
          : shot.dialogueSource === "original"
          ? clip
          : "";
      const audioAvailable = Boolean(audio && (await hasAudio(ffprobe, audio)));
      if (shot.dialogueSource === "local" && !audioAvailable)
        throw new LocalRemakeError("missingMedia");
      const referenceDuration = Math.min(shot.duration, ref.end - ref.start);
      const referenceOffset = [
        "-ss",
        String(ref.start),
        "-t",
        String(referenceDuration),
      ];
      const audioInput = audioAvailable
        ? [
            ...(shot.dialogueSource === "reference"
              ? referenceOffset
              : [
                  ...(shot.dialogueSource === "original" ? offset : []),
                  "-t",
                  String(
                    shot.dialogueSource === "original"
                      ? sourceDuration
                      : shot.duration,
                  ),
                ]),
            "-i",
            audio,
          ]
        : ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"];
      // Dialogue and background are independent tracks. Reference ambience
      // comes from the separated stem; "original" reopens the clip as a
      // second input so its room tone can be kept while replacing the voice.
      // When the chosen picture already carries the mixed audio, adding it
      // again would double the sound, so that combination is skipped.
      const clipCarriesMixedAudio =
        shot.dialogueSource === "original" && shot.video === "source";
      // An imported track can always be layered on top. Separated/original
      // ambience is skipped when the picture already carries the same sound,
      // otherwise the room tone would be doubled.
      const perShotAmbience =
        shotMusicVolume > 0 &&
        (shotMusicSource === "local" ||
          (!clipCarriesMixedAudio &&
            (shotMusicSource === "reference" ||
              shotMusicSource === "original")));
      const ambienceAvailable =
        perShotAmbience &&
        (shotMusicSource === "local"
          ? state.hasMusic
          : shotMusicSource === "reference"
          ? Boolean(music)
          : await hasAudio(ffprobe, clip));
      const musicInput = ambienceAvailable
        ? shotMusicSource === "local"
          ? [
              "-stream_loop",
              "-1",
              "-ss",
              String(musicOffset),
              "-i",
              localRemakeAsset(project, "music"),
            ]
          : [
              ...referenceOffset,
              "-i",
              shotMusicSource === "original" ? clip : music,
            ]
        : [];
      const audioOutput = ambienceAvailable
        ? [
            "-filter_complex",
            `[1:a]volume=${shotDialogueVolume},apad[voice];[2:a]volume=${shotMusicVolume}[music];[voice][music]amix=inputs=2:duration=first:normalize=0[a]`,
            "-map",
            "[a]",
          ]
        : ["-map", "1:a:0", "-af", `volume=${shotDialogueVolume},apad`];
      let filter = `scale=${width}:${height}:force_original_aspect_ratio=${fit}:force_divisible_by=2,${resize},setsar=1,fps=30,tpad=stop_mode=clone:stop_duration=${shot.duration}`;
      if (shot.caption.trim()) {
        await fs.writeFile(join(cwd, "caption.txt"), shot.caption, "utf8");
        filter += `,drawtext=${fontOption}textfile=caption.txt:expansion=none:fontsize=h/23:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=8:x=(w-tw)/2:y=h-th-h/12`;
      }
      const segment = `shot-${index}.mp4`;
      await ff([
        ...offset,
        "-t",
        String(sourceDuration),
        "-i",
        clip,
        ...audioInput,
        ...musicInput,
        "-map",
        "0:v:0",
        ...audioOutput,
        "-vf",
        filter,
        "-t",
        String(shot.duration),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-ar",
        "48000",
        "-ac",
        "2",
        segment,
      ]);
      segments.push(segment);
      musicOffset += shot.duration;
    }
    await fs.writeFile(
      join(cwd, "concat.txt"),
      segments.map((file) => `file '${file}'`).join("\n"),
      "utf8",
    );
    await ff([
      "-f",
      "concat",
      "-safe",
      "1",
      "-i",
      "concat.txt",
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      "joined.mp4",
    ]);
    // Imported music is already mixed per shot, which also lets a single
    // shot mute or replace it without a second pass over the whole video.
    const finished = join(cwd, "joined.mp4");
    if (!(await isFile(finished))) throw new Error("FFmpeg produced no video");
    await fs.rename(finished, output);
    if (version !== undefined) {
      // The flat path is a copy, not a hard link: the two files then have
      // their own timestamps, so "is this the render I just did" stays
      // answerable by fingerprint.
      await fs.copyFile(output, localRemakeOutput(project));
    }
    return output;
  } finally {
    activeRenders.delete(project);
    if (staging) await fs.rm(staging, { recursive: true, force: true });
  }
}
