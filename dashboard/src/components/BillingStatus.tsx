import { useState } from "react";
import { Button, Space, Tag, Typography } from "antd";
import { useTranslation } from "react-i18next";

import { getAuthToken } from "../api/request";
import {
  getBillingBridge,
  type BillingCallInfo,
} from "../utils/desktopBridge";
import {
  billingErrorText,
  billingStatusColor,
  billingStatusKey,
  isPendingBillingStatus,
  shortCallId,
} from "../utils/billing";

/**
 * The billing row shown next to a planner result.
 *
 * Task results and billing results are separate: a model call may have been
 * billed even when the plan fell back to local rules, and an unknown billing
 * state never becomes a retry. The row shows the status, the short task/call
 * ids, the error explanation and a read-only call lookup when the outcome is
 * uncertain.
 */
export default function BillingStatus({
  billing,
  onOpenPanel,
}: {
  billing: BillingCallInfo;
  onOpenPanel?: () => void;
}) {
  const { t } = useTranslation();
  const [querying, setQuerying] = useState(false);
  const [queryText, setQueryText] = useState("");
  const bridge = getBillingBridge();
  const canQuery = Boolean(
    bridge &&
      billing.callId &&
      (billing.billingUncertain ||
        isPendingBillingStatus(billing.status) ||
        billing.status.startsWith("unknown")),
  );
  const errorText = billing.code
    ? billingErrorText(t, billing.code, billing.message)
    : "";
  const detailText =
    billing.message && billing.code && billing.message !== errorText
      ? billing.message
      : "";

  const query = async () => {
    if (!bridge || !billing.callId || querying) return;
    const token = getAuthToken();
    if (!token) {
      setQueryText(t("billing.loginRequired"));
      return;
    }
    setQuerying(true);
    setQueryText("");
    try {
      const answer = await bridge.getCallStatus(token, billing.callId);
      if (!answer.ok) {
        if (answer.code === "CALL_NOT_FOUND" || answer.code === "NOT_FOUND") {
          setQueryText(t("billing.queryNotFound"));
        } else {
          setQueryText(
            t("billing.queryFailed", {
              reason: billingErrorText(t, answer.code, answer.message),
            }),
          );
        }
        return;
      }
      const status = t(billingStatusKey(answer.call.status));
      const credits = answer.call.netCredits
        ? " · " + t("billing.pending.netCredits", { credits: answer.call.netCredits })
        : "";
      setQueryText(t("billing.queryResult", { status }) + credits);
    } catch {
      setQueryText(
        t("billing.queryFailed", {
          reason: billingErrorText(t, "NETWORK_ERROR"),
        }),
      );
    } finally {
      setQuerying(false);
    }
  };

  return (
    <Space direction="vertical" size={2} style={{ width: "100%" }}>
      <Space wrap size={4}>
        <Tag color={billingStatusColor(billing.status)}>
          {t(billingStatusKey(billing.status))}
        </Tag>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t("billing.ids", {
            task: shortCallId(billing.taskId),
            call: shortCallId(billing.callId),
          })}
        </Typography.Text>
        {billing.netCredits ? (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("billing.pending.netCredits", { credits: billing.netCredits })}
          </Typography.Text>
        ) : null}
        {canQuery && (
          <Button
            size="small"
            type="link"
            loading={querying}
            onClick={() => void query()}
          >
            {t("billing.query")}
          </Button>
        )}
        {onOpenPanel && (
          <Button size="small" type="link" onClick={onOpenPanel}>
            {t("billing.open")}
          </Button>
        )}
      </Space>
      {errorText && (
        <Typography.Text type="danger" style={{ fontSize: 12 }}>
          {errorText}
        </Typography.Text>
      )}
      {detailText && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {detailText}
        </Typography.Text>
      )}
      {billing.truncated && (
        <Typography.Text type="warning" style={{ fontSize: 12 }}>
          {t("billing.truncated")}
        </Typography.Text>
      )}
      {billing.billingUncertain && (
        <Typography.Text type="warning" style={{ fontSize: 12 }}>
          {t("billing.uncertain")}
        </Typography.Text>
      )}
      {queryText && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {queryText}
        </Typography.Text>
      )}
    </Space>
  );
}
