import { Button, Card, Empty, Space, Tag, Typography } from "antd";
import { useTranslation } from "react-i18next";

import type {
  CapsuleChangeCard,
  CapsuleChangeField,
  CapsuleChangeFieldName,
} from "../utils/desktopBridge";
import type { CapsuleEditDraft } from "./CapsuleEditDialog";

const key = "capsuleAgent.changeCard";

/** The field labels a card shows. */
const FIELD_LABELS: Record<CapsuleChangeFieldName, string> = {
  caption: "caption",
  dialogue: "dialogue",
  image_prompt: "imagePrompt",
  video: "video",
};

/**
 * The card a change is proposed on.
 *
 * It shows, per shot, what the wording says now and what it would say after.
 * The subtitle and the dialogue are told apart because they do not end up in
 * the same place: the subtitle is burned into the picture, the dialogue is
 * the wording of the voice track.
 *
 * A picture change is not a wording change. The studio keeps the frame, not
 * the prompt that produced it, so there is no earlier wording to strike
 * through — it reads as an addition, not a replacement.
 */
export default function CapsuleChangeCardList({
  cards,
  source,
  disabled,
  onAdopt,
}: {
  /** The planned cards, one per shot. */
  cards: CapsuleChangeCard[];
  /** Which planner produced them. */
  source?: "model" | "rules";
  /**
   * The studio is busy and cannot take another edit.
   *
   * An edit may spend money, so adoption is refused while the studio runs:
   * two edits in flight at once would hide which one is being paid for.
   */
  disabled?: boolean;
  /**
   * Adopt one card.
   *
   * Adoption is per card: the studio may spend money on the work a card
   * describes, so the user confirms each one before anything runs.
   */
  onAdopt: (draft: CapsuleEditDraft) => void;
}) {
  const { t } = useTranslation();

  if (!cards.length) {
    return (
      <Empty
        description={t(`${key}.noChange`)}
        image={Empty.PRESENTED_IMAGE_SIMPLE}
      />
    );
  }

  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      <Space wrap>
        <Tag color={source === "model" ? "blue" : "default"}>
          {source === "model" ? t(`${key}.model`) : t(`${key}.rules`)}
        </Tag>
        <Tag>{t(`${key}.shotCount`, { count: cards.length })}</Tag>
      </Space>
      {cards.map((card) => (
        <ShotCard
          key={card.shotId}
          card={card}
          disabled={disabled}
          onAdopt={onAdopt}
        />
      ))}
    </Space>
  );
}

/** One shot's card. */
function ShotCard({
  card,
  disabled,
  onAdopt,
}: {
  card: CapsuleChangeCard;
  disabled?: boolean;
  onAdopt: (draft: CapsuleEditDraft) => void;
}) {
  const { t } = useTranslation();
  const drafts = draftsFromCard(card);

  return (
    <Card size="small" title={card.shotLabel || card.shotId}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        {card.paid && (
          <Tag color="red">
            {t("capsuleAgent.paid", { provider: card.provider ?? "provider" })}
          </Tag>
        )}
        {card.rationale && (
          <Typography.Text type="secondary">{card.rationale}</Typography.Text>
        )}
        {displayChanges(card).map((change) => (
          <ChangeRow key={change.field} change={change} />
        ))}
        {drafts.map((draft) => (
          <Button
            key={`${draft.kind}:${draft.shot_id}`}
            type="primary"
            disabled={disabled}
            onClick={() => onAdopt(draft)}
          >
            {draft.kind === "image_region"
              ? t(`${key}.adoptPicture`)
              : draft.kind === "video"
              ? t(`${key}.adoptVideo`)
              : t(`${key}.adoptWording`)}
          </Button>
        ))}
      </Space>
    </Card>
  );
}

/**
 * One field's change.
 *
 * A picture change has no earlier wording to compare against, so it reads as
 * an addition. A wording change shows the old text struck through.
 */
function ChangeRow({ change }: { change: CapsuleChangeField }) {
  const { t } = useTranslation();
  const label = t(`${key}.${FIELD_LABELS[change.field]}`);

  if (change.field === "image_prompt" || change.field === "video") {
    return (
      <div>
        <Typography.Text strong>{label}</Typography.Text>
        <div style={{ marginTop: 2 }}>
          <Typography.Text>{change.after}</Typography.Text>
        </div>
      </div>
    );
  }

  return (
    <div>
      <Typography.Text strong>{label}</Typography.Text>
      <div style={{ marginTop: 4 }}>
        <Typography.Text type="secondary" delete>
          {change.before.trim() || t(`${key}.empty`)}
        </Typography.Text>
      </div>
      <div style={{ marginTop: 2 }}>
        <Typography.Text>
          {change.after.trim() || t(`${key}.empty`)}
        </Typography.Text>
      </div>
    </div>
  );
}

/**
 * The changes a card will actually write.
 *
 * The studio re-records the line and re-burns the subtitle from one proofread
 * text, so a card that changes the wording writes one text. The subtitle row
 * therefore shows that text: the card may not promise a wording the edit
 * cannot write.
 */
function displayChanges(card: CapsuleChangeCard): CapsuleChangeField[] {
  const dialogue = card.changes.find((change) => change.field === "dialogue");
  if (!dialogue) return card.changes;
  return card.changes.map((change) =>
    change.field === "caption" ? { ...change, after: dialogue.after } : change,
  );
}

/**
 * The language a line of wording is written in.
 *
 * The studio records what it is given, so the voice has to speak the line's
 * language. A card from an older desktop carries no language; the wording
 * still says which one it is.
 */
function detectLanguage(text: string): "en" | "zh" {
  return /[一-龥]/.test(text) ? "zh" : "en";
}

/**
 * The edit forms the card pre-fills.
 *
 * The studio runs one edit kind at a time, so a card that asks for both new
 * wording and a new picture needs one adoption per kind. The common card —
 * a wording change — produces exactly one.
 *
 * A wording change becomes a voice edit: the studio re-records the line and
 * re-burns the subtitle from the same proofread text, so the caption and the
 * dialogue of a shot change together.
 */
export function draftsFromCard(card: CapsuleChangeCard): CapsuleEditDraft[] {
  const drafts: CapsuleEditDraft[] = [];
  const dialogue = card.changes.find((change) => change.field === "dialogue");
  const caption = card.changes.find((change) => change.field === "caption");
  const picture = card.changes.find(
    (change) => change.field === "image_prompt",
  );
  const clip = card.changes.find((change) => change.field === "video");
  const wording = dialogue?.after ?? caption?.after;
  // A card that carries no wording — the local rules only locate the shot —
  // has nothing to write. Adopting it would empty the line.
  if (wording !== undefined && wording.trim()) {
    drafts.push({
      kind: "voice_captions",
      shot_id: card.shotId,
      // The studio refuses an edit that names no voice, and it records what
      // it is given: a Chinese line needs a Chinese voice. The card carries
      // the voice the edit would run with; the language is the fallback for
      // a card from an older desktop.
      voice_id: card.voiceId,
      language: card.language ?? detectLanguage(wording),
      dialogue: { [card.shotId]: wording },
    });
  }
  if (picture && picture.after.trim()) {
    drafts.push({
      kind: "image_region",
      shot_id: card.shotId,
      prompt: picture.after,
      rect: { x: 0, y: 0, width: 1, height: 1 },
    });
  }
  if (clip && clip.after.trim()) {
    drafts.push({
      kind: "video",
      shot_id: card.shotId,
      // The clip is regenerated from the shot's own still, so the picture
      // stays and only the motion changes.
      mode: "image",
      prompt: clip.after,
    });
  }
  return drafts;
}
