import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Space, Tabs, Tag, Typography, message } from "antd";
import { useTranslation } from "react-i18next";
import PageShell from "../../layouts/PageShell";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import {
  isDramaError,
  type DramaCapabilities,
  type DramaProject,
} from "../../utils/desktopBridge";
import EditorPanel from "./EditorPanel";
import ProjectPanel, { type CreateProjectInput } from "./ProjectPanel";
import ReviewPanel from "./ReviewPanel";
import BatchPanel from "./BatchPanel";
import { resolveDramaBridge } from "./mockBridge";
import { createProjectFromTemplate } from "./fixtures";
import { loadWorkspace, saveWorkspace } from "./workspace";
import {
  ANONYMOUS_ACCOUNT_KEY,
  cleanupLegacyDramaStorage,
  dramaAccountKey,
  isStaleDramaResponse,
} from "./account";
import { logClientError, logClientEvent } from "../../utils/clientLog";
import type { DramaSeries, DramaSpecTemplate, DramaWorkspace } from "./types";
import { findProject, projectKey } from "./types";

const { Text } = Typography;

function fallbackCapabilities(
  mode: "desktop" | "mock",
  accountKey: string,
): DramaCapabilities {
  const mock = mode === "mock";
  return {
    mode: mock ? "mock" : "unavailable",
    account_scope:
      mock && accountKey !== ANONYMOUS_ACCOUNT_KEY ? accountKey : "",
    story: mock,
    video: mock,
    tts: mock,
    compose: mock,
    probe: mock,
  };
}

function MicroDramaWorkspaceView({
  accountKey,
  initialTab,
}: {
  accountKey: string;
  initialTab: string;
}) {
  const { t } = useTranslation();
  const [workspace, setWorkspace] = useState<DramaWorkspace>(() =>
    loadWorkspace(accountKey),
  );
  const workspaceRef = useRef(workspace);
  const loadSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const { bridge, mode } = useMemo(
    () => resolveDramaBridge(accountKey),
    [accountKey],
  );
  const [capabilities, setCapabilities] = useState<DramaCapabilities>(() =>
    fallbackCapabilities(mode, accountKey),
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    workspaceRef.current = workspace;
    saveWorkspace(workspace, accountKey);
  }, [workspace, accountKey]);

  useEffect(() => {
    let disposed = false;
    if (!bridge.capabilities) {
      setCapabilities(fallbackCapabilities(mode, accountKey));
      return;
    }
    void bridge.capabilities().then((result) => {
      if (disposed) return;
      if (isDramaError(result)) {
        setCapabilities({
          mode: "unavailable",
          account_scope: "",
          story: false,
          video: false,
          tts: false,
          compose: false,
          probe: false,
        });
        return;
      }
      setCapabilities(result);
    });
    return () => {
      disposed = true;
    };
  }, [accountKey, bridge, mode]);

  const activeProject = findProject(workspace.projects, workspace.activeKey);

  const commit = useCallback((next: DramaWorkspace) => {
    workspaceRef.current = next;
    setWorkspace(next);
  }, []);

  const persistProject = useCallback(
    (project: DramaProject) => {
      const key = projectKey(project);
      const expected = {
        accountKey,
        projectKey: key,
        revision: project.revision,
      };
      void bridge
        .save(project)
        .then((result) => {
          if (!mountedRef.current) return;
          const current = findProject(workspaceRef.current.projects, key);
          if (!current) return;
          if (
            isStaleDramaResponse(expected, {
              accountKey,
              projectKey: key,
              revision: current.revision,
            })
          ) {
            return;
          }
          if (isDramaError(result)) {
            logClientEvent({
              scope: "micro-drama",
              step: "bridge.save_failed",
              level: "error",
              detail: `${result.error.code}: ${result.error.message}`,
            });
            message.error(`${result.error.code}: ${result.error.message}`);
          }
        })
        .catch((error) => {
          logClientError("micro-drama", "bridge.save_threw", error, {
            project_id: project.project_id,
            episode_id: project.episode_id,
          });
        });
    },
    [accountKey, bridge],
  );

  const updateProjectGuarded = useCallback(
    (
      next: DramaProject,
      baseRevision: number,
    ): { ok: boolean; reason?: string } => {
      if (!mountedRef.current) {
        return { ok: false, reason: "Account changed before write" };
      }
      const currentWorkspace = workspaceRef.current;
      const key = projectKey(next);
      const current = findProject(currentWorkspace.projects, key);
      if (!current) {
        return { ok: false, reason: "Project not found" };
      }
      if (
        next.project_id !== current.project_id ||
        next.episode_id !== current.episode_id
      ) {
        return { ok: false, reason: "Project key mismatch" };
      }
      if (current.revision !== baseRevision) {
        return {
          ok: false,
          reason: `Project revision changed from r${baseRevision} to r${current.revision}`,
        };
      }
      const projects = currentWorkspace.projects.map((item) =>
        projectKey(item) === key ? next : item,
      );
      const series =
        next.kind === "episode" && next.series_id
          ? currentWorkspace.series.map((item) =>
              item.series_id === next.series_id
                ? {
                    ...item,
                    characters: next.characters,
                    packaging: next.packaging ?? item.packaging,
                  }
                : item,
            )
          : currentWorkspace.series;
      const updatedWorkspace = { ...currentWorkspace, projects, series };
      workspaceRef.current = updatedWorkspace;
      setWorkspace(updatedWorkspace);
      persistProject(next);
      return { ok: true };
    },
    [persistProject],
  );

  const reportBridgeError = useCallback(
    (
      step: string,
      result: { error: { code: string; message: string } },
      data?: Record<string, string | number | boolean | null | undefined>,
    ) => {
      logClientEvent({
        scope: "micro-drama",
        step,
        level: "error",
        detail: `${result.error.code}: ${result.error.message}`,
        data,
      });
      message.error(`${result.error.code}: ${result.error.message}`);
    },
    [],
  );

  const handleSelect = useCallback(
    (key: string) => {
      const currentWorkspace = workspaceRef.current;
      const target = findProject(currentWorkspace.projects, key);
      if (!target) {
        logClientEvent({
          scope: "micro-drama",
          step: "project.select_missing",
          level: "error",
          data: { key },
        });
        return;
      }
      const nextWorkspace = { ...currentWorkspace, activeKey: key };
      workspaceRef.current = nextWorkspace;
      setWorkspace(nextWorkspace);
      const requestId = ++loadSeqRef.current;
      const expected = {
        accountKey,
        projectKey: key,
        revision: target.revision,
      };
      void bridge
        .load({
          project_id: target.project_id,
          episode_id: target.episode_id,
        })
        .then((result) => {
          if (!mountedRef.current) return;
          if (requestId !== loadSeqRef.current) return;
          const latest = workspaceRef.current;
          const current = findProject(latest.projects, key);
          if (!current || latest.activeKey !== key) return;
          if (
            isStaleDramaResponse(expected, {
              accountKey,
              projectKey: key,
              revision: current.revision,
            })
          ) {
            return;
          }
          if (isDramaError(result)) {
            if (current.revision === target.revision) {
              reportBridgeError("bridge.load_failed", result, {
                project_id: target.project_id,
                episode_id: target.episode_id,
              });
            }
            return;
          }
          if (
            result.project_id !== target.project_id ||
            result.episode_id !== target.episode_id ||
            result.revision !== target.revision ||
            current.revision !== target.revision
          ) {
            return;
          }
          const projects = latest.projects.map((item) =>
            projectKey(item) === key ? result : item,
          );
          const updated = { ...latest, projects };
          workspaceRef.current = updated;
          setWorkspace(updated);
        })
        .catch((error) => {
          logClientError("micro-drama", "bridge.load_threw", error, {
            project_id: target.project_id,
            episode_id: target.episode_id,
          });
        });
    },
    [accountKey, bridge, reportBridgeError],
  );

  const handleSaveTemplate = useCallback(
    (template: DramaSpecTemplate) => {
      commit({ ...workspaceRef.current, template });
      logClientEvent({
        scope: "micro-drama",
        step: "template.saved",
        data: {
          duration_sec: template.duration_sec,
          shot_count: template.shot_count,
        },
      });
    },
    [commit],
  );

  const handleSaveSeries = useCallback(
    (nextSeries: DramaSeries) => {
      const current = workspaceRef.current;
      const exists = current.series.some(
        (item) => item.series_id === nextSeries.series_id,
      );
      const series = exists
        ? current.series.map((item) =>
            item.series_id === nextSeries.series_id ? nextSeries : item,
          )
        : [...current.series, nextSeries];
      commit({ ...current, series });
      logClientEvent({
        scope: "micro-drama",
        step: "series.saved",
        data: { series_id: nextSeries.series_id },
      });
    },
    [commit],
  );

  const handleCreateProject = useCallback(
    (input: CreateProjectInput) => {
      const current = workspaceRef.current;
      let project: DramaProject;
      if (input.kind === "episode" && input.series) {
        const episodes = current.projects.filter(
          (item) => item.series_id === input.series?.series_id,
        );
        const episodeId = `ep_${String(episodes.length + 1).padStart(3, "0")}`;
        project = createProjectFromTemplate({
          template: input.template,
          kind: "episode",
          title: input.title,
          project_id: input.series.project_id,
          episode_id: episodeId,
          series: input.series,
        });
      } else {
        const standaloneCount = current.projects.filter(
          (item) => item.kind === "standalone",
        ).length;
        project = createProjectFromTemplate({
          template: input.template,
          kind: "standalone",
          title: input.title,
          project_id: `prj_standalone_${String(standaloneCount + 1).padStart(
            3,
            "0",
          )}`,
          episode_id: "ep_001",
        });
      }
      commit({
        ...current,
        template: input.template,
        projects: [...current.projects, project],
        activeKey: projectKey(project),
      });
      logClientEvent({
        scope: "micro-drama",
        step: "project.created",
        data: {
          kind: project.kind,
          project_id: project.project_id,
          episode_id: project.episode_id,
        },
      });
      persistProject(project);
    },
    [commit, persistProject],
  );

  const handleProjectChange = useCallback(
    (next: DramaProject, baseRevision?: number) => {
      const current = findProject(
        workspaceRef.current.projects,
        projectKey(next),
      );
      if (!current) return;
      const applied = updateProjectGuarded(
        next,
        baseRevision ?? current.revision,
      );
      if (!applied.ok) {
        message.warning(applied.reason ?? "");
      }
    },
    [updateProjectGuarded],
  );

  const capabilityValues = [
    capabilities.story,
    capabilities.video,
    capabilities.tts,
    capabilities.compose,
    capabilities.probe,
  ]
    .map((value) => (value ? "✓" : "✗"))
    .join(" / ");

  return (
    <PageShell
      title={t("microDrama.title")}
      subtitle={t("microDrama.subtitle")}
      actions={
        <Space wrap>
          <Tag color="blue">
            {t("microDrama.accountTag", { account: accountKey })}
          </Tag>
          <Tag color={mode === "mock" ? "orange" : "green"}>
            {mode === "mock"
              ? t("microDrama.mockModeTag")
              : t("microDrama.desktopModeTag")}
          </Tag>
          <Tag color={capabilities.mode === "live" ? "green" : "gold"}>
            {t("microDrama.capabilityModeTag", {
              mode: capabilities.mode,
            })}
          </Tag>
        </Space>
      }
    >
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        <Alert
          type={mode === "mock" ? "warning" : "info"}
          showIcon
          message={
            mode === "mock"
              ? t("microDrama.mockModeHint")
              : t("microDrama.desktopModeHint")
          }
          description={
            <Text type="secondary">
              {t("microDrama.capabilitiesLine", {
                scope: capabilities.account_scope || "-",
                story: capabilityValues.split(" / ")[0],
                video: capabilityValues.split(" / ")[1],
                tts: capabilityValues.split(" / ")[2],
                compose: capabilityValues.split(" / ")[3],
                probe: capabilityValues.split(" / ")[4],
              })}
            </Text>
          }
        />
        <Tabs
          defaultActiveKey={initialTab}
          items={[
            {
              key: "project",
              label: t("microDrama.tabs.project"),
              children: (
                <ProjectPanel
                  projects={workspace.projects}
                  activeKey={workspace.activeKey}
                  template={workspace.template}
                  series={workspace.series}
                  onSelect={handleSelect}
                  onSaveTemplate={handleSaveTemplate}
                  onSaveSeries={handleSaveSeries}
                  onCreateProject={handleCreateProject}
                />
              ),
            },
            {
              key: "editor",
              label: t("microDrama.tabs.editor"),
              children: activeProject ? (
                <EditorPanel
                  project={activeProject}
                  template={workspace.template}
                  bridge={bridge}
                  mode={mode}
                  capabilityMode={capabilities.mode}
                  accountKey={accountKey}
                  onChange={handleProjectChange}
                />
              ) : (
                <Alert
                  type="info"
                  showIcon
                  message={t("microDrama.noProject")}
                />
              ),
            },
            {
              key: "review",
              label: t("microDrama.tabs.review"),
              children: activeProject ? (
                <ReviewPanel
                  project={activeProject}
                  template={workspace.template}
                  bridge={bridge}
                  mode={mode}
                  capabilities={capabilities}
                  accountKey={accountKey}
                  onChange={handleProjectChange}
                />
              ) : (
                <Alert
                  type="info"
                  showIcon
                  message={t("microDrama.noProject")}
                />
              ),
            },
            {
              key: "batch",
              label: t("microDrama.tabs.batch"),
              children: (
                <BatchPanel
                  accountKey={accountKey}
                  projects={workspace.projects}
                  template={workspace.template}
                  bridge={bridge}
                  mode={mode}
                  capabilities={capabilities}
                  getCurrentAccountKey={() =>
                    mountedRef.current ? accountKey : "__account_changed__"
                  }
                  getCurrentProject={(key) =>
                    findProject(workspaceRef.current.projects, key)
                  }
                  updateProject={updateProjectGuarded}
                />
              ),
            },
          ]}
        />
      </Space>
    </PageShell>
  );
}

export default function MicroDramaPage({
  initialTab = "project",
}: {
  initialTab?: string;
}) {
  const currentUser = useCurrentUser();
  const accountKey = useMemo(() => dramaAccountKey(currentUser), [currentUser]);
  useEffect(() => {
    cleanupLegacyDramaStorage();
  }, [accountKey]);
  return (
    <MicroDramaWorkspaceView
      key={accountKey}
      accountKey={accountKey}
      initialTab={initialTab}
    />
  );
}
