import {
  getDesktopBridge,
  isDramaError,
  type DramaJob,
  type DramaJobKey,
  type DramaLoadKey,
  type DramaProject,
  type DramaResponse,
  type DramaV1Bridge,
} from "../../utils/desktopBridge";
import { logClientEvent, logClientError } from "../../utils/clientLog";
import {
  validateContract,
  validatePolicyFacts,
  makeDramaError,
} from "./validation";

const STORE_KEY = "octop.microDrama.bridge.v1";

interface MockStore {
  projects: Record<string, DramaProject>;
  jobs: Record<string, DramaJob & { project_key?: string }>;
}

let memoryStore: MockStore = { projects: {}, jobs: {} };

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

function readStore(): MockStore {
  if (typeof window === "undefined") return memoryStore;
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (!raw) return memoryStore;
    const parsed = JSON.parse(raw) as Partial<MockStore>;
    if (!parsed || typeof parsed !== "object") return memoryStore;
    memoryStore = {
      projects: parsed.projects ?? {},
      jobs: parsed.jobs ?? {},
    };
    return memoryStore;
  } catch (error) {
    logClientError("micro-drama", "mock.store_read_failed", error);
    return memoryStore;
  }
}

function writeStore(store: MockStore): void {
  memoryStore = store;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch (error) {
    // ignore unavailable storage; memoryStore remains authoritative for this tab
    logClientError("micro-drama", "mock.store_write_failed", error);
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Local dev-only mock implementing the frozen dramaV1 bridge contract. */
export function createMockDramaBridge(): DramaV1Bridge {
  return {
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
      const store = readStore();
      store.projects[bridgeKey(project)] = clone(project);
      writeStore(store);
      return clone(project);
    },

    async load(key: DramaLoadKey): Promise<DramaResponse<DramaProject>> {
      const store = readStore();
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

    async submit(project: DramaProject): Promise<DramaResponse<DramaJob>> {
      const store = readStore();
      const id = bridgeKey(project);
      const saved = store.projects[id];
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
      if (project.status !== "approved") {
        const { error } = makeDramaError(
          "REVIEW_REQUIRED",
          "Draft or unapproved project cannot enter the render queue",
          false,
        );
        logRejected("mock.submit_not_approved", error, {
          project_id: project.project_id,
          episode_id: project.episode_id,
          status: project.status,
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
      const factIssue = validatePolicyFacts(project);
      if (factIssue) {
        logRejected("mock.submit_rejected", factIssue, {
          project_id: project.project_id,
          episode_id: project.episode_id,
          revision: project.revision,
        });
        return { error: factIssue };
      }
      const activeJob = Object.values(store.jobs).find(
        (job) => job.status === "queued" || job.status === "rendering",
      );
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
      const duplicate = Object.values(store.jobs).find(
        (job) =>
          job.project_key === id &&
          job.revision === project.revision &&
          job.status === "rendered",
      );
      if (duplicate) {
        const { error } = makeDramaError(
          "DUPLICATE_CHARGE_GUARD",
          "This revision already produced a rendered output",
          false,
        );
        logRejected("mock.submit_duplicate", error, {
          project_id: project.project_id,
          episode_id: project.episode_id,
          revision: project.revision,
        });
        return { error };
      }
      const job: DramaJob & { project_key: string } = {
        job_id: `job_${Date.now().toString(36)}${Math.floor(
          Math.random() * 1296,
        )
          .toString(36)
          .padStart(2, "0")}`,
        status: "queued",
        revision: project.revision,
        progress: 0,
        output_id: null,
        project_key: id,
      };
      store.jobs[job.job_id] = job;
      writeStore(store);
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
      return clone(job);
    },

    async getJob(key: DramaJobKey): Promise<DramaResponse<DramaJob>> {
      const store = readStore();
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
          job.output_id = `out_${job.job_id}`;
        }
      }
      writeStore(store);
      return clone(job);
    },

    async cancel(key: DramaJobKey): Promise<DramaResponse<DramaJob>> {
      const store = readStore();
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
      writeStore(store);
      logClientEvent({
        scope: "micro-drama",
        step: "mock.job_cancelled",
        data: { job_id: key.job_id },
      });
      return clone(job);
    },
  };
}

export interface ResolvedDramaBridge {
  bridge: DramaV1Bridge;
  mode: "desktop" | "mock";
}

export function resolveDramaBridge(): ResolvedDramaBridge {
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
  return { bridge: createMockDramaBridge(), mode: "mock" };
}

export { isDramaError };
