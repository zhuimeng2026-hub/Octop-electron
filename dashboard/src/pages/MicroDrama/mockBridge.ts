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
  } catch {
    return memoryStore;
  }
}

function writeStore(store: MockStore): void {
  memoryStore = store;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    // ignore unavailable storage; memoryStore remains authoritative for this tab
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
      if (contractIssue) return { error: contractIssue };
      const store = readStore();
      store.projects[bridgeKey(project)] = clone(project);
      writeStore(store);
      return clone(project);
    },

    async load(key: DramaLoadKey): Promise<DramaResponse<DramaProject>> {
      const store = readStore();
      const found = store.projects[`${key.project_id}::${key.episode_id}`];
      if (!found) {
        return makeDramaError("INVALID_CONTRACT", "Project not found", false);
      }
      return clone(found);
    },

    async submit(project: DramaProject): Promise<DramaResponse<DramaJob>> {
      const store = readStore();
      const saved = store.projects[bridgeKey(project)];
      if (!saved || saved.revision !== project.revision) {
        return makeDramaError(
          "REVIEW_REQUIRED",
          "Submit must match the saved approved revision",
          false,
        );
      }
      if (project.status !== "approved") {
        return makeDramaError(
          "REVIEW_REQUIRED",
          "Draft or unapproved project cannot enter the render queue",
          false,
        );
      }
      const contractIssue = validateContract(project);
      if (contractIssue) return { error: contractIssue };
      const factIssue = validatePolicyFacts(project);
      if (factIssue) return { error: factIssue };
      const activeJob = Object.values(store.jobs).find(
        (job) => job.status === "queued" || job.status === "rendering",
      );
      if (activeJob) {
        return makeDramaError(
          "QUEUE_BUSY",
          "The single render slot is busy",
          true,
        );
      }
      const duplicate = Object.values(store.jobs).find(
        (job) =>
          job.project_key === bridgeKey(project) &&
          job.revision === project.revision &&
          job.status === "rendered",
      );
      if (duplicate) {
        return makeDramaError(
          "DUPLICATE_CHARGE_GUARD",
          "This revision already produced a rendered output",
          false,
        );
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
        project_key: bridgeKey(project),
      };
      store.jobs[job.job_id] = job;
      writeStore(store);
      return clone(job);
    },

    async getJob(key: DramaJobKey): Promise<DramaResponse<DramaJob>> {
      const store = readStore();
      const job = store.jobs[key.job_id];
      if (!job) {
        return makeDramaError("INVALID_CONTRACT", "Job not found", false);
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
        return makeDramaError("INVALID_CONTRACT", "Job not found", false);
      }
      if (job.status === "rendered") {
        return makeDramaError(
          "RENDER_FAILED",
          "A rendered job cannot be cancelled",
          false,
        );
      }
      job.status = "cancelled";
      writeStore(store);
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
    return { bridge: desktopBridge, mode: "desktop" };
  }
  return { bridge: createMockDramaBridge(), mode: "mock" };
}

export { isDramaError };
