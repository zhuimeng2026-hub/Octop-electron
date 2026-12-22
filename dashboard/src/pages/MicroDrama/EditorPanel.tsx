import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Input,
  InputNumber,
  Row,
  Select,
  Space,
  Tag,
  Typography,
  message,
} from "antd";
import { useTranslation } from "react-i18next";
import type {
  DramaCharacter,
  DramaPolicyFact,
  DramaProject,
  DramaScene,
} from "../../utils/desktopBridge";
import type { DramaSpecTemplate } from "./types";
import { generateStoryFromQuestion } from "./story";
import { logClientEvent } from "../../utils/clientLog";
import { applyEditorSave } from "./workflow";
import {
  areFactsVerified,
  storyboardMissingFields,
  validateContract,
  validateFact,
  validatePolicyFacts,
} from "./validation";

const { Text } = Typography;

interface Props {
  project: DramaProject;
  template: DramaSpecTemplate;
  onChange: (next: DramaProject) => void;
}

export default function EditorPanel({ project, template, onChange }: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<DramaProject>(project);
  const [question, setQuestion] = useState(
    project.outline?.source_question ?? "",
  );
  const [reviewerName, setReviewerName] = useState("本地核验人");

  useEffect(() => {
    setDraft(project);
    setQuestion(project.outline?.source_question ?? "");
  }, [project]);

  const facts = draft.policy_facts ?? [];
  const characters = draft.characters;
  const scenes = draft.scenes;
  const dirty = JSON.stringify(draft) !== JSON.stringify(project);
  const factsVerified = useMemo(() => areFactsVerified(draft), [draft]);
  const contractIssue = useMemo(() => validateContract(draft), [draft]);
  const factIssue = useMemo(() => validatePolicyFacts(draft), [draft]);
  const missingFields = useMemo(() => storyboardMissingFields(draft), [draft]);
  const totalDuration = scenes.reduce(
    (sum, scene) => sum + (Number(scene.duration_sec) || 0),
    0,
  );

  const saveDraft = () => {
    const next = applyEditorSave(project, draft);
    setDraft(next);
    onChange(next);
    logClientEvent({
      scope: "micro-drama",
      step: "editor.saved",
      data: {
        project_id: next.project_id,
        episode_id: next.episode_id,
        revision: next.revision,
        status: next.status,
        contract_issue: contractIssue?.code ?? "none",
      },
    });
    message.success(t("microDrama.editor.saved"));
  };

  const patchCharacter = (index: number, partial: Partial<DramaCharacter>) =>
    setDraft((prev) => ({
      ...prev,
      characters: prev.characters.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...partial } : item,
      ),
    }));

  const patchLock = (
    index: number,
    key: "reference_image" | "costume" | "voice_id",
    checked: boolean,
  ) => {
    const current = draft.characters[index];
    patchCharacter(index, {
      locked: { ...(current.locked ?? {}), [key]: checked },
    });
  };

  const patchFacts = (nextFacts: DramaPolicyFact[]) =>
    setDraft((prev) => ({ ...prev, policy_facts: nextFacts }));

  const patchFact = (index: number, partial: Partial<DramaPolicyFact>) =>
    patchFacts(
      facts.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...partial } : item,
      ),
    );

  const addFact = () =>
    patchFacts([
      ...facts,
      {
        id: `f${Date.now().toString(36)}`,
        assertion: "",
        source_url: "",
        source_fingerprint: "",
        quote: "",
        scope: "",
        effective_date: "",
        status: "unverified",
      },
    ]);

  const verifyFact = (index: number) => {
    const fact = facts[index];
    const candidate: DramaPolicyFact = {
      ...fact,
      status: "verified",
      verified_by:
        fact.verified_by?.trim() || reviewerName.trim() || "local-reviewer",
      verified_at: new Date().toISOString(),
    };
    const issue = validateFact(candidate);
    if (issue) {
      logClientEvent({
        scope: "micro-drama",
        step: "editor.fact_verify_rejected",
        level: "error",
        detail: `${issue.code}: ${issue.message}`,
        data: {
          project_id: project.project_id,
          fact_id: fact.id,
        },
      });
      message.error(`${issue.code}: ${issue.message}`);
      return;
    }
    patchFact(index, candidate);
    logClientEvent({
      scope: "micro-drama",
      step: "editor.fact_verified",
      data: {
        project_id: project.project_id,
        fact_id: fact.id,
      },
    });
    message.success(t("microDrama.editor.verified"));
  };

  const patchScene = (index: number, partial: Partial<DramaScene>) =>
    setDraft((prev) => ({
      ...prev,
      scenes: prev.scenes.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...partial } : item,
      ),
    }));

  const patchDialogue = (
    sceneIndex: number,
    lineIndex: number,
    partial: Partial<DramaScene["dialogue"][number]>,
  ) => {
    const scene = scenes[sceneIndex];
    patchScene(sceneIndex, {
      dialogue: scene.dialogue.map((line, index) =>
        index === lineIndex ? { ...line, ...partial } : line,
      ),
    });
  };

  const generate = () => {
    const result = generateStoryFromQuestion(
      question,
      facts,
      characters,
      template,
    );
    const baseNext: DramaProject = {
      ...draft,
      outline: result.outline,
      scenes: result.scenes,
    };
    setDraft(applyEditorSave(project, baseNext));
    logClientEvent({
      scope: "micro-drama",
      step: "editor.generated",
      data: {
        project_id: project.project_id,
        episode_id: project.episode_id,
        scenes: result.scenes.length,
      },
    });
    message.success(t("microDrama.editor.generated"));
  };

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Space wrap>
        <Button type="primary" onClick={saveDraft} disabled={!dirty}>
          {t("microDrama.editor.save")}
        </Button>
        <Tag color={dirty ? "orange" : "green"}>
          {dirty
            ? t("microDrama.editor.unsaved")
            : t("microDrama.editor.savedState")}
        </Tag>
        <Tag color={factsVerified ? "green" : "orange"}>
          {t(`microDrama.status.${draft.status}`)}
        </Tag>
        <Text type="secondary">
          {t("microDrama.editor.revision", { revision: draft.revision })}
        </Text>
      </Space>

      {contractIssue ? (
        <Alert
          type="error"
          showIcon
          message={t("microDrama.editor.contractInvalid", {
            message: `${contractIssue.code}: ${contractIssue.message}`,
          })}
        />
      ) : null}
      {factIssue ? (
        <Alert
          type="warning"
          showIcon
          message={t("microDrama.editor.factsPending", {
            message: `${factIssue.code}: ${factIssue.message}`,
          })}
        />
      ) : null}
      {missingFields.length > 0 ? (
        <Alert
          type="info"
          showIcon
          message={t("microDrama.editor.storyboardMissing", {
            fields: missingFields.join(", "),
          })}
        />
      ) : null}

      <Card title={t("microDrama.editor.generateTitle")}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Text type="secondary">{t("microDrama.editor.generateHint")}</Text>
          <Text>{t("microDrama.editor.questionLabel")}</Text>
          <Input.TextArea
            rows={2}
            value={question}
            placeholder={t("microDrama.editor.questionPlaceholder")}
            onChange={(event) => setQuestion(event.target.value)}
          />
          <Button type="primary" onClick={generate}>
            {t("microDrama.editor.generate")}
          </Button>
          {draft.outline ? (
            <Space direction="vertical" size={4} style={{ width: "100%" }}>
              <Text strong>{t("microDrama.editor.outlineTitle")}</Text>
              <Text>
                {t("microDrama.editor.sourceQuestion")}：
                {draft.outline.source_question}
              </Text>
              <Text>
                {t("microDrama.editor.logline")}：{draft.outline.logline}
              </Text>
              <Text>
                {t("microDrama.editor.beats")}：{" "}
                {draft.outline.beats.join(" / ")}
              </Text>
            </Space>
          ) : null}
        </Space>
      </Card>

      <Card
        title={t("microDrama.editor.factsTitle")}
        extra={
          <Button size="small" onClick={addFact}>
            {t("microDrama.editor.addFact")}
          </Button>
        }
      >
        <Space direction="vertical" style={{ width: "100%" }}>
          <Text type="secondary">{t("microDrama.editor.factsHint")}</Text>
          <Space>
            <Text>{t("microDrama.editor.reviewerName")}</Text>
            <Input
              style={{ width: 200 }}
              value={reviewerName}
              onChange={(event) => setReviewerName(event.target.value)}
            />
          </Space>
          {facts.map((fact, index) => (
            <Card
              key={fact.id}
              size="small"
              title={`${fact.id} · ${t(
                `microDrama.editor.factStatus.${fact.status}`,
              )}`}
              extra={
                <Space>
                  <Tag color={fact.status === "verified" ? "green" : "orange"}>
                    {fact.status}
                  </Tag>
                  {facts.length > 1 ? (
                    <Button
                      size="small"
                      danger
                      onClick={() =>
                        patchFacts(
                          facts.filter((_, itemIndex) => itemIndex !== index),
                        )
                      }
                    >
                      {t("microDrama.editor.remove")}
                    </Button>
                  ) : null}
                </Space>
              }
            >
              <Row gutter={[12, 8]}>
                <Col xs={24} md={12}>
                  <Text>{t("microDrama.editor.assertion")}</Text>
                  <Input.TextArea
                    rows={2}
                    value={fact.assertion}
                    onChange={(event) =>
                      patchFact(index, { assertion: event.target.value })
                    }
                  />
                </Col>
                <Col xs={24} md={12}>
                  <Text>{t("microDrama.editor.quote")}</Text>
                  <Input.TextArea
                    rows={2}
                    value={fact.quote}
                    onChange={(event) =>
                      patchFact(index, { quote: event.target.value })
                    }
                  />
                </Col>
                <Col xs={24} md={12}>
                  <Text>{t("microDrama.editor.sourceUrl")}</Text>
                  <Input
                    value={fact.source_url ?? ""}
                    onChange={(event) =>
                      patchFact(index, { source_url: event.target.value })
                    }
                  />
                </Col>
                <Col xs={24} md={12}>
                  <Text>{t("microDrama.editor.sourceFingerprint")}</Text>
                  <Input
                    value={fact.source_fingerprint ?? ""}
                    onChange={(event) =>
                      patchFact(index, {
                        source_fingerprint: event.target.value,
                      })
                    }
                  />
                </Col>
                <Col xs={12} md={6}>
                  <Text>{t("microDrama.editor.scope")}</Text>
                  <Input
                    value={fact.scope}
                    onChange={(event) =>
                      patchFact(index, { scope: event.target.value })
                    }
                  />
                </Col>
                <Col xs={12} md={6}>
                  <Text>{t("microDrama.editor.effectiveDate")}</Text>
                  <Input
                    value={fact.effective_date}
                    onChange={(event) =>
                      patchFact(index, { effective_date: event.target.value })
                    }
                  />
                </Col>
                <Col xs={12} md={6}>
                  <Text>{t("microDrama.editor.verifiedBy")}</Text>
                  <Input
                    value={fact.verified_by ?? ""}
                    onChange={(event) =>
                      patchFact(index, { verified_by: event.target.value })
                    }
                  />
                </Col>
                <Col xs={12} md={6}>
                  <Text>{t("microDrama.editor.verifiedAt")}</Text>
                  <Input value={fact.verified_at ?? ""} disabled />
                </Col>
                <Col span={24}>
                  <Space>
                    <Button
                      size="small"
                      type="primary"
                      onClick={() => verifyFact(index)}
                    >
                      {t("microDrama.editor.verify")}
                    </Button>
                    <Button
                      size="small"
                      onClick={() =>
                        patchFact(index, {
                          status: "unverified",
                          verified_by: undefined,
                          verified_at: undefined,
                        })
                      }
                    >
                      {t("microDrama.editor.resetUnverified")}
                    </Button>
                  </Space>
                </Col>
              </Row>
            </Card>
          ))}
        </Space>
      </Card>

      <Card
        title={t("microDrama.editor.charactersTitle")}
        extra={
          <Button
            size="small"
            onClick={() =>
              setDraft((prev) => ({
                ...prev,
                characters: [
                  ...prev.characters,
                  {
                    id: `c${prev.characters.length + 1}`,
                    name: "",
                    voice_id: "",
                    reference_image: "",
                    costume: "",
                    locked: {
                      reference_image: false,
                      costume: false,
                      voice_id: false,
                    },
                  },
                ],
              }))
            }
          >
            {t("microDrama.editor.addCharacter")}
          </Button>
        }
      >
        <Space direction="vertical" style={{ width: "100%" }}>
          <Text type="secondary">{t("microDrama.editor.charactersHint")}</Text>
          {characters.map((character, index) => (
            <Card key={character.id} size="small" title={character.id}>
              <Row gutter={[12, 8]}>
                <Col xs={12} md={6}>
                  <Text>{t("microDrama.editor.characterName")}</Text>
                  <Input
                    value={character.name}
                    onChange={(event) =>
                      patchCharacter(index, { name: event.target.value })
                    }
                  />
                </Col>
                <Col xs={12} md={6}>
                  <Text>{t("microDrama.editor.voiceId")}</Text>
                  <Space style={{ width: "100%" }}>
                    <Input
                      value={character.voice_id}
                      onChange={(event) =>
                        patchCharacter(index, { voice_id: event.target.value })
                      }
                    />
                    <Button
                      size="small"
                      onClick={() =>
                        message.info(
                          t("microDrama.editor.voicePreviewMock", {
                            voiceId: character.voice_id || "-",
                          }),
                        )
                      }
                    >
                      {t("microDrama.editor.previewVoice")}
                    </Button>
                  </Space>
                </Col>
                <Col xs={24} md={6}>
                  <Text>{t("microDrama.editor.referenceImage")}</Text>
                  <Input
                    value={character.reference_image ?? ""}
                    onChange={(event) =>
                      patchCharacter(index, {
                        reference_image: event.target.value,
                      })
                    }
                  />
                </Col>
                <Col xs={24} md={6}>
                  <Text>{t("microDrama.editor.costume")}</Text>
                  <Input
                    value={character.costume ?? ""}
                    onChange={(event) =>
                      patchCharacter(index, { costume: event.target.value })
                    }
                  />
                </Col>
                <Col span={24}>
                  <Space wrap>
                    <Checkbox
                      checked={Boolean(character.locked?.reference_image)}
                      onChange={(event) =>
                        patchLock(
                          index,
                          "reference_image",
                          event.target.checked,
                        )
                      }
                    >
                      {t("microDrama.editor.lockReferenceImage")}
                    </Checkbox>
                    <Checkbox
                      checked={Boolean(character.locked?.costume)}
                      onChange={(event) =>
                        patchLock(index, "costume", event.target.checked)
                      }
                    >
                      {t("microDrama.editor.lockCostume")}
                    </Checkbox>
                    <Checkbox
                      checked={Boolean(character.locked?.voice_id)}
                      onChange={(event) =>
                        patchLock(index, "voice_id", event.target.checked)
                      }
                    >
                      {t("microDrama.editor.lockVoice")}
                    </Checkbox>
                  </Space>
                </Col>
              </Row>
            </Card>
          ))}
        </Space>
      </Card>

      <Card
        title={t("microDrama.editor.scenesTitle")}
        extra={
          <Tag
            color={
              Math.abs(totalDuration - draft.duration_sec) > 1e-6
                ? "red"
                : "green"
            }
          >
            {t("microDrama.editor.totalDuration", {
              total: totalDuration,
              expected: draft.duration_sec,
            })}
          </Tag>
        }
      >
        <Space direction="vertical" style={{ width: "100%" }}>
          <Text type="secondary">{t("microDrama.editor.scenesHint")}</Text>
          {Math.abs(totalDuration - draft.duration_sec) > 1e-6 ? (
            <Alert
              type="error"
              showIcon
              message={t("microDrama.editor.durationMismatch", {
                total: totalDuration,
                expected: draft.duration_sec,
              })}
            />
          ) : null}
          {scenes.map((scene, sceneIndex) => (
            <Card
              key={scene.id}
              size="small"
              title={t("microDrama.editor.sceneLabel", { id: scene.id })}
            >
              <Row gutter={[12, 8]}>
                <Col xs={12} md={4}>
                  <Text>{t("microDrama.editor.duration")}</Text>
                  <InputNumber
                    style={{ width: "100%" }}
                    min={0.1}
                    value={scene.duration_sec}
                    onChange={(value) =>
                      patchScene(sceneIndex, {
                        duration_sec: Number(value) || 0,
                      })
                    }
                  />
                </Col>
                <Col xs={12} md={5}>
                  <Text>{t("microDrama.editor.location")}</Text>
                  <Input
                    value={scene.location}
                    onChange={(event) =>
                      patchScene(sceneIndex, { location: event.target.value })
                    }
                  />
                </Col>
                <Col xs={24} md={5}>
                  <Text>{t("microDrama.editor.action")}</Text>
                  <Input
                    value={scene.action ?? ""}
                    onChange={(event) =>
                      patchScene(sceneIndex, { action: event.target.value })
                    }
                  />
                </Col>
                <Col xs={12} md={5}>
                  <Text>{t("microDrama.editor.camera")}</Text>
                  <Input
                    value={scene.camera ?? ""}
                    onChange={(event) =>
                      patchScene(sceneIndex, { camera: event.target.value })
                    }
                  />
                </Col>
                <Col xs={12} md={5}>
                  <Text>{t("microDrama.editor.subtitle")}</Text>
                  <Input
                    value={scene.subtitle ?? ""}
                    onChange={(event) =>
                      patchScene(sceneIndex, { subtitle: event.target.value })
                    }
                  />
                </Col>
              </Row>
              <Space
                direction="vertical"
                size={4}
                style={{ width: "100%", marginTop: 8 }}
              >
                <Text strong>{t("microDrama.editor.dialogue")}</Text>
                {scene.dialogue.map((line, lineIndex) => (
                  <Row gutter={8} key={`${scene.id}-${lineIndex}`}>
                    <Col xs={8} md={5}>
                      <Select
                        style={{ width: "100%" }}
                        value={line.character_id}
                        options={characters.map((character) => ({
                          value: character.id,
                          label: `${character.name || character.id}`,
                        }))}
                        onChange={(value) =>
                          patchDialogue(sceneIndex, lineIndex, {
                            character_id: value,
                          })
                        }
                      />
                    </Col>
                    <Col xs={16} md={19}>
                      <Input
                        value={line.text}
                        placeholder={t("microDrama.editor.lineText")}
                        onChange={(event) =>
                          patchDialogue(sceneIndex, lineIndex, {
                            text: event.target.value,
                          })
                        }
                      />
                    </Col>
                  </Row>
                ))}
              </Space>
            </Card>
          ))}
        </Space>
      </Card>
    </Space>
  );
}
