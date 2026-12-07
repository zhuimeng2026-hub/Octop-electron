import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Space, Spin, Table, Tag, Typography } from "antd";
import { useTranslation } from "react-i18next";

import { getDesktopBridge } from "../utils/desktopBridge";
import type {
  CapsuleSceneInfo,
  CapsuleStoryboardInfo,
} from "../utils/desktopBridge";

/**
 * The shot list of a Capsule Cinema workspace, as a reviewable table.
 *
 * A handoff produces a storyboard and nothing else: the studio writes the
 * plan but generates no media, so the run cost nothing. This panel is what
 * turns that invisible plan into something the user can read — the point
 * where "review the storyboard" stops being a phrase in a console log and
 * becomes a screen the user actually looks at.
 *
 * The scene ids come from the shell and are the ids the studio's
 * `repair_scene` accepts, so a shot picked here can be regenerated without
 * the user learning a second numbering scheme.
 */
export default function CapsuleStoryboardPanel({
  appId,
  workspaceDir,
  /** Called when the user asks for one scene to be regenerated. */
  onTryScene,
  /** The scene currently being regenerated, if any. */
  tryingSceneId,
  disabled,
}: {
  appId: string;
  workspaceDir: string;
  onTryScene?: (scene: CapsuleSceneInfo) => void;
  tryingSceneId?: number | null;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [storyboard, setStoryboard] = useState<CapsuleStoryboardInfo | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const bridge = getDesktopBridge()?.capsuleWorkspaces;
    // An older shell has no such channel; the panel then stays out of the
    // way instead of showing an empty table.
    if (!bridge?.readStoryboard) return;
    setLoading(true);
    setError("");
    try {
      const result = await bridge.readStoryboard(appId, workspaceDir);
      setStoryboard(result);
    } catch (err) {
      setStoryboard(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [appId, workspaceDir]);

  useEffect(() => {
    if (!appId || !workspaceDir) return;
    void load();
  }, [appId, workspaceDir, load]);

  if (!appId || !workspaceDir) return null;

  return (
    <section aria-label={t("videoStoryboard.title", "分镜脚本")}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          marginBottom: 6,
        }}
      >
        <Typography.Text strong>
          {t("videoStoryboard.title", "分镜脚本（{{count}} 个镜头）", {
            count: storyboard?.total ?? 0,
          })}
        </Typography.Text>
        <Button
          size="small"
          type="link"
          onClick={() => void load()}
          disabled={loading || disabled}
          style={{ padding: 0 }}
        >
          {t("videoStoryboard.refresh", "重新读取")}
        </Button>
      </div>
      {loading && !storyboard && (
        <Spin tip={t("videoStoryboard.loading", "正在读取分镜…")}>
          <div style={{ height: 48 }} />
        </Spin>
      )}
      {error && (
        <Alert
          type="warning"
          showIcon
          message={t("videoStoryboard.readFailed", "读取分镜失败。")}
          description={error}
        />
      )}
      {!loading && !error && storyboard && storyboard.scenes.length === 0 && (
        <Alert
          type="info"
          showIcon
          message={t("videoStoryboard.empty", "这个工作区的分镜表是空的。")}
        />
      )}
      {storyboard && storyboard.scenes.length > 0 && (
        <>
          <Typography.Paragraph
            type="secondary"
            style={{ fontSize: 12, marginBottom: 8 }}
          >
            {t(
              "videoStoryboard.hint",
              "这是胶囊影棚生成画面前的完整计划。确认无误后再渲染，可以避免为不满意的方向付费。",
            )}
          </Typography.Paragraph>
          <Table
            size="small"
            rowKey="sceneId"
            pagination={false}
            scroll={{ y: 260 }}
            dataSource={storyboard.scenes}
            columns={[
              {
                title: t("videoStoryboard.column.index", "镜头"),
                dataIndex: "sceneId",
                width: 64,
                render: (value: number) => (
                  <Typography.Text strong>#{value}</Typography.Text>
                ),
              },
              {
                title: t("videoStoryboard.column.duration", "时长"),
                dataIndex: "duration",
                width: 76,
                render: (value: number) => (value > 0 ? `${value}s` : "—"),
              },
              {
                title: t("videoStoryboard.column.description", "内容与提示词"),
                dataIndex: "description",
                render: (value: string, scene: CapsuleSceneInfo) => (
                  <Space
                    direction="vertical"
                    size={2}
                    style={{ width: "100%" }}
                  >
                    <Typography.Text style={{ whiteSpace: "normal" }}>
                      {value || "—"}
                    </Typography.Text>
                    {scene.imagePrompt && (
                      <Typography.Text
                        type="secondary"
                        style={{ fontSize: 12, whiteSpace: "normal" }}
                      >
                        {scene.imagePrompt}
                      </Typography.Text>
                    )}
                  </Space>
                ),
              },
              {
                title: t("videoStoryboard.column.media", "素材"),
                dataIndex: "hasVideo",
                width: 96,
                render: (_value: unknown, scene: CapsuleSceneInfo) => (
                  <Space size={4} wrap>
                    {scene.hasImage && (
                      <Tag color="blue">
                        {t("videoStoryboard.hasImage", "已有画面")}
                      </Tag>
                    )}
                    {scene.hasVideo && (
                      <Tag color="green">
                        {t("videoStoryboard.hasVideo", "已有视频")}
                      </Tag>
                    )}
                    {!scene.hasImage && !scene.hasVideo && (
                      <Tag>{t("videoStoryboard.planned", "仅分镜")}</Tag>
                    )}
                  </Space>
                ),
              },
              ...(onTryScene
                ? [
                    {
                      title: t("videoStoryboard.column.try", "操作"),
                      key: "try",
                      width: 108,
                      render: (_value: unknown, scene: CapsuleSceneInfo) => (
                        <Button
                          size="small"
                          loading={tryingSceneId === scene.sceneId}
                          disabled={
                            disabled ||
                            (tryingSceneId !== null &&
                              tryingSceneId !== undefined)
                          }
                          onClick={() => onTryScene(scene)}
                        >
                          {t("videoStoryboard.tryScene", "试做此镜")}
                        </Button>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </>
      )}
    </section>
  );
}
