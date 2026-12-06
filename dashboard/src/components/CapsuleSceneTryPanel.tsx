import { useCallback, useState } from "react";
import { Alert, Button, Input, Modal, Space, Spin, Typography } from "antd";
import { useTranslation } from "react-i18next";

import {
  loadCapsuleCinemaEntry,
  readSceneMediaPaths,
  repairScene,
  unwrapCapsuleCinemaResult,
  type CapsuleCinemaEntry,
} from "../api/capsuleCinema";
import { getDesktopBridge } from "../utils/desktopBridge";
import type { CapsuleSceneInfo } from "../utils/desktopBridge";

/**
 * Try one shot on its own, before the whole video is rendered.
 *
 * Regenerating a single scene costs one image and one clip — a fraction of
 * a full render. It is the cheapest way to find out whether the studio's
 * style works for the plan, and the way to change one bad shot without
 * paying for the other nine.
 *
 * The studio writes the result into the workspace and updates the
 * storyboard, so a shot that was tried here is picked up by the next
 * assembly without any further step.
 */
export default function CapsuleSceneTryPanel({
  appId,
  workspaceDir,
  scene,
  onClose,
}: {
  appId: string;
  workspaceDir: string;
  scene: CapsuleSceneInfo;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [entry, setEntry] = useState<CapsuleCinemaEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [imagePrompt, setImagePrompt] = useState(scene.imagePrompt);
  const [videoPrompt, setVideoPrompt] = useState(scene.videoPrompt);
  const [imageUrl, setImageUrl] = useState("");
  const [videoUrl, setVideoUrl] = useState("");
  const [produced, setProduced] = useState("");

  /**
   * Show the media the studio just wrote.
   *
   * The page cannot read the studio's files, so the shell resolves each
   * path inside the studio's output tree and hands over a URL. A path the
   * shell refuses is skipped rather than shown as a broken player.
   */
  const showMedia = useCallback(
    async (paths: { imagePath?: string; videoPath?: string }) => {
      const bridge = getDesktopBridge()?.capsuleWorkspaces;
      if (!bridge?.readSceneMedia) return;
      if (paths.imagePath) {
        const image = await bridge
          .readSceneMedia(appId, workspaceDir, paths.imagePath)
          .catch(() => null);
        if (image?.kind === "image") setImageUrl(image.playbackUrl);
      }
      if (paths.videoPath) {
        const video = await bridge
          .readSceneMedia(appId, workspaceDir, paths.videoPath)
          .catch(() => null);
        if (video?.kind === "video") setVideoUrl(video.playbackUrl);
      }
    },
    [appId, workspaceDir],
  );

  const run = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    setProduced("");
    try {
      const studio = entry ?? (await loadCapsuleCinemaEntry());
      if (!studio) {
        setError(
          t(
            "videoStoryboard.try.studioMissing",
            "未找到胶囊影棚外部应用，请先在「外部应用」中配置。",
          ),
        );
        return;
      }
      setEntry(studio);
      const result = await repairScene(studio, {
        workspaceDir,
        sceneId: scene.sceneId,
        imagePrompt: imagePrompt.trim() || undefined,
        videoPrompt: videoPrompt.trim() || undefined,
      });
      const outcome = unwrapCapsuleCinemaResult(result);
      if (!outcome?.ok) {
        setError(
          outcome?.error ||
            t("videoStoryboard.try.failed", "生成这个镜头失败。"),
        );
        return;
      }
      const paths = readSceneMediaPaths(result);
      await showMedia(paths);
      // The modal stays open and shows the result in place, so no toast is
      // raised here — two messages for one action read as two events.
      setProduced(
        t("videoStoryboard.try.done", "镜头 #{{id}} 已生成，结果如下。", {
          id: scene.sceneId,
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    entry,
    imagePrompt,
    scene.sceneId,
    showMedia,
    t,
    videoPrompt,
    workspaceDir,
  ]);

  return (
    <Modal
      open
      onCancel={busy ? undefined : onClose}
      maskClosable={!busy}
      title={t("videoStoryboard.try.title", "试做镜头 #{{id}}", {
        id: scene.sceneId,
      })}
      width={640}
      footer={
        <Space>
          <Button onClick={onClose} disabled={busy}>
            {t("common.close", "关闭")}
          </Button>
          <Button type="primary" loading={busy} onClick={() => void run()}>
            {t("videoStoryboard.try.run", "生成这一个镜头")}
          </Button>
        </Space>
      }
    >
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <Alert
          type="info"
          showIcon
          message={t(
            "videoStoryboard.try.costHint",
            "这里只生成这一个镜头，费用远低于整片渲染。生成满意后再整片出片；不满意就改提示词重来。",
          )}
        />
        <div>
          <Typography.Text strong>
            {t("videoStoryboard.try.imagePrompt", "画面提示词")}
          </Typography.Text>
          <Input.TextArea
            value={imagePrompt}
            onChange={(e) => setImagePrompt(e.target.value)}
            rows={3}
            disabled={busy}
            style={{ marginTop: 4 }}
          />
        </div>
        <div>
          <Typography.Text strong>
            {t("videoStoryboard.try.videoPrompt", "视频提示词")}
          </Typography.Text>
          <Input.TextArea
            value={videoPrompt}
            onChange={(e) => setVideoPrompt(e.target.value)}
            rows={3}
            disabled={busy}
            style={{ marginTop: 4 }}
          />
        </div>
        {busy && (
          <Spin tip={t("videoStoryboard.try.running", "正在生成，请稍候…")}>
            <div style={{ height: 40 }} />
          </Spin>
        )}
        {produced && <Alert type="success" showIcon message={produced} />}
        {error && (
          <Alert
            type="error"
            showIcon
            closable
            message={error}
            onClose={() => setError("")}
          />
        )}
        {(imageUrl || videoUrl) && (
          <Space direction="vertical" size={8} style={{ width: "100%" }}>
            {imageUrl && (
              <img
                src={imageUrl}
                alt={t("videoStoryboard.try.imageAlt", "试做镜头的画面")}
                style={{
                  width: "100%",
                  maxHeight: "30vh",
                  objectFit: "contain",
                  background: "var(--muted, #111)",
                  borderRadius: 6,
                }}
              />
            )}
            {videoUrl && (
              <video
                src={videoUrl}
                controls
                preload="metadata"
                style={{
                  width: "100%",
                  maxHeight: "30vh",
                  background: "#111",
                  borderRadius: 6,
                }}
              />
            )}
          </Space>
        )}
      </Space>
    </Modal>
  );
}
