import {
  dramaStorageKey,
  DRAMA_WORKSPACE_STORAGE_BASE,
  ANONYMOUS_ACCOUNT_KEY,
} from "./account";
import {
  createProjectFromTemplate,
  defaultSeries,
  defaultTemplate,
  sampleCharacters,
} from "./fixtures";
import { logClientError } from "../../utils/clientLog";
import type { DramaWorkspace } from "./types";
import { projectKey } from "./types";

export function workspaceStorageKey(accountKey: string): string {
  return dramaStorageKey(DRAMA_WORKSPACE_STORAGE_BASE, accountKey);
}

export function defaultWorkspace(): DramaWorkspace {
  const template = defaultTemplate();
  const project = createProjectFromTemplate({
    template,
    kind: "standalone",
    title: "政策服务一分钟",
    project_id: "prj_demo_001",
    episode_id: "ep_001",
  });
  return {
    projects: [project],
    activeKey: projectKey(project),
    template,
    series: [defaultSeries()],
  };
}

export function loadWorkspace(
  accountKey: string = ANONYMOUS_ACCOUNT_KEY,
): DramaWorkspace {
  if (typeof window === "undefined") return defaultWorkspace();
  try {
    const raw = window.localStorage.getItem(workspaceStorageKey(accountKey));
    if (!raw) return defaultWorkspace();
    const parsed = JSON.parse(raw) as Partial<DramaWorkspace>;
    if (!parsed || !Array.isArray(parsed.projects)) {
      logClientError(
        "micro-drama",
        "workspace.invalid_snapshot",
        "stored workspace has no projects array",
      );
      return defaultWorkspace();
    }
    const fallback = defaultWorkspace();
    const template = { ...defaultTemplate(), ...(parsed.template ?? {}) };
    if (!template.signers) template.signers = defaultTemplate().signers;
    const projects = parsed.projects.filter(
      (item) => item && item.project_id && item.episode_id,
    );
    const activeKey =
      parsed.activeKey &&
      projects.some((item) => projectKey(item) === parsed.activeKey)
        ? parsed.activeKey
        : projects.length > 0
        ? projectKey(projects[0])
        : null;
    return {
      projects,
      activeKey,
      template,
      series:
        Array.isArray(parsed.series) && parsed.series.length > 0
          ? parsed.series
          : fallback.series,
    };
  } catch (error) {
    logClientError("micro-drama", "workspace.load_failed", error);
    return defaultWorkspace();
  }
}

export function saveWorkspace(
  workspace: DramaWorkspace,
  accountKey: string = ANONYMOUS_ACCOUNT_KEY,
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      workspaceStorageKey(accountKey),
      JSON.stringify(workspace),
    );
  } catch (error) {
    // Storage can be unavailable (private mode); the page still works in memory.
    logClientError("micro-drama", "workspace.save_failed", error);
  }
}

export { sampleCharacters };
