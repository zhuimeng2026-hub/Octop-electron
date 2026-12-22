import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Card, Empty, Modal, Space, Tag, Typography } from "antd";
import { useTranslation } from "react-i18next";

import { getAuthToken } from "../api/request";
import { useServerTimezone } from "../hooks/useServerTimezone";
import { formatServerIsoDateTime } from "../utils/formatMessageTime";
import {
  getBillingBridge,
  type BillingBalanceResult,
  type BillingCallRecord,
  type BillingPendingCall,
  type BillingUsageItem,
} from "../utils/desktopBridge";
import {
  billingErrorText,
  billingStatusColor,
  billingStatusKey,
  isPendingBillingStatus,
  shortCallId,
} from "../utils/billing";

/** Bounded polling for pending/review calls; mirrors the shared contract. */
const PENDING_POLL_INTERVAL_MS = 3_000;
const PENDING_POLL_MAX_ATTEMPTS = 10;

type CallLookup = {
  call?: BillingCallRecord;
  text?: string;
  querying?: boolean;
};

/**
 * Balance, pending calls and usage history for the signed-in account.
 *
 * Everything goes through the versioned billing bridge with the renderer's
 * own JWT; the main process owns the app ticket and the relay. Credits are
 * decimal strings and stay strings: wallet balance, app limit, held and
 * available are shown separately because the backend is the settlement
 * authority. Pending calls are reconciled read-only by their original call id
 * with bounded polling; nothing here ever resubmits a model request.
 */
export default function BillingPanel({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const bridge = getBillingBridge();

  const [balance, setBalance] = useState<BillingBalanceResult | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [balanceError, setBalanceError] = useState("");
  const [usage, setUsage] = useState<BillingUsageItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState("");
  const [lookups, setLookups] = useState<Record<string, CallLookup>>({});

  const loadBalance = useCallback(async () => {
    if (!bridge) return;
    const jwt = getAuthToken();
    if (!jwt) {
      setBalanceError(t("billing.loginRequired"));
      return;
    }
    setBalanceLoading(true);
    setBalanceError("");
    try {
      const answer = await bridge.getBalance(jwt);
      if (!answer.ok) {
        setBalanceError(billingErrorText(t, answer.code, answer.message));
        return;
      }
      setBalance(answer);
    } catch {
      setBalanceError(billingErrorText(t, "NETWORK_ERROR"));
    } finally {
      setBalanceLoading(false);
    }
  }, [bridge, t]);

  const loadUsage = useCallback(
    async (cursor?: string) => {
      if (!bridge) return;
      const jwt = getAuthToken();
      if (!jwt) {
        setUsageError(t("billing.loginRequired"));
        return;
      }
      setUsageLoading(true);
      setUsageError("");
      try {
        const answer = await bridge.listUsage(jwt, cursor ? { cursor } : {});
        if (!answer.ok) {
          setUsageError(billingErrorText(t, answer.code, answer.message));
          return;
        }
        setUsage((current) =>
          cursor ? [...current, ...answer.items] : answer.items,
        );
        setNextCursor(answer.nextCursor);
      } catch {
        setUsageError(billingErrorText(t, "NETWORK_ERROR"));
      } finally {
        setUsageLoading(false);
      }
    },
    [bridge, t],
  );

  useEffect(() => {
    if (!open) return;
    setLookups({});
    setUsage([]);
    setNextCursor(null);
    void loadBalance();
    void loadUsage();
  }, [open, loadBalance, loadUsage]);

  const queryCall = useCallback(
    async (callId: string) => {
      if (!bridge || !callId) return;
      const jwt = getAuthToken();
      if (!jwt) {
        setLookups((current) => ({
          ...current,
          [callId]: { text: t("billing.loginRequired") },
        }));
        return;
      }
      setLookups((current) => ({
        ...current,
        [callId]: { ...current[callId], querying: true, text: undefined },
      }));
      try {
        const answer = await bridge.getCallStatus(jwt, callId);
        if (!answer.ok) {
          const text =
            answer.code === "CALL_NOT_FOUND" || answer.code === "NOT_FOUND"
              ? t("billing.pending.notFound")
              : t("billing.queryFailed", {
                  reason: billingErrorText(t, answer.code, answer.message),
                });
          setLookups((current) => ({
            ...current,
            [callId]: { ...current[callId], querying: false, text },
          }));
          return;
        }
        setLookups((current) => ({
          ...current,
          [callId]: { querying: false, call: answer.call },
        }));
        if (!isPendingBillingStatus(answer.call.status)) void loadBalance();
      } catch {
        setLookups((current) => ({
          ...current,
          [callId]: {
            ...current[callId],
            querying: false,
            text: t("billing.queryFailed", {
              reason: billingErrorText(t, "NETWORK_ERROR"),
            }),
          },
        }));
      }
    },
    [bridge, loadBalance, t],
  );

  const pending = useMemo<BillingPendingCall[]>(
    () => balance?.pending ?? [],
    [balance],
  );
  const pendingKey = pending
    .map((item) => item.callId + ":" + item.lastStatus)
    .join(",");

  // Bounded polling: the timer stops after PENDING_POLL_MAX_ATTEMPTS and is
  // torn down whenever the panel closes or the pending list changes.
  useEffect(() => {
    if (!open || !bridge || !pendingKey) return;
    const items = pending;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const tick = async () => {
      if (cancelled) return;
      attempts += 1;
      let settled = false;
      for (const item of items) {
        const jwt = getAuthToken();
        if (!jwt) return;
        const answer = await bridge
          .getCallStatus(jwt, item.callId)
          .catch(() => null);
        if (cancelled) return;
        if (!answer) continue;
        if (answer.ok) {
          setLookups((current) => ({
            ...current,
            [item.callId]: { ...current[item.callId], call: answer.call },
          }));
          if (!isPendingBillingStatus(answer.call.status)) settled = true;
        } else if (
          answer.code === "CALL_NOT_FOUND" ||
          answer.code === "NOT_FOUND"
        ) {
          setLookups((current) => ({
            ...current,
            [item.callId]: {
              ...current[item.callId],
              text: t("billing.pending.notFound"),
            },
          }));
        }
      }
      if (cancelled) return;
      if (settled) {
        void loadBalance();
        return;
      }
      if (attempts < PENDING_POLL_MAX_ATTEMPTS) {
        timer = setTimeout(() => void tick(), PENDING_POLL_INTERVAL_MS);
      }
    };
    timer = setTimeout(() => void tick(), PENDING_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, bridge, pendingKey, loadBalance, t]);

  const pendingSection = (
    <Card size="small" title={t("billing.pending.title")}>
      {pending.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t("billing.pending.empty")}
        />
      ) : (
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("billing.pending.hint")}
          </Typography.Text>
          {pending.map((item) => {
            const lookup = lookups[item.callId];
            const status = lookup?.call?.status ?? item.lastStatus;
            return (
              <Space key={item.callId} wrap size={6} align="center">
                <Typography.Text>
                  {t("billing.ids", {
                    task: shortCallId(item.taskId),
                    call: shortCallId(item.callId),
                  })}
                </Typography.Text>
                <Tag color={billingStatusColor(status)}>
                  {t(billingStatusKey(status))}
                </Tag>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t("billing.pending.startedAt")}：
                  {formatServerIsoDateTime(
                    new Date(item.startedAt).toISOString(),
                    timeZone,
                  )}
                </Typography.Text>
                {lookup?.call?.netCredits && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t("billing.pending.netCredits", {
                      credits: lookup.call.netCredits,
                    })}
                  </Typography.Text>
                )}
                {lookup?.text && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {lookup.text}
                  </Typography.Text>
                )}
                <Button
                  size="small"
                  loading={Boolean(lookup?.querying)}
                  onClick={() => void queryCall(item.callId)}
                >
                  {t("billing.pending.query")}
                </Button>
              </Space>
            );
          })}
        </Space>
      )}
    </Card>
  );

  const usageSection = (
    <Card
      size="small"
      title={t("billing.usage.title")}
      extra={
        nextCursor ? (
          <Button
            size="small"
            loading={usageLoading}
            onClick={() => void loadUsage(nextCursor)}
          >
            {t("billing.usage.loadMore")}
          </Button>
        ) : undefined
      }
    >
      {usageError && <Alert type="error" showIcon message={usageError} />}
      {usage.length === 0 ? (
        usageLoading ? (
          <Typography.Text type="secondary">
            {t("billing.loading")}
          </Typography.Text>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t("billing.usage.empty")}
          />
        )
      ) : (
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          {usage.map((item) => (
            <Space
              key={item.callId + ":" + item.createdAt}
              wrap
              size={6}
              align="center"
            >
              <Tag color={billingStatusColor(item.status)}>
                {t(billingStatusKey(item.status))}
              </Tag>
              <Typography.Text>{item.model}</Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("billing.ids", {
                  task: shortCallId(item.taskId),
                  call: shortCallId(item.callId),
                })}
              </Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("billing.usage.credits")}：{item.netCredits ?? "—"}
              </Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("billing.usage.tokens")}：{item.inputTokens ?? "—"} /{" "}
                {item.outputTokens ?? "—"}
              </Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {formatServerIsoDateTime(item.createdAt, timeZone)}
              </Typography.Text>
            </Space>
          ))}
        </Space>
      )}
    </Card>
  );

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={760}
      title={t("billing.title")}
    >
      {!bridge ? (
        <Alert type="warning" showIcon message={t("billing.unsupported")} />
      ) : (
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          {balanceError && (
            <Alert type="error" showIcon message={balanceError} />
          )}
          <Card
            size="small"
            title={t("billing.balance.title")}
            extra={
              <Button
                size="small"
                loading={balanceLoading}
                onClick={() => void loadBalance()}
              >
                {t("billing.refresh")}
              </Button>
            }
          >
            {balance ? (
              <Space direction="vertical" size={4} style={{ width: "100%" }}>
                <Space wrap size={16}>
                  <Typography.Text>
                    {t("billing.balance.wallet")}：
                    <Typography.Text strong>
                      {balance.balance.walletCredits ?? "—"}
                    </Typography.Text>
                  </Typography.Text>
                  <Typography.Text>
                    {t("billing.balance.appLimit")}：
                    <Typography.Text strong>
                      {balance.balance.appLimitRemaining ?? "—"}
                    </Typography.Text>
                  </Typography.Text>
                  <Typography.Text>
                    {t("billing.balance.available")}：
                    <Typography.Text strong>
                      {balance.balance.availableCredits ?? "—"}
                    </Typography.Text>
                  </Typography.Text>
                  <Typography.Text>
                    {t("billing.balance.held")}：
                    <Typography.Text strong>
                      {balance.balance.heldCredits ?? "—"}
                    </Typography.Text>
                  </Typography.Text>
                </Space>
                <Space wrap size={16}>
                  {balance.balance.gatewayAvailableCredits !== null && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t("billing.balance.gateway")}：
                      {balance.balance.gatewayAvailableCredits}
                    </Typography.Text>
                  )}
                  {balance.balance.shadowAvailableCredits !== null && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t("billing.balance.shadow")}：
                      {balance.balance.shadowAvailableCredits}
                    </Typography.Text>
                  )}
                  {balance.balance.status && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t("billing.balance.status")}：{balance.balance.status}
                    </Typography.Text>
                  )}
                  {balance.balance.asOf && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t("billing.balance.asOf")}：
                      {formatServerIsoDateTime(balance.balance.asOf, timeZone)}
                    </Typography.Text>
                  )}
                </Space>
                {balance.balance.reason && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t("billing.balance.reason")}：{balance.balance.reason}
                  </Typography.Text>
                )}
              </Space>
            ) : balanceLoading ? (
              <Typography.Text type="secondary">
                {t("billing.loading")}
              </Typography.Text>
            ) : null}
          </Card>
          {pendingSection}
          {usageSection}
        </Space>
      )}
    </Modal>
  );
}
