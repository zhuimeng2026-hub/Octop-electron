import {
  getDesktopBridge,
  isDramaError,
  type DramaCapabilities,
  type DramaGenerateStoryInput,
  type DramaGenerateStoryResult,
  type DramaJob,
  type DramaJobKey,
  type DramaLoadKey,
  type DramaPreview,
  type DramaPreviewKey,
  type DramaProject,
  type DramaResponse,
  type DramaDeliverKey,
  type DramaDeliverResult,
  type DramaV1Bridge,
} from "../../utils/desktopBridge";
import { logClientEvent, logClientError } from "../../utils/clientLog";
import {
  ANONYMOUS_ACCOUNT_KEY,
  dramaStorageKey,
  DRAMA_BRIDGE_STORAGE_BASE,
} from "./account";
import { generateStoryFromQuestion } from "./story";
import {
  makeDramaError,
  validateContract,
  validatePolicyContent,
} from "./validation";
import {
  hasRenderedSample,
  hasStageApproval,
  sampleApproved,
} from "./workflow";

interface MockJob extends DramaJob {
  project_key: string;
  created_at: string;
  updated_at: string;
}

interface MockStore {
  projects: Record<string, DramaProject>;
  jobs: Record<string, MockJob>;
}

const memoryStores = new Map<string, MockStore>();

export function mockBridgeStorageKey(accountKey: string): string {
  return dramaStorageKey(DRAMA_BRIDGE_STORAGE_BASE, accountKey);
}

function emptyStore(): MockStore {
  return { projects: {}, jobs: {} };
}

function bridgeKey(
  project: Pick<DramaProject, "project_id" | "episode_id">,
): string {
  return `${project.project_id}::${project.episode_id}`;
}

function logRejected(
  step: string,
  error: { code: string; message: string },
  data?: Record<string, string | number | boolean | null | undefined>,
): void {
  logClientEvent({
    scope: "micro-drama",
    step,
    level: "error",
    detail: `${error.code}: ${error.message}`,
    data,
  });
}

function readStore(accountKey: string): MockStore {
  if (typeof window === "undefined") {
    let store = memoryStores.get(accountKey);
    if (!store) {
      store = emptyStore();
      memoryStores.set(accountKey, store);
    }
    return store;
  }
  try {
    const raw = window.localStorage.getItem(mockBridgeStorageKey(accountKey));
    if (!raw) {
      // Storage is authoritative when available: clearing it resets the mock
      // store instead of resurrecting stale in-memory state.
      const store = emptyStore();
      memoryStores.set(accountKey, store);
      return store;
    }
    const parsed = JSON.parse(raw) as Partial<MockStore>;
    if (!parsed || typeof parsed !== "object") {
      const store = emptyStore();
      memoryStores.set(accountKey, store);
      return store;
    }
    const store: MockStore = {
      projects: parsed.projects ?? {},
      jobs: parsed.jobs ?? {},
    };
    memoryStores.set(accountKey, store);
    return store;
  } catch (error) {
    logClientError("micro-drama", "mock.store_read_failed", error);
    return memoryStores.get(accountKey) ?? emptyStore();
  }
}

function writeStore(accountKey: string, store: MockStore): void {
  memoryStores.set(accountKey, store);
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      mockBridgeStorageKey(accountKey),
      JSON.stringify(store),
    );
  } catch (error) {
    // ignore unavailable storage; memory store remains authoritative for this tab
    logClientError("micro-drama", "mock.store_write_failed", error);
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function publicJob(job: MockJob): DramaJob {
  return {
    job_id: job.job_id,
    status: job.status,
    revision: job.revision,
    progress: job.progress,
    output_id: job.output_id,
    mode: job.mode,
    failed_scene_ids: job.failed_scene_ids,
    purpose: job.purpose,
    sample_version: job.sample_version,
  };
}

function isActiveJob(job: MockJob): boolean {
  return (
    job.status === "queued" ||
    job.status === "rendering" ||
    job.status === "paused" ||
    job.status === "reconciling"
  );
}

function nowIso(): string {
  return new Date().toISOString();
}

async function createMockPlaybackUrl(
  job: MockJob,
  project: DramaProject | undefined,
): Promise<string | null> {
  if (
    typeof document === "undefined" ||
    typeof MediaRecorder === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return null;
  }
  const aspect = project?.aspect_ratio ?? "9:16";
  const width = aspect === "16:9" ? 320 : aspect === "1:1" ? 200 : 180;
  const height = aspect === "16:9" ? 180 : aspect === "1:1" ? 200 : 320;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx || typeof canvas.captureStream !== "function") return null;
  const mimeCandidates = [
    "video/webm;codecs=vp8",
    "video/webm;codecs=vp9",
    "video/webm",
  ];
  const mimeType =
    mimeCandidates.find(
      (candidate) =>
        typeof MediaRecorder.isTypeSupported !== "function" ||
        MediaRecorder.isTypeSupported(candidate),
    ) ?? "video/webm";
  const stream = canvas.captureStream(10);
  const chunks: Blob[] = [];
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, { mimeType });
  } catch {
    stream.getTracks().forEach((track) => track.stop());
    return null;
  }
  const finished = new Promise<boolean>((resolve) => {
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    };
    recorder.onstop = () => resolve(chunks.length > 0);
    recorder.onerror = () => resolve(false);
  });
  try {
    recorder.start();
    const lines = [
      "MOCK PREVIEW",
      project?.title ?? "micro-drama",
      `r${job.revision} · v${job.sample_version ?? "-"}`,
      `${job.job_id}`,
      `${project?.duration_sec ?? 0}s · ${aspect}`,
    ];
    for (let frame = 0; frame < 8; frame += 1) {
      ctx.fillStyle = frame % 2 === 0 ? "#10233f" : "#17325a";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#ffffff";
      ctx.font = "12px sans-serif";
      lines.forEach((line, index) => {
        ctx.fillText(line.slice(0, 26), 10, 28 + index * 20);
      });
      await new Promise((resolve) => window.setTimeout(resolve, 70));
    }
    recorder.stop();
    const ok = await finished;
    stream.getTracks().forEach((track) => track.stop());
    if (!ok) return null;
    const blob = new Blob(chunks, { type: "video/webm" });
    if (blob.size <= 0) return null;
    return URL.createObjectURL(blob);
  } catch {
    try {
      stream.getTracks().forEach((track) => track.stop());
    } catch {
      // ignore cleanup failure
    }
    return null;
  }
}

/** Local dev-only mock implementing the frozen dramaV1 bridge contract (R2). */
export function createMockDramaBridge(
  accountKey: string = ANONYMOUS_ACCOUNT_KEY,
): DramaV1Bridge {
  return {
    async capabilities(): Promise<DramaResponse<DramaCapabilities>> {
      return {
        mode: "mock",
        account_scope: accountKey === ANONYMOUS_ACCOUNT_KEY ? "" : accountKey,
        story: true,
        video: true,
        tts: true,
        compose: true,
        probe: true,
      };
    },

    async save(project: DramaProject): Promise<DramaResponse<DramaProject>> {
      const contractIssue = validateContract(project);
      if (contractIssue) {
        logRejected("mock.save_rejected", contractIssue, {
          project_id: project.project_id,
          episode_id: project.episode_id,
          revision: project.revision,
        });
        return { error: contractIssue };
      }
      const store = readStore(accountKey);
      const key = bridgeKey(project);
      const existing = store.projects[key];
      if (existing && project.revision < existing.revision) {
        return makeDramaError(
          "INVALID_CONTRACT",
          "Stale revision cannot overwrite a newer project",
          false,
        );
      }
      store.projects[key] = clone(project);
      writeStore(accountKey, store);
      return clone(project);
    },

    async load(key: DramaLoadKey): Promise<DramaResponse<DramaProject>> {
      const store = readStore(accountKey);
      const found = store.projects[`${key.project_id}::${key.episode_id}`];
      if (!found) {
        const { error } = makeDramaError(
          "INVALID_CONTRACT",
          "Project not found",
          false,
        );
        logRejected("mock.load_not_found", error, {
          project_id: key.project_id,
          episode_id: key.episode_id,
        });
        return { error };
      }
      return clone(found);
    },

    async generateStory(
      input: DramaGenerateStoryInput,
    ): Promise<DramaResponse<DramaGenerateStoryResult>> {
      const { project, question } = input;
      const store = readStore(accountKey);
      const saved = store.projects[bridgeKey(project)];
      if (!saved || saved.revision !== project.revision) {
        return makeDramaError(
          "INVALID_CONTRACT",
          "Story generation is stale for this account/project/revision",
          false,
        );
      }
      if (saved.project_id !== project.project_id) {
        return makeDramaError(
          "INVALID_CONTRACT",
          "Story generation project does not match the account store",
          false,
        );
      }
      const result = generateStoryFromQuestion(
        question,
        project.policy_facts ?? [],
        project.characters,
        {
          duration_sec: project.duration_sec,
          shot_count: project.scenes.length,
        },
      );
      return clone({
        revision: saved.revision,
        outline: result.outline,
        scenes: result.scenes,
      });
    },

    async submit(project: DramaProject): Promise<DramaResponse<DramaJob>> {
      const store = readStore(accountKey);
      const saved = store.projects[bridgeKey(project)];
      if (!saved || saved.revision !== project.revision) {
        const { error } = makeDramaError(
          "REVIEW_REQUIRED",
          "Submit must match the saved approved revision",
          false,
        );
        logRejected("mock.submit_revision_mismatch", error, {
          project_id: project.project_id,
          episode_id: project.episode_id,
          revision: project.revision,
          saved_revision: saved?.revision ?? "none",
        });
        return { error };
      }
      const contractIssue = validateContract(project);
      if (contractIssue) {
        logRejected("mock.submit_rejected", contractIssue, {
          project_id: project.project_id,
          episode_id: project.episode_id,
          revision: project.revision,
        });
        return { error: contractIssue };
      }
      const policyIssue = validatePolicyContent(project);
      if (policyIssue) {
        logRejected("mock.submit_rejected", policyIssue, {
          project_id: project.project_id,
          episode_id: project.episode_id,
          revision: project.revision,
        });
        return { error: policyIssue };
      }
      const purpose = project.purpose ?? "sample";
      if (purpose === "sample") {
        if (!hasStageApproval(project, "script")) {
          return makeDramaError(
            "REVIEW_REQUIRED",
            "Script sign-off is required before sample generation",
            false,
          );
        }
      } else {
        if (
          !hasRenderedSample(project) ||
          !sampleApproved(project) ||
          !project.sample_job_id ||
          project.sample_job_id !== project.last_sample?.job_id ||
          project.sample_version !== project.last_sample?.sample_version
        ) {
          return makeDramaError(
            "REVIEW_REQUIRED",
            "Production requires a signed rendered sample and matching sample_job_id",
            false,
          );
        }
      }
      const activeJob = Object.values(store.jobs).find(isActiveJob);
      if (activeJob) {
        const { error } = makeDramaError(
          "QUEUE_BUSY",
          "The single render slot is busy",
          true,
        );
        logRejected("mock.submit_queue_busy", error, {
          project_id: project.project_id,
          episode_id: project.episode_id,
          active_job_id: activeJob.job_id,
        });
        return { error };
      }
      const effectiveSampleVersion =
        purpose === "sample"
          ? project.sample_version ?? 1
          : project.sample_version;
      const duplicate = Object.values(store.jobs).find(
        (job) =>
          job.project_key === bridgeKey(project) &&
          job.revision === project.revision &&
          (job.purpose ?? "sample") === purpose &&
          job.sample_version === effectiveSampleVersion &&
          job.status === "rendered",
      );
      if (duplicate) {
        const { error } = makeDramaError(
          "DUPLICATE_CHARGE_GUARD",
          "This revision, purpose and sample version already produced an output",
          false,
        );
        logRejected("mock.submit_duplicate", error, {
          project_id: project.project_id,
          episode_id: project.episode_id,
          revision: project.revision,
        });
        return { error };
      }
      const now = nowIso();
      const job: MockJob = {
        job_id: `job_${Date.now().toString(36)}${Math.floor(
          Math.random() * 1296,
        )
          .toString(36)
          .padStart(2, "0")}`,
        status: "queued",
        revision: project.revision,
        progress: 0,
        output_id: null,
        mode: "mock",
        failed_scene_ids: [],
        purpose,
        sample_version: effectiveSampleVersion,
        project_key: bridgeKey(project),
        created_at: now,
        updated_at: now,
      };
      store.jobs[job.job_id] = job;
      writeStore(accountKey, store);
      logClientEvent({
        scope: "micro-drama",
        step: "mock.submit_enqueued",
        data: {
          job_id: job.job_id,
          project_id: project.project_id,
          episode_id: project.episode_id,
          revision: project.revision,
        },
      });
      return clone(publicJob(job));
    },

    async getJob(key: DramaJobKey): Promise<DramaResponse<DramaJob>> {
      const store = readStore(accountKey);
      const job = store.jobs[key.job_id];
      if (!job) {
        const { error } = makeDramaError(
          "INVALID_CONTRACT",
          "Job not found",
          false,
        );
        logRejected("mock.job_not_found", error, { job_id: key.job_id });
        return { error };
      }
      if (job.status === "queued") {
        job.status = "rendering";
        job.progress = 0.1;
      } else if (job.status === "rendering") {
        job.progress = Math.min(
          1,
          Math.round((job.progress + 0.25) * 100) / 100,
        );
        if (job.progress >= 1) {
          job.status = "rendered";
          job.progress = 1;
          job.output_id = `out_${job.job_id}_r${job.revision}`;
        }
      }
      job.updated_at = nowIso();
      writeStore(accountKey, store);
      return clone(publicJob(job));
    },

    async pause(key: DramaJobKey): Promise<DramaResponse<DramaJob>> {
      const store = readStore(accountKey);
      const job = store.jobs[key.job_id];
      if (!job) {
        return makeDramaError("INVALID_CONTRACT", "Job not found", false);
      }
      if (job.status === "paused") return clone(publicJob(job));
      if (job.status !== "queued" && job.status !== "rendering") {
        return makeDramaError(
          "RENDER_FAILED",
          `A ${job.status} job cannot be paused`,
          false,
        );
      }
      job.status = "paused";
      job.updated_at = nowIso();
      writeStore(accountKey, store);
      return clone(publicJob(job));
    },

    async resume(key: DramaJobKey): Promise<DramaResponse<DramaJob>> {
      const store = readStore(accountKey);
      const job = store.jobs[key.job_id];
      if (!job) {
        return makeDramaError("INVALID_CONTRACT", "Job not found", false);
      }
      if (job.status === "rendering") return clone(publicJob(job));
      if (job.status !== "paused") {
        return makeDramaError(
          "RENDER_FAILED",
          `A ${job.status} job cannot be resumed`,
          false,
        );
      }
      job.status = "rendering";
      job.updated_at = nowIso();
      writeStore(accountKey, store);
      return clone(publicJob(job));
    },

    async cancel(key: DramaJobKey): Promise<DramaResponse<DramaJob>> {
      const store = readStore(accountKey);
      const job = store.jobs[key.job_id];
      if (!job) {
        const { error } = makeDramaError(
          "INVALID_CONTRACT",
          "Job not found",
          false,
        );
        logRejected("mock.cancel_not_found", error, { job_id: key.job_id });
        return { error };
      }
      if (job.status === "cancelled") return clone(publicJob(job));
      if (job.status === "rendered") {
        const { error } = makeDramaError(
          "RENDER_FAILED",
          "A rendered job cannot be cancelled",
          false,
        );
        logRejected("mock.cancel_rejected", error, { job_id: key.job_id });
        return { error };
      }
      job.status = "cancelled";
      job.updated_at = nowIso();
      writeStore(accountKey, store);
      logClientEvent({
        scope: "micro-drama",
        step: "mock.job_cancelled",
        data: { job_id: key.job_id },
      });
      return clone(publicJob(job));
    },

    async preview(key: DramaPreviewKey): Promise<DramaResponse<DramaPreview>> {
      const store = readStore(accountKey);
      const job = store.jobs[key.job_id];
      if (!job) {
        return makeDramaError("INVALID_CONTRACT", "Job not found", false);
      }
      if (job.status !== "rendered" || !job.output_id) {
        return makeDramaError(
          "RENDER_FAILED",
          `Job is ${job.status}; preview is not available`,
          false,
        );
      }
      if (job.revision !== key.revision) {
        return makeDramaError(
          "RENDER_FAILED",
          "Preview revision is stale for this output",
          false,
        );
      }
      const saved = store.projects[job.project_key];
      if (saved) {
        if (saved.revision !== key.revision) {
          return makeDramaError(
            "RENDER_FAILED",
            "Preview output is expired for the current project revision",
            false,
          );
        }
        if (
          (job.purpose ?? "sample") === "sample" &&
          saved.sample_version !== undefined &&
          job.sample_version !== saved.sample_version
        ) {
          return makeDramaError(
            "RENDER_FAILED",
            "Preview output is expired for the current sample version",
            false,
          );
        }
      }
      const playbackUrl = await createMockPlaybackUrl(job, saved);
      if (!playbackUrl) {
        return makeDramaError(
          "ADAPTER_UNAVAILABLE",
          "Mock preview renderer is unavailable in this environment",
          true,
        );
      }
      return { playback_url: playbackUrl, output_id: job.output_id };
    },

    async deliver(
      key: DramaDeliverKey,
    ): Promise<DramaResponse<DramaDeliverResult>> {
      const store = readStore(accountKey);
      const job = store.jobs[key.job_id];
      if (!job) {
        return makeDramaError("INVALID_CONTRACT", "Job not found", false);
      }
      if (job.status !== "rendered") {
        return makeDramaError(
          "DELIVERY_FAILED",
          `Job is ${job.status}; nothing to deliver`,
          false,
        );
      }
      if (job.revision !== key.revision) {
        return makeDramaError(
          "DELIVERY_FAILED",
          "Delivery revision is stale for this job",
          false,
        );
      }
      const saved = store.projects[job.project_key];
      if (!saved || saved.revision !== key.revision) {
        return makeDramaError(
          "DELIVERY_FAILED",
          "Saved project revision does not match the delivery request",
          false,
        );
      }
      if (
        saved.render.job_id !== job.job_id ||
        saved.render.output_id !== job.output_id ||
        saved.render.status !== "rendered"
      ) {
        return makeDramaError(
          "DELIVERY_FAILED",
          "Current render does not match the job being delivered",
          false,
        );
      }
      if (
        saved.purpose !== "production" ||
        !hasRenderedSample(saved) ||
        !sampleApproved(saved) ||
        !hasStageApproval(saved, "release")
      ) {
        return makeDramaError(
          "REVIEW_REQUIRED",
          "Release sign-off, active sample sign-off and a production render are required before delivery",
          false,
        );
      }
      return {
        manifest_id: `manifest_${job.job_id}_r${job.revision}`,
        files: ["final.mp4", "cover.jpg", "trailer.mp4", "subtitles.srt"],
      };
    },
  };
}

export interface ResolvedDramaBridge {
  bridge: DramaV1Bridge;
  mode: "desktop" | "mock";
}

export function resolveDramaBridge(
  accountKey: string = ANONYMOUS_ACCOUNT_KEY,
): ResolvedDramaBridge {
  const desktopBridge = getDesktopBridge()?.dramaV1;
  if (desktopBridge) {
    logClientEvent({
      scope: "micro-drama",
      step: "bridge.resolved",
      data: { mode: "desktop" },
    });
    return { bridge: desktopBridge, mode: "desktop" };
  }
  logClientEvent({
    scope: "micro-drama",
    step: "bridge.resolved",
    data: { mode: "mock" },
  });
  return { bridge: createMockDramaBridge(accountKey), mode: "mock" };
}

export { isDramaError };
