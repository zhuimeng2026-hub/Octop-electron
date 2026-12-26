import { useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Input,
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
  DramaCapabilities,
  DramaProject,
  DramaReviewDecision,
  DramaReviewStage,
  DramaPurpose,
  DramaV1Bridge,
} from "../../utils/desktopBridge";
import type { DramaSpecTemplate } from "./types";
import { projectKey } from "./types";
import {
  createStorageBatchLedger,
  runDramaBatch,
  serializeBatchExport,
  type DramaBatchItemResult,
  type DramaBatchOperation,
  type DramaBatchParams,
  type DramaBatchResult,
  type UpdateProjectResult,
} from "./batch";

const { Text } = Typography;

interface Props {
  accountKey: string;
  projects: DramaProject[];
  template: DramaSpecTemplate;
  bridge: DramaV1Bridge;
  mode: "desktop" | "mock";
  capabilities: DramaCapabilities;
  getCurrentAccountKey: () => string;
  getCurrentProject: (key: string) => DramaProject | null;
  updateProject: (
    next: DramaProject,
    baseRevision: number,
  ) => UpdateProjectResult;
}

const OPERATIONS: DramaBatchOperation[] = [
  "submit",
  "review",
  "rework",
  "cancel",
  "export",
];

const STAGES: DramaReviewStage[] = ["business", "script", "sample", "release"];
const DECISIONS: DramaReviewDecision[] = [
  "approved",
  "rejected",
  "changes_requested",
];

function statusColor(status: DramaBatchItemResult["status"]): string {
  if (status === "succeeded") return "green";
  if (status === "failed") return "red";
  return "default";
}

function triggerDownload(filename: string, content: string) {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  if (typeof URL.createObjectURL !== "function") return;
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export default function BatchPanel({
  accountKey,
  projects,
  template,
  bridge,
  mode,
  capabilities,
  getCurrentAccountKey,
  getCurrentProject,
  updateProject,
}: Props) {
  const { t } = useTranslation();
  const ledger = useMemo(
    () => createStorageBatchLedger(accountKey),
    [accountKey],
  );
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [operation, setOperation] = useState<DramaBatchOperation>("submit");
  const [purpose, setPurpose] = useState<DramaPurpose>("sample");
  const [stage, setStage] = useState<DramaReviewStage>("sample");
  const [decision, setDecision] = useState<DramaReviewDecision>("approved");
  const [comment, setComment] = useState("");
  const [running, setRunning] = useState(false);
  const [lastResult, setLastResult] = useState<DramaBatchResult | null>(null);

  const selectedProjects = projects.filter((project) =>
    selectedKeys.includes(projectKey(project)),
  );

  const columns: TableColumnsType<DramaProject> = [
    {
      title: t("microDrama.batch.colProject"),
      key: "project",
      render: (_, record) => `${record.project_id} / ${record.episode_id}`,
    },
    {
      title: t("microDrama.project.colTitle"),
      dataIndex: "title",
      key: "title",
    },
    {
      title: t("microDrama.project.colRevision"),
      key: "revision",
      render: (_, record) => `r${record.revision}`,
    },
    {
      title: t("microDrama.project.colStatus"),
      key: "status",
      render: (_, record) => (
        <Tag>{t(`microDrama.status.${record.status}`)}</Tag>
      ),
    },
    {
      title: t("microDrama.review.sampleVersionLabel"),
      key: "sample",
      render: (_, record) =>
        record.sample_version ? `v${record.sample_version}` : "-",
    },
    {
      title: t("microDrama.review.job"),
      key: "job",
      render: (_, record) =>
        record.render.job_id
          ? `${record.render.job_id} · ${record.render.status ?? "-"}`
          : "-",
    },
  ];

  const resultColumns: TableColumnsType<DramaBatchItemResult> = [
    {
      title: t("microDrama.batch.colProject"),
      key: "project",
      render: (_, record) => `${record.project_id} / ${record.episode_id}`,
    },
    {
      title: t("microDrama.project.colRevision"),
      key: "revision",
      render: (_, record) => `r${record.revision}`,
    },
    {
      title: t("microDrama.batch.colItemStatus"),
      key: "status",
      render: (_, record) => (
        <Tag color={statusColor(record.status)}>
          {t(`microDrama.batch.itemStatus.${record.status}`)}
        </Tag>
      ),
    },
    {
      title: t("microDrama.review.colStatus"),
      key: "state",
      render: (_, record) =>
        `${record.state}${
          record.resulting_revision ? ` · r${record.resulting_revision}` : ""
        }`,
    },
    {
      title: t("microDrama.batch.colRetryable"),
      key: "retryable",
      render: (_, record) => (
        <Space direction="vertical" size={0}>
          <Tag color={record.retryable ? "orange" : "default"}>
            {record.retryable
              ? t("microDrama.batch.retryableYes")
              : t("microDrama.batch.retryableNo")}
          </Tag>
          {record.reason ? <Text>{record.reason}</Text> : null}
          {record.error ? (
            <Text type="secondary">
              {record.error.code}: {record.error.message}
            </Text>
          ) : null}
          {record.idempotent_replay ? (
            <Tag color="blue">{t("microDrama.batch.idempotentReplay")}</Tag>
          ) : null}
        </Space>
      ),
    },
  ];

  const run = async () => {
    if (running || selectedProjects.length === 0) return;
    setRunning(true);
    try {
      const params: DramaBatchParams = {};
      if (operation === "submit") params.purpose = purpose;
      if (operation === "review") {
        params.stage = stage;
        params.decision = decision;
        params.comment = comment;
      }
      const result = await runDramaBatch({
        operation,
        accountKey,
        projects: selectedProjects,
        template,
        bridge,
        params,
        ledger,
        getCurrentAccountKey,
        getCurrentProject,
        updateProject,
      });
      setLastResult(result);
      if (result.summary.all_succeeded) {
        message.success(
          t("microDrama.batch.summaryAllOk", {
            count: result.summary.succeeded,
          }),
        );
      } else if (result.summary.partial_failure) {
        message.warning(
          t("microDrama.batch.summaryPartial", {
            succeeded: result.summary.succeeded,
            failed: result.summary.failed,
            skipped: result.summary.skipped,
          }),
        );
      } else {
        message.error(
          t("microDrama.batch.summaryFailed", {
            failed: result.summary.failed,
            skipped: result.summary.skipped,
          }),
        );
      }
      if (operation === "export") {
        downloadExports(result);
      }
    } finally {
      setRunning(false);
    }
  };

  const downloadExports = (result: DramaBatchResult) => {
    for (const item of result.results) {
      if (item.status !== "succeeded" || !item.export_payload) continue;
      triggerDownload(
        `${item.project_id}_${item.episode_id}_r${item.revision}_export.json`,
        JSON.stringify(item.export_payload, null, 2),
      );
    }
  };

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Alert
        type={capabilities.mode === "live" ? "info" : "warning"}
        showIcon
        message={
          mode === "mock"
            ? t("microDrama.batch.mockHint")
            : t("microDrama.batch.desktopHint")
        }
      />
      <Card title={t("microDrama.batch.projectsTitle")}>
        <Table<DramaProject>
          rowKey={(record) => projectKey(record)}
          rowSelection={{
            selectedRowKeys: selectedKeys,
            onChange: (keys) => setSelectedKeys(keys.map(String)),
          }}
          columns={columns}
          dataSource={projects}
          pagination={false}
          size="small"
          locale={{ emptyText: t("microDrama.noProject") }}
        />
      </Card>
      <Card title={t("microDrama.batch.operationTitle")}>
        <Space wrap align="end">
          <Space direction="vertical" size={2}>
            <Text>{t("microDrama.batch.operation")}</Text>
            <Select
              style={{ width: 180 }}
              value={operation}
              options={OPERATIONS.map((value) => ({
                value,
                label: t(`microDrama.batch.operations.${value}`),
              }))}
              onChange={(value) => setOperation(value)}
            />
          </Space>
          {operation === "submit" ? (
            <Space direction="vertical" size={2}>
              <Text>{t("microDrama.batch.purpose")}</Text>
              <Select
                style={{ width: 160 }}
                value={purpose}
                options={(["sample", "production"] as DramaPurpose[]).map(
                  (value) => ({
                    value,
                    label: t(`microDrama.batch.purposes.${value}`),
                  }),
                )}
                onChange={(value) => setPurpose(value)}
              />
            </Space>
          ) : null}
          {operation === "review" ? (
            <>
              <Space direction="vertical" size={2}>
                <Text>{t("microDrama.review.colStage")}</Text>
                <Select
                  style={{ width: 140 }}
                  value={stage}
                  options={STAGES.map((value) => ({
                    value,
                    label: t(`microDrama.review.stages.${value}`),
                  }))}
                  onChange={(value) => setStage(value)}
                />
              </Space>
              <Space direction="vertical" size={2}>
                <Text>{t("microDrama.batch.decision")}</Text>
                <Select
                  style={{ width: 160 }}
                  value={decision}
                  options={DECISIONS.map((value) => ({
                    value,
                    label: t(`microDrama.review.decisions.${value}`),
                  }))}
                  onChange={(value) => setDecision(value)}
                />
              </Space>
              <Space direction="vertical" size={2}>
                <Text>{t("microDrama.review.comment")}</Text>
                <Input
                  style={{ width: 240 }}
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                />
              </Space>
            </>
          ) : null}
          <Button
            type="primary"
            loading={running}
            disabled={running || selectedProjects.length === 0}
            onClick={() => void run()}
          >
            {t("microDrama.batch.run")}
          </Button>
          <Text type="secondary">
            {t("microDrama.batch.selectedCount", {
              count: selectedProjects.length,
            })}
          </Text>
        </Space>
        <div style={{ marginTop: 8 }}>
          <Text type="secondary">
            {t(`microDrama.batch.operationHints.${operation}`)}
          </Text>
        </div>
        {lastResult ? (
          <Space
            direction="vertical"
            size="small"
            style={{ width: "100%", marginTop: 16 }}
          >
            <Alert
              type={
                lastResult.summary.all_succeeded
                  ? "success"
                  : lastResult.summary.partial_failure
                  ? "warning"
                  : "error"
              }
              showIcon
              message={t("microDrama.batch.summary", {
                succeeded: lastResult.summary.succeeded,
                failed: lastResult.summary.failed,
                skipped: lastResult.summary.skipped,
                total: lastResult.summary.total,
              })}
            />
            <Space wrap>
              {lastResult.operation === "export" &&
              lastResult.results.some((item) => item.export_payload) ? (
                <Button onClick={() => downloadExports(lastResult)}>
                  {t("microDrama.batch.downloadExports")}
                </Button>
              ) : null}
              <Button
                onClick={() =>
                  triggerDownload(
                    `t008-batch-${lastResult.operation}.json`,
                    serializeBatchExport(lastResult),
                  )
                }
              >
                {t("microDrama.batch.downloadResult")}
              </Button>
            </Space>
            <Table<DramaBatchItemResult>
              rowKey={(record) =>
                `${record.idempotency_key}-${record.project_key}`
              }
              columns={resultColumns}
              dataSource={lastResult.results}
              pagination={false}
              size="small"
            />
          </Space>
        ) : null}
      </Card>
    </Space>
  );
}
