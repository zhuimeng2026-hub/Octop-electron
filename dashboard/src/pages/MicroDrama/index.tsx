import { useCallback, useState } from "react";
import { Alert, Space, Tabs, Tag } from "antd";
import { useTranslation } from "react-i18next";
import PageShell from "../../layouts/PageShell";
import type { DramaProject } from "../../utils/desktopBridge";
import ProjectPanel, { type CreateProjectInput } from "./ProjectPanel";
import { createProjectFromTemplate } from "./fixtures";
import { loadWorkspace, saveWorkspace } from "./workspace";
import type { DramaSeries, DramaSpecTemplate, DramaWorkspace } from "./types";
import { findProject, projectKey } from "./types";

export default function MicroDramaPage() {
  const { t } = useTranslation();
  const [workspace, setWorkspace] = useState<DramaWorkspace>(() =>
    loadWorkspace(),
  );
  const activeProject = findProject(workspace.projects, workspace.activeKey);

  const commit = useCallback((next: DramaWorkspace) => {
    setWorkspace(next);
    saveWorkspace(next);
  }, []);

  const handleSelect = useCallback(
    (key: string) => {
      commit({ ...workspace, activeKey: key });
    },
    [commit, workspace],
  );

  const handleSaveTemplate = useCallback(
    (template: DramaSpecTemplate) => {
      commit({ ...workspace, template });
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
          project_id: `prj_standalone_${String(standaloneCount + 1).padStart(3, "0")}`,
          episode_id: "ep_001",
        });
      }
      commit({
        ...workspace,
        template: input.template,
        projects: [...workspace.projects, project],
        activeKey: projectKey(project),
      });
    },
    [commit, workspace],
  );

  return (
    <PageShell
      title={t("microDrama.title")}
      subtitle={t("microDrama.subtitle")}
      actions={<Tag color="orange">{t("microDrama.mockModeTag")}</Tag>}
    >
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        <Alert type="warning" showIcon message={t("microDrama.mockModeHint")} />
        <Tabs
          defaultActiveKey="project"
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
          ]}
        />
        {activeProject ? (
          <Tag color="blue">
            {activeProject.title} · {t(`microDrama.status.${activeProject.status}`)}
          </Tag>
        ) : null}
      </Space>
    </PageShell>
  );
}
