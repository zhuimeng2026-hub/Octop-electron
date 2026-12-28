import { useEffect, useState } from "react";
import {
  Button,
  Card,
  Checkbox,
  Col,
  Divider,
  Input,
  InputNumber,
  Row,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import type { TableColumnsType } from "antd";
import { useTranslation } from "react-i18next";
import type {
  DramaKind,
  DramaProject,
  DramaReviewStage,
  DramaStatus,
} from "../../utils/desktopBridge";
import {
  P1_ITEM_KEYS,
  projectKey,
  type DramaSeries,
  type DramaSpecTemplate,
} from "./types";
import { sampleCharacters, samplePackaging } from "./fixtures";
import { logClientEvent } from "../../utils/clientLog";

const { Text } = Typography;

export interface CreateProjectInput {
  kind: DramaKind;
  title: string;
  series?: DramaSeries;
  template: DramaSpecTemplate;
}

interface Props {
  projects: DramaProject[];
  activeKey: string | null;
  template: DramaSpecTemplate;
  series: DramaSeries[];
  onSelect: (key: string) => void;
  onSaveTemplate: (next: DramaSpecTemplate) => void;
  onSaveSeries: (next: DramaSeries) => void;
  onCreateProject: (input: CreateProjectInput) => void;
}

function statusColor(status: DramaStatus): string {
  if (status === "delivered" || status === "approved") return "green";
  if (status === "failed" || status === "rejected" || status === "cancelled")
    return "red";
  if (status === "fact_pending" || status === "review_pending") return "orange";
  if (
    status === "queued" ||
    status === "rendering" ||
    status === "rendered" ||
    status === "final_review"
  )
    return "blue";
  return "default";
}

export default function ProjectPanel({
  projects,
  activeKey,
  template,
  series,
  onSelect,
  onSaveTemplate,
  onSaveSeries,
  onCreateProject,
}: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<DramaSpecTemplate>(template);
  const [standaloneTitle, setStandaloneTitle] = useState("");
  const [episodeTitle, setEpisodeTitle] = useState("");
  const [selectedSeriesId, setSelectedSeriesId] = useState(
    series[0]?.series_id ?? "",
  );
  const [newSeriesId, setNewSeriesId] = useState("");
  const [newSeriesTitle, setNewSeriesTitle] = useState("");
  const selectedSeries =
    series.find((item) => item.series_id === selectedSeriesId) ?? null;
  const [seriesDraft, setSeriesDraft] = useState<DramaSeries | null>(
    selectedSeries,
  );

  useEffect(() => {
    setDraft(template);
  }, [template]);

  useEffect(() => {
    if (
      series.length > 0 &&
      !series.some((item) => item.series_id === selectedSeriesId)
    ) {
      setSelectedSeriesId(series[0].series_id);
    }
  }, [series, selectedSeriesId]);

  useEffect(() => {
    setSeriesDraft(selectedSeries);
  }, [selectedSeries]);

  const patch = (partial: Partial<DramaSpecTemplate>) =>
    setDraft((prev) => ({ ...prev, ...partial }));

  const patchSigner = (stage: DramaReviewStage, value: string) =>
    setDraft((prev) => ({
      ...prev,
      signers: { ...prev.signers, [stage]: value },
    }));

  const p1Item = (key: (typeof P1_ITEM_KEYS)[number]) =>
    draft.p1_items.find((item) => item.key === key) ?? {
      key,
      value: "",
      confirmed_by: "",
      not_applicable: false,
    };

  const patchP1 = (
    key: (typeof P1_ITEM_KEYS)[number],
    partial: Partial<{
      value: string;
      confirmed_by: string;
      not_applicable: boolean;
    }>,
  ) =>
    setDraft((prev) => ({
      ...prev,
      p1_items: P1_ITEM_KEYS.map((itemKey) => {
        const current = prev.p1_items.find((item) => item.key === itemKey) ?? {
          key: itemKey,
          value: "",
          confirmed_by: "",
          not_applicable: false,
        };
        return itemKey === key ? { ...current, ...partial } : current;
      }),
    }));

  const shotDuration =
    draft.shot_count > 0 ? draft.duration_sec / draft.shot_count : 0;
  const templateValid =
    Number.isInteger(draft.duration_sec) &&
    draft.duration_sec > 0 &&
    Number.isInteger(draft.shot_count) &&
    draft.shot_count > 0 &&
    draft.shot_count <= draft.duration_sec &&
    Number.isInteger(shotDuration);

  const saveTemplate = () => {
    if (!templateValid) {
      logClientEvent({
        scope: "micro-drama",
        step: "template.save_rejected",
        level: "error",
        detail: "invalid template",
        data: {
          duration_sec: draft.duration_sec,
          shot_count: draft.shot_count,
        },
      });
      message.error(t("microDrama.project.templateInvalid"));
      return;
    }
    onSaveTemplate(draft);
    message.success(t("microDrama.project.templateSaved"));
  };

  const createStandalone = () => {
    const title =
      standaloneTitle.trim() || t("microDrama.project.standalonePlaceholder");
    if (!templateValid) {
      logClientEvent({
        scope: "micro-drama",
        step: "project.create_rejected",
        level: "error",
        detail: "invalid template",
        data: { kind: "standalone" },
      });
      message.error(t("microDrama.project.templateInvalid"));
      return;
    }
    onCreateProject({ kind: "standalone", title, template: draft });
    setStandaloneTitle("");
  };

  const createEpisode = () => {
    if (!selectedSeries) {
      logClientEvent({
        scope: "micro-drama",
        step: "project.create_rejected",
        level: "error",
        detail: "series required",
        data: { kind: "episode" },
      });
      message.error(t("microDrama.project.seriesRequired"));
      return;
    }
    if (!templateValid) {
      logClientEvent({
        scope: "micro-drama",
        step: "project.create_rejected",
        level: "error",
        detail: "invalid template",
        data: { kind: "episode" },
      });
      message.error(t("microDrama.project.templateInvalid"));
      return;
    }
    onSaveTemplate(draft);
    onCreateProject({
      kind: "episode",
      title: episodeTitle.trim() || selectedSeries.title,
      series: selectedSeries,
      template: draft,
    });
    setEpisodeTitle("");
  };

  const saveNewSeries = () => {
    const id = newSeriesId.trim();
    const title = newSeriesTitle.trim();
    if (!id || !title) {
      logClientEvent({
        scope: "micro-drama",
        step: "series.save_rejected",
        level: "error",
        detail: "series id and title required",
        data: { has_id: Boolean(id), has_title: Boolean(title) },
      });
      message.error(t("microDrama.project.seriesRequired"));
      return;
    }
    onSaveSeries({
      series_id: id,
      project_id: id.startsWith("prj_") ? id : `prj_${id}`,
      title,
      characters: sampleCharacters(),
      packaging: samplePackaging(),
    });
    setSelectedSeriesId(id);
    setNewSeriesId("");
    setNewSeriesTitle("");
    message.success(t("microDrama.project.seriesSaved"));
  };

  const saveSeriesDraft = () => {
    if (!seriesDraft) return;
    onSaveSeries(seriesDraft);
    message.success(t("microDrama.project.seriesSaved"));
  };

  const columns: TableColumnsType<DramaProject> = [
    {
      title: t("microDrama.project.colTitle"),
      dataIndex: "title",
      key: "title",
    },
    {
      title: t("microDrama.project.colKind"),
      key: "kind",
      render: (_, record) => <Tag>{t(`microDrama.kind.${record.kind}`)}</Tag>,
    },
    {
      title: t("microDrama.project.colSeries"),
      key: "series",
      render: (_, record) =>
        record.kind === "episode"
          ? t("microDrama.project.seriesMeta", {
              series: record.series_id,
              episode: record.episode_id,
            })
          : t("microDrama.project.standaloneMeta"),
    },
    {
      title: t("microDrama.project.colRevision"),
      dataIndex: "revision",
      key: "revision",
      render: (value: number) => `r${value}`,
    },
    {
      title: t("microDrama.project.colStatus"),
      key: "status",
      render: (_, record) => (
        <Tag color={statusColor(record.status)}>
          {t(`microDrama.status.${record.status}`)}
        </Tag>
      ),
    },
    {
      title: t("microDrama.project.colAction"),
      key: "action",
      render: (_, record) => {
        const key = projectKey(record);
        const active = key === activeKey;
        return (
          <Button
            size="small"
            type={active ? "primary" : "default"}
            onClick={() => onSelect(key)}
          >
            {active
              ? t("microDrama.project.current")
              : t("microDrama.project.select")}
          </Button>
        );
      },
    },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Card title={t("microDrama.project.templateTitle")}>
        <Text type="secondary">{t("microDrama.project.templateHint")}</Text>
        <Divider />
        <Row gutter={[16, 12]}>
          <Col xs={24} md={8}>
            <Text>{t("microDrama.project.contentMode")}</Text>
            <div>
              <Segmented
                value={draft.content_mode}
                options={[
                  {
                    value: "standalone",
                    label: t("microDrama.kind.standalone"),
                  },
                  { value: "episode", label: t("microDrama.kind.episode") },
                ]}
                onChange={(value) =>
                  patch({ content_mode: value as DramaKind })
                }
              />
            </div>
          </Col>
          <Col xs={24} md={8}>
            <Text>{t("microDrama.project.aspectRatio")}</Text>
            <div>
              <Select
                style={{ width: "100%" }}
                value={draft.aspect_ratio}
                options={["9:16", "16:9", "1:1"].map((value) => ({
                  value,
                  label: value,
                }))}
                onChange={(value) => patch({ aspect_ratio: value })}
              />
            </div>
          </Col>
          <Col xs={12} md={4}>
            <Text>{t("microDrama.project.width")}</Text>
            <InputNumber
              style={{ width: "100%" }}
              min={1}
              value={draft.width}
              onChange={(value) => patch({ width: Number(value) || 0 })}
            />
          </Col>
          <Col xs={12} md={4}>
            <Text>{t("microDrama.project.height")}</Text>
            <InputNumber
              style={{ width: "100%" }}
              min={1}
              value={draft.height}
              onChange={(value) => patch({ height: Number(value) || 0 })}
            />
          </Col>
          <Col xs={12} md={4}>
            <Text>{t("microDrama.project.fps")}</Text>
            <InputNumber
              style={{ width: "100%" }}
              min={1}
              value={draft.fps}
              onChange={(value) => patch({ fps: Number(value) || 0 })}
            />
          </Col>
          <Col xs={12} md={4}>
            <Text>{t("microDrama.project.durationSec")}</Text>
            <InputNumber
              style={{ width: "100%" }}
              min={1}
              value={draft.duration_sec}
              onChange={(value) => patch({ duration_sec: Number(value) || 0 })}
            />
          </Col>
          <Col xs={12} md={4}>
            <Text>{t("microDrama.project.shotCount")}</Text>
            <InputNumber
              style={{ width: "100%" }}
              min={1}
              value={draft.shot_count}
              onChange={(value) => patch({ shot_count: Number(value) || 0 })}
            />
          </Col>
          <Col xs={12} md={4}>
            <Text>{t("microDrama.project.shotDuration")}</Text>
            <InputNumber
              style={{ width: "100%" }}
              value={shotDuration}
              disabled
            />
          </Col>
          <Col xs={12} md={6}>
            <Text>{t("microDrama.project.language")}</Text>
            <Input
              value={draft.language}
              onChange={(event) => patch({ language: event.target.value })}
            />
          </Col>
          <Col xs={12} md={6}>
            <Text>{t("microDrama.project.bitrate")}</Text>
            <InputNumber
              style={{ width: "100%" }}
              min={1}
              value={draft.delivery_bitrate_kbps}
              onChange={(value) =>
                patch({ delivery_bitrate_kbps: Number(value) || 0 })
              }
            />
          </Col>
          <Col xs={12} md={6}>
            <Text>{t("microDrama.project.currency")}</Text>
            <Input
              value={draft.currency}
              onChange={(event) => patch({ currency: event.target.value })}
            />
          </Col>
          <Col xs={12} md={6}>
            <Text>{t("microDrama.project.reviewRounds")}</Text>
            <InputNumber
              style={{ width: "100%" }}
              min={1}
              value={draft.review_round_limit}
              onChange={(value) =>
                patch({ review_round_limit: Number(value) || 1 })
              }
            />
          </Col>
          <Col xs={12} md={8}>
            <Text>{t("microDrama.project.quotePerEpisode")}</Text>
            <InputNumber
              style={{ width: "100%" }}
              value={draft.quote_per_episode}
              placeholder={t("microDrama.project.quoteUnknown")}
              onChange={(value) =>
                patch({
                  quote_per_episode: typeof value === "number" ? value : null,
                })
              }
            />
          </Col>
          <Col xs={12} md={8}>
            <Text>{t("microDrama.project.quotePerMinute")}</Text>
            <InputNumber
              style={{ width: "100%" }}
              value={draft.quote_per_minute}
              placeholder={t("microDrama.project.quoteUnknown")}
              onChange={(value) =>
                patch({
                  quote_per_minute: typeof value === "number" ? value : null,
                })
              }
            />
          </Col>
          <Col xs={12} md={8}>
            <Text>{t("microDrama.project.overRoundFee")}</Text>
            <InputNumber
              style={{ width: "100%" }}
              value={draft.over_round_fee}
              placeholder={t("microDrama.project.quoteUnknown")}
              onChange={(value) =>
                patch({
                  over_round_fee: typeof value === "number" ? value : null,
                })
              }
            />
          </Col>
          <Col xs={24} md={12}>
            <Text>{t("microDrama.project.productionMode")}</Text>
            <div>
              <Select
                style={{ width: "100%" }}
                value={draft.production_mode}
                options={["undetermined", "ai", "live_action_mix"].map(
                  (value) => ({
                    value,
                    label: t(`microDrama.project.productionModes.${value}`),
                  }),
                )}
                onChange={(value) => patch({ production_mode: value })}
              />
            </div>
          </Col>
          <Col xs={24} md={12}>
            <Text>{t("microDrama.project.settlementNote")}</Text>
            <Input
              value={draft.settlement_note}
              onChange={(event) =>
                patch({ settlement_note: event.target.value })
              }
            />
          </Col>
          {(
            [
              ["business", "microDrama.project.signerBusiness"],
              ["script", "microDrama.project.signerScript"],
              ["sample", "microDrama.project.signerSample"],
              ["release", "microDrama.project.signerRelease"],
            ] as Array<[DramaReviewStage, string]>
          ).map(([stage, labelKey]) => (
            <Col xs={12} md={6} key={stage}>
              <Text>{t(labelKey)}</Text>
              <Input
                value={draft.signers[stage]}
                onChange={(event) => patchSigner(stage, event.target.value)}
              />
            </Col>
          ))}
        </Row>
        <Divider />
        <Text strong>{t("microDrama.project.p1Title")}</Text>
        <Space
          direction="vertical"
          size="small"
          style={{ width: "100%", marginTop: 8 }}
        >
          {P1_ITEM_KEYS.map((key) => {
            const item = p1Item(key);
            return (
              <Row gutter={8} key={key} align="middle">
                <Col xs={24} md={7}>
                  <Text>{t(`microDrama.project.p1Keys.${key}`)}</Text>
                </Col>
                <Col xs={24} md={8}>
                  <Input
                    placeholder={t("microDrama.project.p1Value")}
                    value={item.value}
                    onChange={(event) =>
                      patchP1(key, { value: event.target.value })
                    }
                  />
                </Col>
                <Col xs={12} md={5}>
                  <Input
                    placeholder={t("microDrama.project.p1ConfirmedBy")}
                    value={item.confirmed_by}
                    onChange={(event) =>
                      patchP1(key, { confirmed_by: event.target.value })
                    }
                  />
                </Col>
                <Col xs={12} md={4}>
                  <Checkbox
                    checked={item.not_applicable}
                    onChange={(event) =>
                      patchP1(key, { not_applicable: event.target.checked })
                    }
                  >
                    {t("microDrama.project.p1NotApplicable")}
                  </Checkbox>
                </Col>
              </Row>
            );
          })}
        </Space>
        <Divider />
        <Button type="primary" onClick={saveTemplate}>
          {t("microDrama.project.saveTemplate")}
        </Button>
      </Card>

      <Card title={t("microDrama.project.createTitle")}>
        <Row gutter={[24, 16]}>
          <Col xs={24} lg={10}>
            <Text strong>{t("microDrama.kind.standalone")}</Text>
            <Space style={{ width: "100%", marginTop: 8 }} wrap>
              <Input
                value={standaloneTitle}
                placeholder={t("microDrama.project.standalonePlaceholder")}
                onChange={(event) => setStandaloneTitle(event.target.value)}
                style={{ width: 260 }}
              />
              <Button type="primary" onClick={createStandalone}>
                {t("microDrama.project.createStandalone")}
              </Button>
            </Space>
          </Col>
          <Col xs={24} lg={14}>
            <Text strong>{t("microDrama.kind.episode")}</Text>
            <Space direction="vertical" style={{ width: "100%", marginTop: 8 }}>
              <Space wrap>
                <Select
                  style={{ width: 240 }}
                  value={selectedSeriesId || undefined}
                  placeholder={t("microDrama.project.seriesTitle")}
                  options={series.map((item) => ({
                    value: item.series_id,
                    label: `${item.title} (${item.series_id})`,
                  }))}
                  onChange={setSelectedSeriesId}
                />
                <Input
                  value={episodeTitle}
                  placeholder={t("microDrama.project.episodePlaceholder")}
                  onChange={(event) => setEpisodeTitle(event.target.value)}
                  style={{ width: 220 }}
                />
                <Button type="primary" onClick={createEpisode}>
                  {t("microDrama.project.createEpisode")}
                </Button>
              </Space>
              {seriesDraft ? (
                <Space direction="vertical" style={{ width: "100%" }}>
                  <Text type="secondary">
                    {t("microDrama.project.sharedCharacters", {
                      count: seriesDraft.characters.length,
                    })}
                  </Text>
                  <Row gutter={[8, 8]}>
                    <Col xs={24} md={8}>
                      <Text>{t("microDrama.project.seriesName")}</Text>
                      <Input
                        value={seriesDraft.title}
                        onChange={(event) =>
                          setSeriesDraft({
                            ...seriesDraft,
                            title: event.target.value,
                          })
                        }
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Text>{t("microDrama.project.opening")}</Text>
                      <Input
                        value={seriesDraft.packaging.opening}
                        onChange={(event) =>
                          setSeriesDraft({
                            ...seriesDraft,
                            packaging: {
                              ...seriesDraft.packaging,
                              opening: event.target.value,
                            },
                          })
                        }
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Text>{t("microDrama.project.ending")}</Text>
                      <Input
                        value={seriesDraft.packaging.ending}
                        onChange={(event) =>
                          setSeriesDraft({
                            ...seriesDraft,
                            packaging: {
                              ...seriesDraft.packaging,
                              ending: event.target.value,
                            },
                          })
                        }
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Text>{t("microDrama.project.watermark")}</Text>
                      <Input
                        value={seriesDraft.packaging.watermark}
                        onChange={(event) =>
                          setSeriesDraft({
                            ...seriesDraft,
                            packaging: {
                              ...seriesDraft.packaging,
                              watermark: event.target.value,
                            },
                          })
                        }
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Text>{t("microDrama.project.subtitleFont")}</Text>
                      <Input
                        value={seriesDraft.packaging.subtitle_font}
                        onChange={(event) =>
                          setSeriesDraft({
                            ...seriesDraft,
                            packaging: {
                              ...seriesDraft.packaging,
                              subtitle_font: event.target.value,
                            },
                          })
                        }
                      />
                    </Col>
                    <Col xs={24} md={8}>
                      <Button
                        onClick={saveSeriesDraft}
                        style={{ marginTop: 22 }}
                      >
                        {t("microDrama.project.saveSeries")}
                      </Button>
                    </Col>
                  </Row>
                </Space>
              ) : null}
              <Space wrap>
                <Input
                  value={newSeriesId}
                  placeholder={t("microDrama.project.seriesId")}
                  onChange={(event) => setNewSeriesId(event.target.value)}
                  style={{ width: 180 }}
                />
                <Input
                  value={newSeriesTitle}
                  placeholder={t("microDrama.project.seriesName")}
                  onChange={(event) => setNewSeriesTitle(event.target.value)}
                  style={{ width: 220 }}
                />
                <Button onClick={saveNewSeries}>
                  {t("microDrama.project.newSeries")}
                </Button>
              </Space>
            </Space>
          </Col>
        </Row>
      </Card>

      <Card title={t("microDrama.project.existingTitle")}>
        <Table<DramaProject>
          rowKey={(record) => projectKey(record)}
          columns={columns}
          dataSource={projects}
          pagination={false}
          size="small"
        />
      </Card>
    </Space>
  );
}
