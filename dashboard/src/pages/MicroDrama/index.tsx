import { useCallback, useMemo, useState } from "react";
import { Alert, Space, Tabs, Tag, message } from "antd";
import { useTranslation } from "react-i18next";
import PageShell from "../../layouts/PageShell";
import { isDramaError, type DramaProject } from "../../utils/desktopBridge";
import EditorPanel from "./EditorPanel";
import ProjectPanel, { type CreateProjectInput } from "./ProjectPanel";
import ReviewPanel from "./ReviewPanel";
import { resolveDramaBridge } from "./mockBridge";
import { createProjectFromTemplate } from "./fixtures";
import { loadWorkspace, saveWorkspace } from "./workspace";
import { logClientError, logClientEvent } from "../../utils/clientLog";
import type { DramaSeries, DramaSpecTemplate, DramaWorkspace } from "./types";
import { findProject, projectKey } from "./types";

export default function MicroDramaPage({
  initialTab = "project",
}: {
  initialTab?: string;
}) {
  const { t } = useTranslation();
  const [workspace, setWorkspace] = useState<DramaWorkspace>(() =>
    loadWorkspace(),
  );
  const { bridge, mode } = useMemo(() => resolveDramaBridge(), []);
  const activeProject = findProject(workspace.projects, workspace.activeKey);

  const commit = useCallback((next: DramaWorkspace) => {
    setWorkspace(next);
    saveWorkspace(next);
  }, []);

  const reportBridgeError = useCallback(
    (step: string, result: { error: { code: string; message: string } }) => {
      logClientEvent({
        scope: "micro-drama",
        step,
        level: "error",
        detail: `${result.error.code}: ${result.error.message}`,
      });
      message.error(`${result.error.code}: ${result.error.message}`);
    },
    [],
  );

  const saveProjectToBridge = useCallback(
    (project: DramaProject) => {
      void bridge
        .save(project)
        .then((result) => {
          if (isDramaError(result))
            reportBridgeError("bridge.save_failed", result);
        })
        .catch((error) => {
          logClientError("micro-drama", "bridge.save_threw", error, {
            project_id: project.project_id,
            episode_id: project.episode_id,
          });
        });
    },
    [bridge, reportBridgeError],
  );

  const handleSelect = useCallback(
    (key: string) => {
      const target = workspace.projects.find(
        (item) => projectKey(item) === key,
      );
      commit({ ...workspace, activeKey: key });
      if (!target) {
        logClientEvent({
          scope: "micro-drama",
          step: "project.select_missing",
          level: "error",
          data: { key },
        });
        return;
      }
      void bridge
        .load({
          project_id: target.project_id,
          episode_id: target.episode_id,
        })
        .then((result) => {
          if (isDramaError(result)) {
            logClientEvent({
              scope: "micro-drama",
              step: "bridge.load_failed",
              level: "error",
              detail: `${result.error.code}: ${result.error.message}`,
              data: {
                project_id: target.project_id,
                episode_id: target.episode_id,
              },
            });
            return;
          }
          setWorkspace((prev) => {
            const projects = prev.projects.map((item) =>
              projectKey(item) === key ? result : item,
            );
            const next = { ...prev, projects, activeKey: key };
            saveWorkspace(next);
            return next;
          });
        })
        .catch((error) => {
          logClientError("micro-drama", "bridge.load_threw", error, {
            project_id: target.project_id,
            episode_id: target.episode_id,
          });
        });
    },
    [bridge, commit, workspace],
  );

  const handleSaveTemplate = useCallback(
    (template: DramaSpecTemplate) => {
      commit({ ...workspace, template });
      logClientEvent({
        scope: "micro-drama",
        step: "template.saved",
        data: {
          duration_sec: template.duration_sec,
          shot_count: template.shot_count,
        },
      });
    },
    [commit, workspace],
  );

  const handleSaveSeries = useCallback(
    (nextSeries: DramaSeries) => {
      const exists = workspace.series.some(
        (item) => item.series_id === nextSeries.series_id,
      );
      const series = exists
        ? workspace.series.map((item) =>
            item.series_id === nextSeries.series_id ? nextSeries : item,
          )
        : [...workspace.series, nextSeries];
      commit({ ...workspace, series });
      logClientEvent({
        scope: "micro-drama",
        step: "series.saved",
        data: { series_id: nextSeries.series_id },
      });
    },
    [commit, workspace],
  );

  const handleCreateProject = useCallback(
    (input: CreateProjectInput) => {
      let project: DramaProject;
      if (input.kind === "episode" && input.series) {
        const episodes = workspace.projects.filter(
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
        const standaloneCount = workspace.projects.filter(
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
        ...workspace,
        template: input.template,
        projects: [...workspace.projects, project],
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
      saveProjectToBridge(project);
    },
    [commit, saveProjectToBridge, workspace],
  );

  const handleProjectChange = useCallback(
    (next: DramaProject) => {
      const key = projectKey(next);
      const projects = workspace.projects.map((item) =>
        projectKey(item) === key ? next : item,
      );
      const series =
        next.kind === "episode" && next.series_id
          ? workspace.series.map((item) =>
              item.series_id === next.series_id
                ? {
                    ...item,
                    characters: next.characters,
                    packaging: next.packaging ?? item.packaging,
                  }
                : item,
            )
          : workspace.series;
      commit({ ...workspace, projects, series });
      saveProjectToBridge(next);
    },
    [commit, saveProjectToBridge, workspace],
  );

  return (
    <PageShell
      title={t("microDrama.title")}
      subtitle={t("microDrama.subtitle")}
      actions={
        <Tag color={mode === "mock" ? "orange" : "green"}>
          {mode === "mock"
            ? t("microDrama.mockModeTag")
            : t("microDrama.desktopModeTag")}
        </Tag>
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
          ]}
        />
      </Space>
    </PageShell>
  );
}
