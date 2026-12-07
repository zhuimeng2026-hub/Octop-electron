import { useCallback, useState } from "react";
import { Alert, Button, Checkbox, List, Space, Tag, Typography } from "antd";
import { useTranslation } from "react-i18next";

import { diagnoseExtension } from "../api/extensions";
import type {
  ExternalAppDiagnosis,
  ExternalAppEntry,
} from "../utils/desktopBridge";
import ExtensionToolCatalog from "./ExtensionToolCatalog";
import styles from "./ExtensionDiagnostics.module.less";

/**
 * Connection-level diagnostics for one external application.
 *
 * Every check comes from the shell as structured data; the UI renders it
 * verbatim. A successful run offers a one-click jump into the tool catalog
 * with the very tools the handshake discovered.
 */
export default function ExtensionDiagnostics({
  entry,
}: {
  entry: ExternalAppEntry;
}) {
  const { t } = useTranslation();
  const [report, setReport] = useState<ExternalAppDiagnosis | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showTools, setShowTools] = useState(false);

  const run = useCallback(async () => {
    setBusy(true);
    setError("");
    setShowTools(false);
    try {
      const result = await diagnoseExtension(entry.id);
      setReport(result);
      if (!result) {
        setError(
          t("extension.diagnoseUnsupported", "当前桌面壳不支持连接诊断"),
        );
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }, [entry.id, t]);

  return (
    <div className={styles.diagnostics}>
      <Button type="primary" loading={busy} onClick={() => void run()}>
        {t("extension.testConnection", "测试连接")}
      </Button>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      {report ? (
        <>
          <List
            size="small"
            dataSource={report.checks}
            renderItem={(check) => (
              <List.Item data-testid={`check-${check.name}`}>
                <Space>
                  <Tag color={check.ok ? "green" : "red"}>
                    {check.ok
                      ? t("extension.checkPass", "通过")
                      : t("extension.checkFail", "失败")}
                  </Tag>
                  <strong>{check.name}</strong>
                  <span className={styles.detail}>{check.detail}</span>
                </Space>
              </List.Item>
            )}
          />
          {report.protocolVersion ? (
            <Typography.Text type="secondary">
              {t("extension.protocolVersion", "协议版本")}:{" "}
              {report.protocolVersion}
            </Typography.Text>
          ) : null}
          {report.tools.length > 0 ? (
            <Checkbox
              checked={showTools}
              onChange={(event) => setShowTools(event.target.checked)}
              data-testid="diagnose-show-tools"
            >
              {t(
                "extension.viewDiscoveredTools",
                "查看发现的工具（{{count}}）",
                {
                  count: report.tools.length,
                },
              )}
            </Checkbox>
          ) : null}
          {showTools ? <ExtensionToolCatalog entry={entry} /> : null}
        </>
      ) : null}
    </div>
  );
}
