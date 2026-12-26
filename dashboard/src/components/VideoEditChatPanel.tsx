import { useState } from "react";
import { Alert, Button, Input, Space } from "antd";
import { SendOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";

import type { LocalRemakeEditPlan } from "../utils/desktopBridge";
import VideoEditChangeCard from "./VideoEditChangeCard";

const key = "videoBreakdown.localRemake.chat";

/**
 * The conversation that leads to a change card.
 *
 * The user says what they want in their own words; the shell proposes the
 * wording per shot; the user confirms before anything is written. Nothing
 * here reaches the model on its own — the shell decides what leaves the
 * machine.
 */
export default function VideoEditChatPanel({
  busy,
  plan,
  appliedVersion,
  onPlan,
  onApply,
}: {
  /** True while the shell is planning or rendering. */
  busy: boolean;
  /** The plan the shell produced, if any. */
  plan: LocalRemakeEditPlan | null;
  /** The version the applied changes landed in, once they did. */
  appliedVersion?: number;
  /** Ask the shell to plan the changes for a request. */
  onPlan: (intent: string) => void;
  /** Apply the planned changes and render them as a new version. */
  onApply: () => void;
}) {
  const { t } = useTranslation();
  const [intent, setIntent] = useState("");
  const [adjusting, setAdjusting] = useState(false);

  const send = () => {
    const text = intent.trim();
    if (!text || busy) return;
    setIntent("");
    setAdjusting(false);
    onPlan(text);
  };

  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      {plan ? (
        <VideoEditChangeCard
          plan={plan}
          busy={busy}
          applied={appliedVersion}
          onApply={onApply}
          onAdjust={() => setAdjusting(true)}
        />
      ) : null}

      {adjusting || !plan ? (
        <Space.Compact style={{ width: "100%" }}>
          <Input
            value={intent}
            onChange={(event) => setIntent(event.target.value)}
            onPressEnter={send}
            placeholder={t(`${key}.placeholder`)}
            disabled={busy}
          />
          <Button
            type="primary"
            icon={<SendOutlined />}
            loading={busy}
            disabled={!intent.trim()}
            onClick={send}
          >
            {t(`${key}.send`)}
          </Button>
        </Space.Compact>
      ) : null}

      <Alert
        type="info"
        showIcon
        message={t(`${key}.scope`)}
        description={t(`${key}.scopeHint`)}
      />
    </Space>
  );
}
