import { Alert, Button, Card, Space, Tag, Typography } from "antd";
import { useTranslation } from "react-i18next";

import {
  billingAckFromInfo,
  type BillingCallInfo,
  type CapsuleBillingAck,
} from "../utils/desktopBridge";
import { billingStatusColor, billingStatusKey, shortCallId } from "../utils/billing";

/**
 * The quote confirmation card for a paid planner call.
 *
 * The main process only returns `payment_required` with a read-only quote:
 * nothing has been charged and no model call was submitted. Confirming sends
 * the exact task/call/quote ids and the acknowledged quota back to main, which
 * binds the completion to this quote. A quote that is insufficient, incomplete
 * or not priced can never be submitted.
 */
export default function BillingQuoteConfirm({
  billing,
  busy,
  cancelling,
  onConfirm,
  onDismiss,
  onCancelCall,
}: {
  billing: BillingCallInfo;
  busy?: boolean;
  cancelling?: boolean;
  onConfirm: (ack: CapsuleBillingAck) => void;
  onDismiss?: () => void;
  onCancelCall?: () => void;
}) {
  const { t } = useTranslation();
  if (billing.status !== "payment_required") return null;
  const quote = billing.quote ?? null;
  const ack = billingAckFromInfo(billing);
  const insufficient =
    quote !== null && (quote.status === "insufficient" || quote.sufficient === false);

  const cancelButtons = (
    <Space wrap>
      {onDismiss && (
        <Button disabled={busy} onClick={onDismiss}>
          {t("billing.quote.cancel")}
        </Button>
      )}
      {busy && onCancelCall && (
        <Button danger loading={cancelling} onClick={onCancelCall}>
          {cancelling
            ? t("billing.quote.cancelling")
            : t("billing.quote.cancelCall")}
        </Button>
      )}
    </Space>
  );

  if (!ack || !quote) {
    const message = insufficient
      ? t("billing.quote.insufficient", {
          credits: quote?.shortfallCredits ?? "—",
        })
      : quote
        ? t("billing.quote.unavailable")
        : t("billing.quote.missing");
    return (
      <Alert
        type="warning"
        showIcon
        message={message}
        description={billing.message || undefined}
        action={cancelButtons}
      />
    );
  }

  return (
    <Card
      size="small"
      title={t("billing.quote.title")}
      extra={
        <Tag color={billingStatusColor(billing.status)}>
          {t(billingStatusKey(billing.status))}
        </Tag>
      }
    >
      <Space direction="vertical" size={4} style={{ width: "100%" }}>
        <Typography.Text>
          {t("billing.quote.model", { model: quote.model })}
        </Typography.Text>
        <Space wrap size={16}>
          <Typography.Text strong>
            {t("billing.quote.estimateCredits", {
              credits: quote.estimatedCredits ?? "—",
            })}
          </Typography.Text>
          {quote.estimatedQuota !== null && (
            <Typography.Text>
              {t("billing.quote.estimateQuota", { quota: quote.estimatedQuota })}
            </Typography.Text>
          )}
        </Space>
        <Space wrap size={16}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("billing.quote.available", {
              credits: quote.availableCredits ?? "—",
            })}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("billing.quote.wallet", {
              credits: quote.walletCredits ?? "—",
            })}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("billing.quote.appLimit", {
              credits: quote.appLimitRemainingCredits ?? "—",
            })}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("billing.quote.held", { credits: quote.heldCredits ?? "—" })}
          </Typography.Text>
        </Space>
        <Space wrap size={16}>
          {quote.pricingVersion !== null && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t("billing.quote.pricingVersion", {
                version: quote.pricingVersion,
              })}
            </Typography.Text>
          )}
          {quote.effectiveMaxTokens !== null && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t("billing.quote.maxTokens", { tokens: quote.effectiveMaxTokens })}
            </Typography.Text>
          )}
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("billing.ids", {
              task: shortCallId(billing.taskId),
              call: shortCallId(billing.callId),
            })}
          </Typography.Text>
        </Space>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t("billing.quote.note")}
        </Typography.Text>
        <Space wrap>
          <Button
            type="primary"
            disabled={busy}
            loading={busy}
            onClick={() => onConfirm(ack)}
          >
            {t("billing.quote.confirm", {
              credits: quote.estimatedCredits ?? "—",
            })}
          </Button>
          {cancelButtons}
        </Space>
      </Space>
    </Card>
  );
}
