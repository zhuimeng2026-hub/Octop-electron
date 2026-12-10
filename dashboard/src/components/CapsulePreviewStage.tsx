import { useMemo, useState } from "react";
import { Button, Modal, Segmented, Space, Typography } from "antd";
import { useTranslation } from "react-i18next";

/**
 * The four things the studio's main preview can show.
 *
 * The design keeps them apart on purpose: looking at the source keyframe and
 * looking at a candidate are different states, and a rendered cut is a third
 * thing again. Collapsing them into one picture would make a candidate look
 * like the original.
 */
export type CapsulePreviewState =
  | "source"
  | "keyframe"
  | "candidate"
  | "result";

/** One piece of media in the preview. */
export interface CapsulePreviewMedia {
  /** A clip plays, a still is a picture. */
  kind: "video" | "image";
  /** Where the bytes are. */
  url: string;
  /** What this is, e.g. the candidate's kind. */
  label: string;
}

/**
 * The studio's main preview, full screen.
 *
 * The media fills the window and the four states sit on top of it, so the
 * user can flip between the original material, the selected shot's keyframe,
 * a generated candidate and the rendered cut without leaving the page. A
 * state with nothing to show is disabled rather than hidden: the user learns
 * that the stage exists and that this part is still empty.
 */
export default function CapsulePreviewStage({
  open,
  state,
  onStateChange,
  onClose,
  source,
  keyframe,
  candidates = [],
  result,
}: {
  /** Whether the stage is open. */
  open: boolean;
  /** Which state is on screen. */
  state: CapsulePreviewState;
  /** Switch to another state. */
  onStateChange: (next: CapsulePreviewState) => void;
  onClose: () => void;
  /** 原片 — the source material of the project. */
  source?: CapsulePreviewMedia;
  /** 关键帧 — the still of the selected shot. */
  keyframe?: CapsulePreviewMedia;
  /** 候选 — the generated candidates of the selected shot. */
  candidates?: CapsulePreviewMedia[];
  /** 成片 — the rendered cut. */
  result?: CapsulePreviewMedia;
}) {
  const { t } = useTranslation();
  const [candidateIndex, setCandidateIndex] = useState(0);
  const candidate = candidates[candidateIndex];

  const options = [
    {
      value: "source",
      label: t("capsuleEdit.previewSource", "原片"),
      disabled: !source,
    },
    {
      value: "keyframe",
      label: t("capsuleEdit.previewKeyframe", "关键帧"),
      disabled: !keyframe,
    },
    {
      value: "candidate",
      label: t("capsuleEdit.previewCandidate", "候选"),
      disabled: !candidates.length,
    },
    {
      value: "result",
      label: t("capsuleEdit.previewResult", "成片"),
      disabled: !result,
    },
  ];

  const media = useMemo(() => {
    if (state === "source") return source;
    if (state === "keyframe") return keyframe;
    if (state === "result") return result;
    return candidate;
  }, [candidate, keyframe, result, source, state]);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width="100%"
      style={{ top: 0, paddingBottom: 0 }}
      title={
        <Segmented
          value={state}
          options={options}
          onChange={(value) => onStateChange(value as CapsulePreviewState)}
        />
      }
      styles={{
        body: {
          height: "calc(100vh - 120px)",
          padding: 0,
          background: "#000",
          display: "flex",
          flexDirection: "column",
        },
      }}
      destroyOnHidden
    >
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {media ? (
          media.kind === "video" ? (
            <video
              controls
              autoPlay
              src={media.url}
              style={{ maxWidth: "100%", maxHeight: "100%" }}
            />
          ) : (
            <img
              src={media.url}
              alt={media.label}
              style={{
                maxWidth: "100%",
                maxHeight: "100%",
                objectFit: "contain",
              }}
            />
          )
        ) : (
          <Typography.Text type="secondary">
            {t("capsuleEdit.previewEmpty", "这里还没有内容")}
          </Typography.Text>
        )}
      </div>
      {state === "candidate" && candidates.length > 1 && (
        <div style={{ padding: 8, background: "#000" }}>
          <Space wrap>
            {candidates.map((item, index) => (
              <Button
                key={`${item.label}-${index}`}
                type={index === candidateIndex ? "primary" : "default"}
                onClick={() => setCandidateIndex(index)}
              >
                {item.label}
              </Button>
            ))}
          </Space>
        </div>
      )}
    </Modal>
  );
}
