import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Collapse,
  Empty,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { Clapperboard, FileText, FolderOpen, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import cx from "classnames";

import {
  getReaVideoBreakdown,
  getReaVideoPackFile,
  isLowConfidenceShot,
  listReaVideoPack,
  type ReaVideoBreakdown,
  type ReaVideoBreakdownShot,
  type ReaVideoEntry,
  type ReaVideoPackFile,
} from "../api/reaVideo";
import styles from "./VideoBreakdownResult.module.less";

/** Confidence is shown as a percentage; 0.69 → "69%". */
function formatPercent(value: number | undefined): string {
  return value === undefined ? "—" : `${Math.round(value * 100)}%`;
}

/** Seconds → "00:02.4", the granularity a shot table needs. */
export function formatShotTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const minutes = Math.floor(safe / 60);
  const rest = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${rest
    .toFixed(1)
    .padStart(4, "0")}`;
}

/** Category tags that mean "the user's own footage", worth a different colour. */
const REAL_MATERIAL_LABELS = new Set([
  "live_action",
  "film_footage",
  "screen_capture",
]);

const LABEL_COLOR: Record<string, string> = {
  ai_video: "purple",
  avatar: "magenta",
  cg_3d: "geekblue",
  code_render: "cyan",
  anim_2d: "blue",
  still_motion: "orange",
  static_hold: "default",
  stop_motion: "gold",
  mixed: "red",
};

/** The verdict panel shown once a breakdown completes. */
export default function VideoBreakdownResult({
  entry,
  outDir,
  openReport,
  openFolder,
  onOpenReportPath,
  onStartAnother,
  onHandoff,
  handoffRunning,
  handoffError,
  onDismissHandoffError,
}: {
  entry: ReaVideoEntry;
  outDir: string;
  openReport: () => void;
  openFolder: () => void;
  /** Receives `artifacts["report.html"]` so the shell can verify it. */
  onOpenReportPath: (path: string) => void;
  onStartAnother: () => void;
  /**
   * Hands the breakdown over to Capsule Cinema, which writes a workspace
   * the re-render dialog can use. Absent when the studio is not configured.
   */
  onHandoff?: () => void;
  /** Whether the handoff is running. */
  handoffRunning?: boolean;
  /** Why the handoff failed, when it did. */
  handoffError?: string;
  /** Clears the handoff error. */
  onDismissHandoffError?: () => void;
}) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState("");
  const [breakdown, setBreakdown] = useState<ReaVideoBreakdown | null>(null);
  const [packFiles, setPackFiles] = useState<ReaVideoPackFile[]>([]);
  const [packTopic, setPackTopic] = useState("");
  const [packContent, setPackContent] = useState("");
  const [packLoading, setPackLoading] = useState(false);
  const [packError, setPackError] = useState("");

  useEffect(() => {
    if (!outDir) {
      setLoading(false);
      setFailure(t("videoBreakdown.result.unavailable"));
      return;
    }
    let cancelled = false;
    setLoading(true);
    setFailure("");
    setBreakdown(null);
    setPackFiles([]);
    setPackTopic("");
    setPackContent("");
    void getReaVideoBreakdown(entry, outDir)
      .then((result) => {
        if (cancelled) return;
        // A directory without breakdown.json is a degraded result, not a
        // failed breakdown: keep the report entry points usable.
        if (!result?.ok || !result.data) {
          setFailure(t("videoBreakdown.result.unavailable"));
          return;
        }
        setBreakdown(result.data);
      })
      .catch(() => {
        if (!cancelled) setFailure(t("videoBreakdown.result.unavailable"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [entry, outDir, t]);

  // The pack is a secondary read: a failure here only hides the browser.
  useEffect(() => {
    if (!outDir) return;
    let cancelled = false;
    void listReaVideoPack(entry, outDir)
      .then((result) => {
        if (cancelled || !result?.ok || !result.data) return;
        setPackFiles(result.data);
      })
      .catch(() => {
        /* the pack is optional */
      });
    return () => {
      cancelled = true;
    };
  }, [entry, outDir]);

  const loadTopic = useCallback(
    async (topic: string) => {
      if (!topic || !outDir) return;
      setPackTopic(topic);
      setPackLoading(true);
      setPackError("");
      setPackContent("");
      try {
        const result = await getReaVideoPackFile(entry, outDir, topic);
        if (!result?.ok || !result.data) {
          setPackError(t("videoBreakdown.pack.failed"));
          return;
        }
        setPackContent(result.data.content);
      } catch {
        setPackError(t("videoBreakdown.pack.failed"));
      } finally {
        setPackLoading(false);
      }
    },
    [entry, outDir, t],
  );

  const columns = useMemo<ColumnsType<ReaVideoBreakdownShot>>(
    () => [
      {
        title: t("videoBreakdown.result.columnShot"),
        dataIndex: "index",
        width: 64,
        render: (_value, shot) => `#${shot.index}`,
      },
      {
        title: t("videoBreakdown.result.columnTime"),
        key: "time",
        width: 132,
        render: (_value, shot) =>
          `${formatShotTime(shot.start)} – ${formatShotTime(shot.end)}`,
      },
      {
        title: t("videoBreakdown.result.columnLabel"),
        key: "label",
        render: (_value, shot) => (
          <Tag
            color={
              LABEL_COLOR[shot.label] ??
              (REAL_MATERIAL_LABELS.has(shot.label) ? "green" : "default")
            }
          >
            {/* label_zh is optional: fall back to the English enum. */}
            {shot.labelZh || shot.label}
          </Tag>
        ),
      },
      {
        title: t("videoBreakdown.result.columnConfidence"),
        key: "confidence",
        width: 96,
        render: (_value, shot) => {
          const low = isLowConfidenceShot(shot, []);
          return (
            <Typography.Text type={low ? "danger" : undefined} strong={low}>
              {formatPercent(shot.confidence)}
            </Typography.Text>
          );
        },
      },
      {
        title: t("videoBreakdown.result.columnOverlays"),
        key: "overlays",
        render: (_value, shot) =>
          shot.overlays.length ? (
            <Space size={4} wrap>
              {shot.overlays.map((overlay) => (
                <Tag key={overlay}>{overlay}</Tag>
              ))}
            </Space>
          ) : (
            <Typography.Text type="secondary">—</Typography.Text>
          ),
      },
    ],
    [t],
  );

  const rowClassName = useCallback(
    (shot: ReaVideoBreakdownShot) =>
      cx(
        breakdown &&
          isLowConfidenceShot(shot, breakdown.lowConfidence) &&
          styles.lowRow,
      ),
    [breakdown],
  );

  const reportPath = breakdown?.artifacts["report.html"] ?? "";
  const videoName = entry.name;

  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      <Space align="center" size={8} wrap>
        <Typography.Title level={4} style={{ margin: 0 }}>
          {t("videoBreakdown.resultTitle")}
        </Typography.Title>
        <Typography.Text type="secondary">{videoName}</Typography.Text>
      </Space>

      {loading ? (
        <Space align="center">
          <Spin size="small" />
          <Typography.Text type="secondary">
            {t("videoBreakdown.result.loading")}
          </Typography.Text>
        </Space>
      ) : failure ? (
        <Alert
          type="warning"
          showIcon
          message={t("videoBreakdown.result.unavailableTitle")}
          description={failure}
        />
      ) : (
        breakdown && (
          <>
            {breakdown.verdict ? (
              <Typography.Paragraph
                style={{ whiteSpace: "pre-wrap", marginBottom: 0 }}
              >
                {breakdown.verdict}
              </Typography.Paragraph>
            ) : (
              <Typography.Text type="secondary">
                {t("videoBreakdown.summaryUnavailable")}
              </Typography.Text>
            )}
            <Space size={12} wrap>
              <Typography.Text type="secondary">
                {t("videoBreakdown.result.metaShots", {
                  count: breakdown.shotCount ?? breakdown.shots.length,
                })}
              </Typography.Text>
              <Typography.Text type="secondary">
                {t("videoBreakdown.result.metaConfidence", {
                  value: formatPercent(breakdown.confidence),
                })}
              </Typography.Text>
              {breakdown.duration !== undefined && (
                <Typography.Text type="secondary">
                  {t("videoBreakdown.result.metaDuration", {
                    value: formatShotTime(breakdown.duration),
                  })}
                </Typography.Text>
              )}
            </Space>
            {breakdown.vlmNote && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {breakdown.vlmNote}
              </Typography.Text>
            )}
            {errorNotice(breakdown, t)}
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              scroll={{ y: 240 }}
              dataSource={breakdown.shots}
              columns={columns}
              rowClassName={rowClassName}
              locale={{ emptyText: t("videoBreakdown.result.noShots") }}
            />
            {packFiles.length > 0 && (
              <Collapse
                size="small"
                items={[
                  {
                    key: "pack",
                    label: t("videoBreakdown.pack.title"),
                    children: (
                      <Space
                        direction="vertical"
                        size={8}
                        style={{ width: "100%" }}
                      >
                        <Space size={4} wrap>
                          {packFiles.map((file) => (
                            <Button
                              key={file.topic}
                              size="small"
                              type={
                                packTopic === file.topic ? "primary" : "default"
                              }
                              onClick={() => void loadTopic(file.topic)}
                            >
                              {file.topic}
                              {file.tokens !== undefined
                                ? ` · ${t("videoBreakdown.pack.tokens", {
                                    count: file.tokens,
                                  })}`
                                : ""}
                            </Button>
                          ))}
                        </Space>
                        {packLoading && <Spin size="small" />}
                        {packError && (
                          <Alert type="error" showIcon message={packError} />
                        )}
                        {packContent && (
                          <Typography.Paragraph
                            style={{
                              whiteSpace: "pre-wrap",
                              maxHeight: 240,
                              overflow: "auto",
                              fontSize: 12,
                              marginBottom: 0,
                            }}
                          >
                            {packContent}
                          </Typography.Paragraph>
                        )}
                        {!packLoading && !packContent && !packError && (
                          <Empty
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description={t("videoBreakdown.pack.pick")}
                          />
                        )}
                      </Space>
                    ),
                  },
                ]}
              />
            )}
          </>
        )
      )}

      <Space wrap>
        <Button
          type="primary"
          icon={<FileText size={14} />}
          onClick={() => {
            // Prefer the path the tool reported so the shell can verify the
            // exact file; fall back to its default (out_dir/report.html).
            if (reportPath) onOpenReportPath(reportPath);
            else openReport();
          }}
        >
          {t("videoBreakdown.openReport")}
        </Button>
        <Button icon={<FolderOpen size={14} />} onClick={openFolder}>
          {t("videoBreakdown.openFolder")}
        </Button>
        {onHandoff && (
          <Button
            icon={<Clapperboard size={14} />}
            loading={handoffRunning}
            onClick={() => void onHandoff()}
          >
            {t("videoBreakdown.handoffToStudio")}
          </Button>
        )}
        <Button icon={<RotateCcw size={14} />} onClick={onStartAnother}>
          {t("videoBreakdown.anotherVideo")}
        </Button>
      </Space>
      {handoffError && (
        <Alert
          type="warning"
          showIcon
          closable
          message={handoffError}
          onClose={() => onDismissHandoffError?.()}
        />
      )}
    </Space>
  );
}

/** Low-confidence shots are the tool's own warning; keep it visible. */
function errorNotice(
  breakdown: ReaVideoBreakdown,
  t: (key: string, options?: Record<string, unknown>) => string,
) {
  const low = breakdown.shots.filter((shot) =>
    isLowConfidenceShot(shot, breakdown.lowConfidence),
  );
  if (!low.length) return null;
  return (
    <Alert
      type="info"
      showIcon
      message={t("videoBreakdown.result.lowConfidence", {
        count: low.length,
        shots: low.map((shot) => `#${shot.index}`).join(", "),
      })}
    />
  );
}
