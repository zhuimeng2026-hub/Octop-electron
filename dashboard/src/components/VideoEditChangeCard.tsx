import { Alert, Button, Card, Space, Tag, Typography } from "antd";
import { useTranslation } from "react-i18next";

import type {
  LocalRemakeEditChange,
  LocalRemakeEditPlan,
} from "../utils/desktopBridge";

const key = "videoBreakdown.localRemake.changeCard";

/**
 * The card a change is proposed on.
 *
 * It shows, per shot, what the wording says now and what it would say
 * after. Nothing is applied until the user presses the button, so a plan can
 * be read and then revised.
 */
export default function VideoEditChangeCard({
  plan,
  busy,
  applied,
  onApply,
  onAdjust,
}: {
  plan: LocalRemakeEditPlan;
  /** True while the changes are being applied and rendered. */
  busy: boolean;
  /** The version the applied changes landed in, once they did. */
  applied?: number;
  /** Apply the changes and render them as a new version. */
  onApply: () => void;
  /** Keep adjusting: the user wants to say more before anything is applied. */
  onAdjust: () => void;
}) {
  const { t } = useTranslation();

  if (!plan.ok && !plan.changes.length) {
    return (
      <Alert
        type="warning"
        showIcon
        message={t(`${key}.noChange`)}
        description={plan.issues.join("；") || undefined}
      />
    );
  }

  return (
    <Card
      size="small"
      title={
        <Space size={8} wrap>
          <span>{t(`${key}.title`)}</span>
          <Tag color={plan.source === "model" ? "blue" : "default"}>
            {plan.source === "model" ? t(`${key}.model`) : t(`${key}.rules`)}
          </Tag>
          <Tag>{t(`${key}.shotCount`, { count: plan.changes.length })}</Tag>
        </Space>
      }
      extra={
        applied !== undefined ? (
          <Tag color="green">{t(`${key}.applied`, { version: applied })}</Tag>
        ) : null
      }
    >
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        {plan.issues.map((issue) => (
          <Alert key={issue} type="info" showIcon message={issue} />
        ))}
        {plan.changes.map((change) => (
          <ShotChange key={change.shotId} change={change} />
        ))}
        <Space>
          <Button type="primary" loading={busy} onClick={onApply}>
            {t(`${key}.applyAndRender`)}
          </Button>
          <Button disabled={busy} onClick={onAdjust}>
            {t(`${key}.adjust`)}
          </Button>
        </Space>
      </Space>
    </Card>
  );
}

/**
 * One shot's wording, before and after.
 *
 * The subtitle and the dialogue are told apart because they do not end up in
 * the same place: the subtitle is burned into the picture, the dialogue is
 * the wording of the voice track.
 */
function ShotChange({ change }: { change: LocalRemakeEditChange }) {
  const { t } = useTranslation();
  const captionChanged = change.captionBefore !== change.captionAfter;
  const dialogueChanged = change.dialogueBefore !== change.dialogueAfter;

  return (
    <Card size="small" title={t(`${key}.shot`, { id: change.shotId })}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        {change.rationale ? (
          <Typography.Text type="secondary">{change.rationale}</Typography.Text>
        ) : null}
        {captionChanged ? (
          <Wording
            label={t(`${key}.caption`)}
            before={change.captionBefore}
            after={change.captionAfter}
          />
        ) : null}
        {dialogueChanged ? (
          <Wording
            label={t(`${key}.dialogue`)}
            before={change.dialogueBefore}
            after={change.dialogueAfter}
          />
        ) : null}
        {!captionChanged && !dialogueChanged ? (
          <Typography.Text type="secondary">
            {t(`${key}.noWording`)}
          </Typography.Text>
        ) : null}
      </Space>
    </Card>
  );
}

/**
 * The wording, before and after.
 *
 * An empty "before" means the shot had no wording of this kind yet, which is
 * shown as such rather than as an empty box.
 */
function Wording({
  label,
  before,
  after,
}: {
  label: string;
  before: string;
  after: string;
}) {
  const { t } = useTranslation();
  return (
    <div>
      <Typography.Text strong>{label}</Typography.Text>
      <div style={{ marginTop: 4 }}>
        <Typography.Text type="secondary" delete>
          {before.trim() || t(`${key}.empty`)}
        </Typography.Text>
      </div>
      <div style={{ marginTop: 2 }}>
        <Typography.Text>{after.trim() || t(`${key}.empty`)}</Typography.Text>
      </div>
    </div>
  );
}
