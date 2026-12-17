import { useCallback, useEffect, useMemo, useState } from "react";
import type React from "react";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import { useTranslation } from "react-i18next";
import {
  getDesktopBridge,
  type CapsuleEdit,
  type CapsuleEditRequest,
} from "../utils/desktopBridge";
import CapsuleAgentPanel from "./CapsuleAgentPanel";
import CapsulePreviewStage, {
  type CapsulePreviewMedia,
  type CapsulePreviewState,
} from "./CapsulePreviewStage";

/** Structured fields a CapsuleAgentPanel hands over for pre-filling. */
export type CapsuleEditDraft = {
  kind?: "image_region" | "video" | "voice" | "voice_captions";
  shot_id?: string;
  prompt?: string;
  rect?: { x: number; y: number; width: number; height: number };
  voice_id?: string;
  language?: "en" | "zh";
  dialogue?: Record<string, string>;
  /**
   * How a clip is started: from the shot's own still ("image") or from the
   * prompt alone ("text"). The Agent proposes one, so it has to survive the
   * trip into the studio.
   */
  mode?: "image" | "text";
};

type Props = {
  appId: string;
  workspaceDir: string;
  onClose: () => void;
  /** Optional Agent proposal; applied once after the project snapshot loads. */
  initialDraft?: CapsuleEditDraft;
};
type Shot = {
  id: string;
  start_ms: number;
  end_ms: number;
  label?: string;
  image_asset?: string;
};
type Asset = { id: string; kind: string; path: string; playback_url?: string };
type Project = {
  revision: string;
  duration_ms: number;
  shots: Shot[];
  dialogue?: { id: string; start_ms: number; end_ms: number; text: string }[];
  captions?: { id: string; start_ms: number; end_ms: number; text: string }[];
  assets?: Asset[];
  capabilities?: Record<string, { enabled: boolean; reason?: string }>;
};
type Candidate = {
  id: string;
  shotId: string;
  kind: string;
  state: string;
  assets?: Asset[];
};

/**
 * The video edit the studio receives.
 *
 * The studio starts a clip either from the shot's own still ("image") or from
 * the prompt alone ("text"), and it can start from a confirmed still
 * candidate instead of the source frame. The Agent proposes which one it
 * meant, so the mode has to survive the trip into the studio.
 */
export function buildVideoEdit(args: {
  shotId: string;
  prompt: string;
  mode: "image" | "text";
  imagePreviewId?: string;
}): CapsuleEdit {
  return {
    kind: "video",
    shot_id: args.shotId,
    mode: args.mode,
    prompt: args.prompt,
    ...(args.mode === "image" && args.imagePreviewId
      ? { image_preview_id: args.imagePreviewId }
      : {}),
  };
}
const keyFor = (app: string, workspace: string) =>
  `octop:capsule-edit:${app}:${workspace}`;

/**
 * The request id one render runs under.
 *
 * The studio reuses the material and the version when the same revision and
 * the same confirmed candidates arrive under the same request id, so a retry
 * after a failed render must not start a new one. The id is therefore derived
 * from what is rendered rather than drawn at random.
 */
export function renderRequestId(
  revision: string,
  previewIds: string[],
): string {
  const key = `${revision}|${[...previewIds].sort().join(",")}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const hex = hash.toString(16).padStart(8, "0").repeat(4);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

/**
 * The candidates that may not be rendered together.
 *
 * The two whole-video voice modes cannot live in one version: one re-records
 * the narration, the other re-records it and re-burns the subtitles. Picking
 * one drops the other for that shot.
 */
export function exclusiveSelection(
  selected: string[],
  candidates: Candidate[],
  kind: string,
  shotId: string,
): string[] {
  if (kind !== "voice" && kind !== "voice_captions") return selected;
  const rival = kind === "voice" ? "voice_captions" : "voice";
  const rivals = new Set(
    candidates
      .filter(
        (candidate) => candidate.kind === rival && candidate.shotId === shotId,
      )
      .map((candidate) => candidate.id),
  );
  return selected.filter((id) => !rivals.has(id));
}

/**
 * The lines whose new wording no longer fits their slot.
 *
 * The studio keeps the time slots, so a line that grew past its slot either
 * gets cut off or shifts the rest of the timeline. The user is told which
 * line, and how much too long it is, before anything is generated.
 */
export function durationWarnings(
  lines: { id: string; start_ms: number; end_ms: number; text: string }[],
  draft: Record<string, string>,
  charsPerSecond = 5,
): { id: string; neededMs: number; slotMs: number }[] {
  const warnings: { id: string; neededMs: number; slotMs: number }[] = [];
  for (const line of lines) {
    const text = (draft[line.id] ?? line.text).trim();
    if (!text) continue;
    const slotMs = Math.max(0, line.end_ms - line.start_ms);
    const neededMs = (text.length / charsPerSecond) * 1000;
    if (neededMs > slotMs) warnings.push({ id: line.id, neededMs, slotMs });
  }
  return warnings;
}
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

export default function CapsuleEditDialog({
  appId,
  workspaceDir,
  onClose,
  initialDraft,
}: Props) {
  const { t } = useTranslation();
  const bridge = getDesktopBridge()?.externalApps;
  const call = bridge?.capsuleEdit;
  // Older desktop shells have no read-only plan channel; keep the form path for them.
  const planAvailable = Boolean(bridge?.capsuleAgentPlan);
  const [project, setProject] = useState<Project | null>(null);
  const [shotId, setShotId] = useState("");
  const [kind, setKind] = useState("image_region");
  const [prompt, setPrompt] = useState("");
  const [rect, setRect] = useState({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 });
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState<Asset | null>(null);
  // The main preview: which of the four things is on screen, and whether it
  // is open full screen.
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewState, setPreviewState] =
    useState<CapsulePreviewState>("keyframe");
  const [loaded, setLoaded] = useState(false);
  const [language, setLanguage] = useState<"en" | "zh">("en");
  const [voiceId, setVoiceId] = useState("");
  // A clip starts from the shot's own still ("image") or from the prompt
  // alone ("text"). The Agent may ask for either.
  const [mode, setMode] = useState<"image" | "text">("text");
  const [dialogueDraft, setDialogueDraft] = useState<Record<string, string>>(
    {},
  );
  const [referencePath, setReferencePath] = useState("");
  // A burned-in subtitle cannot be replaced in place: it has to be erased
  // from the picture first, over the region it occupies.
  const [burnedIn, setBurnedIn] = useState(false);
  const [eraseRect, setEraseRect] = useState({
    x: 0,
    y: 0.8,
    width: 1,
    height: 0.2,
  });
  // The editing page starts with the read-only Agent planner; the form-based
  // workspace only appears after a proposal is adopted.
  const [adoptedDraft, setAdoptedDraft] = useState<CapsuleEditDraft | null>(
    initialDraft ?? null,
  );

  const applyDraft = useCallback((draft: CapsuleEditDraft, shots?: Shot[]) => {
    if (draft.kind) setKind(draft.kind);
    if (draft.shot_id && shots?.some((s) => s.id === draft.shot_id))
      setShotId(draft.shot_id);
    if (draft.prompt !== undefined) setPrompt(draft.prompt);
    if (draft.rect) setRect(draft.rect);
    if (draft.language) setLanguage(draft.language);
    if (draft.voice_id) setVoiceId(draft.voice_id);
    if (draft.mode) setMode(draft.mode);
    if (draft.dialogue) setDialogueDraft(draft.dialogue);
  }, []);

  const invoke = useCallback(
    async (request: CapsuleEditRequest) => {
      if (!call) throw new Error("unavailable");
      const response = await call(appId, workspaceDir, request);
      if (!response.ok)
        throw new Error(response.issues?.join("; ") || response.status);
      return record(response.data);
    },
    [appId, call, workspaceDir],
  );

  const reload = useCallback(async () => {
    const data = await invoke({ action: "read" });
    const next = data as unknown as Project;
    setProject(next);
    setShotId((current) =>
      next.shots?.some((s) => s.id === current)
        ? current
        : next.shots?.[0]?.id ?? "",
    );
    try {
      const saved = JSON.parse(
        localStorage.getItem(keyFor(appId, workspaceDir)) || "{}",
      );
      // Candidates belong to a revision: the studio only accepts the ones
      // that belong to the revision being rendered, so a stale set is dropped
      // instead of restored and then refused.
      const sameRevision = saved.revision === next.revision;
      setCandidates(
        sameRevision && Array.isArray(saved.candidates) ? saved.candidates : [],
      );
      setSelected(
        sameRevision && Array.isArray(saved.selected) ? saved.selected : [],
      );
    } catch {
      setCandidates([]);
      setSelected([]);
    }
    if (initialDraft) applyDraft(initialDraft, next.shots);
    setLoaded(true);
  }, [appId, applyDraft, initialDraft, invoke, workspaceDir]);

  useEffect(() => {
    void reload().catch((e) => setError(String(e)));
  }, [reload]);
  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(
        keyFor(appId, workspaceDir),
        JSON.stringify({
          revision: project?.revision ?? "",
          candidates,
          selected,
        }),
      );
    } catch {
      /* state remains available for this session */
    }
  }, [appId, candidates, loaded, project?.revision, selected, workspaceDir]);

  const submit = async () => {
    if (!project || !shotId || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const requestId = crypto.randomUUID();
      const edit: Record<string, unknown> =
        kind === "image_region"
          ? {
              kind,
              shot_id: shotId,
              prompt,
              rect,
              ...(referencePath ? { reference_path: referencePath } : {}),
            }
          : kind === "video"
          ? buildVideoEdit({
              shotId,
              prompt,
              mode,
              imagePreviewId: imageCandidate?.id,
            })
          : {
              kind,
              language,
              voice_id: voiceId,
              dialogue: (project.dialogue || []).map((d) => ({
                id: d.id,
                text: dialogueDraft[d.id] ?? d.text,
              })),
              // A burned-in subtitle is erased from the picture over the
              // region it occupies; the studio refuses the edit without it.
              ...(kind === "voice_captions" && burnedIn
                ? { burned_in: true, erase_rect: eraseRect }
                : {}),
            };
      const data = await invoke({
        action: "preview",
        revision: project.revision,
        request_id: requestId,
        edit: edit as CapsuleEdit,
      });
      let candidate: Candidate;
      if (typeof data.job_id === "string") {
        let status = "queued",
          final: Record<string, unknown> = data;
        while (status === "queued" || status === "running") {
          await new Promise((resolve) => window.setTimeout(resolve, 900));
          final = await invoke({ action: "status", job_id: data.job_id });
          status = String(final.state || final.status || "failed");
        }
        if (status !== "ready") throw new Error(status);
        candidate = {
          id: String(final.preview_id || data.job_id),
          shotId,
          kind,
          state: "ready",
          assets: Array.isArray(final.assets) ? (final.assets as Asset[]) : [],
        };
      } else {
        candidate = {
          id: String(data.preview_id || requestId),
          shotId,
          kind,
          state: "ready",
          assets: Array.isArray(data.assets) ? (data.assets as Asset[]) : [],
        };
      }
      setCandidates((current) => [
        ...current.filter((c) => c.id !== candidate.id),
        candidate,
      ]);
      setNotice("previewReady");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const render = async () => {
    if (!project || !selected.length || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await invoke({
        action: "render",
        revision: project.revision,
        // The same revision and the same candidates run under the same
        // request, so a retry after a failure reuses the version instead of
        // generating it a second time.
        request_id: renderRequestId(project.revision, selected),
        preview_ids: selected,
      });
      const assets = Array.isArray(data.assets) ? (data.assets as Asset[]) : [];
      setResult(
        assets.find((a) => a.kind === "video" && a.playback_url) || null,
      );
      setNotice("rendered");
      await reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const selectedShot = project?.shots.find((s) => s.id === shotId);
  // The confirmed still of this shot, when there is one: a clip may start
  // from that still instead of the source frame.
  const imageCandidate = candidates.find(
    (c) =>
      c.shotId === shotId && c.kind === "image_region" && c.state === "ready",
  );
  const previewImage = selectedShot?.image_asset
    ? project?.assets?.find((a) => a.id === selectedShot.image_asset)
    : undefined;
  // The four things the main preview can show: the source material, the
  // selected shot's keyframe, the generated candidates and the rendered cut.
  // They are told apart on purpose — a candidate must never look like the
  // original.
  const previewSource = useMemo<CapsulePreviewMedia | undefined>(() => {
    const clip = project?.assets?.find(
      (asset) => asset.kind === "video" && asset.playback_url,
    );
    return clip?.playback_url
      ? {
          kind: "video",
          url: clip.playback_url,
          label: t("capsuleEdit.previewSource", "原片"),
        }
      : undefined;
  }, [project, t]);
  const previewKeyframe = useMemo<CapsulePreviewMedia | undefined>(() => {
    if (!previewImage?.playback_url) return undefined;
    return {
      kind: "image",
      url: previewImage.playback_url,
      label: t("capsuleEdit.previewKeyframe", "关键帧"),
    };
  }, [previewImage, t]);
  const previewCandidates = useMemo<CapsulePreviewMedia[]>(
    () =>
      candidates
        .filter((candidate) => candidate.shotId === shotId)
        .flatMap((candidate) =>
          (candidate.assets ?? [])
            .filter((asset) => asset.playback_url)
            .map((asset) => ({
              kind: (asset.kind === "video" ? "video" : "image") as
                | "video"
                | "image",
              url: asset.playback_url as string,
              label: candidate.kind,
            })),
        ),
    [candidates, shotId],
  );
  const previewResult = useMemo<CapsulePreviewMedia | undefined>(() => {
    if (!result?.playback_url) return undefined;
    return {
      kind: "video",
      url: result.playback_url,
      label: t("capsuleEdit.previewResult", "成片"),
    };
  }, [result, t]);
  const voices = (
    (
      project as
        | (Project & {
            voices?: { id: string; label: string; language: string }[];
          })
        | null
    )?.voices ?? []
  ).filter((v) => v.language === language);
  // The studio keeps the time slots, so a line that grew past its slot has
  // to be told about before anything is generated.
  const overTime = useMemo(
    () => durationWarnings(project?.dialogue ?? [], dialogueDraft),
    [dialogueDraft, project?.dialogue],
  );
  const agentStage = !adoptedDraft && planAvailable;
  return (
    <>
      <Modal
        open
        width={agentStage ? 720 : 1040}
        title={
          agentStage
            ? t("capsuleAgent.title", "Agent 编辑助手")
            : t("capsuleEdit.title")
        }
        onCancel={busy ? undefined : onClose}
        footer={
          <Space wrap>
            <Button onClick={onClose} disabled={busy}>
              {t("common.close")}
            </Button>
            {!agentStage && (
              <Button
                type="link"
                onClick={() => setAdoptedDraft(null)}
                disabled={busy}
              >
                {t("capsuleAgent.replan", "重新用 Agent 描述")}
              </Button>
            )}
            <Button
              type="primary"
              onClick={() => void render()}
              loading={busy && Boolean(selected.length)}
              disabled={!selected.length || busy}
            >
              {t("capsuleEdit.applyRender", { count: selected.length })}
            </Button>
          </Space>
        }
      >
        {error && <Alert type="error" showIcon message={error} />}
        {notice && (
          <Alert type="success" showIcon message={t(`capsuleEdit.${notice}`)} />
        )}
        {agentStage ? (
          <CapsuleAgentPanel
            appId={appId}
            workspaceDir={workspaceDir}
            disabled={busy}
            onAdopt={(draft) => {
              applyDraft(draft, project?.shots);
              setAdoptedDraft(draft);
            }}
          />
        ) : !project ? (
          <Spin />
        ) : (
          <div
            style={{
              display: "grid",
              gridTemplateColumns:
                "minmax(180px, .8fr) minmax(260px, 1.3fr) minmax(260px, 1fr)",
              gap: 14,
              marginTop: 12,
            }}
          >
            <Card
              size="small"
              title={t("capsuleEdit.shots")}
              styles={{ body: { maxHeight: "58vh", overflow: "auto" } }}
            >
              <Space direction="vertical" style={{ width: "100%" }}>
                {project.shots.map((s) => (
                  <Button
                    key={s.id}
                    block
                    type={s.id === shotId ? "primary" : "default"}
                    onClick={() => setShotId(s.id)}
                  >
                    {s.label || s.id} · {(s.start_ms / 1000).toFixed(1)}–
                    {(s.end_ms / 1000).toFixed(1)}s
                  </Button>
                ))}
              </Space>
            </Card>
            <Card
              size="small"
              title={t("capsuleEdit.sourceCandidate")}
              styles={{ body: { maxHeight: "58vh", overflow: "auto" } }}
            >
              {previewImage?.playback_url && (
                <img
                  alt={t("capsuleEdit.sourceFrame")}
                  src={previewImage.playback_url}
                  style={{
                    width: "100%",
                    maxHeight: 220,
                    objectFit: "contain",
                    background: "#111",
                  }}
                />
              )}
              <Space wrap style={{ marginTop: 8 }}>
                <Button
                  onClick={() => {
                    setPreviewState(
                      previewKeyframe
                        ? "keyframe"
                        : previewSource
                        ? "source"
                        : previewCandidates.length
                        ? "candidate"
                        : "result",
                    );
                    setPreviewOpen(true);
                  }}
                >
                  {t("capsuleEdit.fullScreenPreview", "满屏预览")}
                </Button>
              </Space>
              <Space
                direction="vertical"
                style={{ width: "100%", marginTop: 10 }}
              >
                {candidates
                  .filter((c) => c.shotId === shotId)
                  .map((c) => (
                    <Card
                      key={c.id}
                      size="small"
                      title={
                        <Space>
                          {c.kind}
                          <Tag
                            color={c.state === "ready" ? "green" : "processing"}
                          >
                            {c.state}
                          </Tag>
                        </Space>
                      }
                    >
                      <CheckboxLabel
                        checked={selected.includes(c.id)}
                        onChange={(v) =>
                          setSelected((xs) =>
                            v
                              ? exclusiveSelection(
                                  [...new Set([...xs, c.id])],
                                  candidates,
                                  c.kind,
                                  c.shotId,
                                )
                              : xs.filter((id) => id !== c.id),
                          )
                        }
                      >
                        {t("capsuleEdit.selectCandidate")}
                      </CheckboxLabel>
                      {c.assets?.map(
                        (a) =>
                          a.playback_url &&
                          (a.kind === "video" ? (
                            <video
                              key={a.id}
                              controls
                              src={a.playback_url}
                              style={{ width: "100%" }}
                            />
                          ) : (
                            <img
                              key={a.id}
                              alt=""
                              src={a.playback_url}
                              style={{ width: "100%" }}
                            />
                          )),
                      )}
                    </Card>
                  ))}
              </Space>
            </Card>
            <Card
              size="small"
              title={t("capsuleEdit.edit")}
              styles={{ body: { maxHeight: "58vh", overflow: "auto" } }}
            >
              <Space direction="vertical" style={{ width: "100%" }}>
                <Select
                  value={kind}
                  onChange={setKind}
                  options={[
                    "image_region",
                    "video",
                    "voice",
                    "voice_captions",
                  ].map((v) => ({
                    value: v,
                    label: t(`capsuleEdit.kind.${v}`),
                  }))}
                />
                {(kind === "voice" || kind === "voice_captions") && (
                  <Space wrap>
                    <Select
                      value={language}
                      onChange={(v) => {
                        setLanguage(v);
                        setVoiceId("");
                      }}
                      options={[
                        { value: "en", label: "English" },
                        { value: "zh", label: "中文" },
                      ]}
                    />
                    <Select
                      value={voiceId || undefined}
                      onChange={setVoiceId}
                      placeholder={t("capsuleEdit.voiceRequired")}
                      options={voices.map((v) => ({
                        value: v.id,
                        label: v.label,
                      }))}
                    />
                  </Space>
                )}
                {kind === "video" && (
                  <Select
                    value={mode}
                    onChange={setMode}
                    options={[
                      { value: "text", label: t("capsuleEdit.videoModeText") },
                      {
                        value: "image",
                        label: t("capsuleEdit.videoModeImage"),
                      },
                    ]}
                  />
                )}
                <Input.TextArea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder={t("capsuleEdit.prompt")}
                  autoSize={{ minRows: 3, maxRows: 6 }}
                />
                {kind === "image_region" && (
                  <>
                    <Typography.Text type="secondary">
                      {t("capsuleEdit.rectHint")}
                    </Typography.Text>
                    {previewImage?.playback_url && (
                      <RegionCanvas
                        imageUrl={previewImage.playback_url}
                        rect={rect}
                        onChange={setRect}
                      />
                    )}
                    <Space wrap>
                      {(["x", "y", "width", "height"] as const).map((k) => (
                        <label key={k}>
                          {t(`capsuleEdit.${k}`)}{" "}
                          <InputNumber
                            aria-label={t(`capsuleEdit.${k}`)}
                            min={0}
                            max={1}
                            step={0.01}
                            value={rect[k]}
                            onChange={(v) =>
                              v !== null && setRect((r) => ({ ...r, [k]: v }))
                            }
                          />
                        </label>
                      ))}
                    </Space>
                  </>
                )}
                {(kind === "voice" || kind === "voice_captions") && (
                  <>
                    <Typography.Text type="secondary">
                      {t("capsuleEdit.exclusiveHint")}
                    </Typography.Text>
                    {(project.dialogue || []).map((line) => (
                      <label key={line.id} style={{ display: "block" }}>
                        {line.start_ms}–{line.end_ms} ms
                        <Input.TextArea
                          value={dialogueDraft[line.id] ?? line.text}
                          onChange={(e) =>
                            setDialogueDraft((d) => ({
                              ...d,
                              [line.id]: e.target.value,
                            }))
                          }
                          autoSize={{ minRows: 1, maxRows: 3 }}
                        />
                      </label>
                    ))}
                    {overTime.length > 0 && (
                      <Alert
                        type="warning"
                        showIcon
                        message={t("capsuleEdit.overTime", {
                          count: overTime.length,
                        })}
                        description={overTime
                          .map(
                            (warning) =>
                              `${warning.id}: ${t("capsuleEdit.overTimeLine", {
                                needed: (warning.neededMs / 1000).toFixed(1),
                                slot: (warning.slotMs / 1000).toFixed(1),
                              })}`,
                          )
                          .join("；")}
                      />
                    )}
                    {kind === "voice_captions" && (
                      <>
                        <Checkbox
                          checked={burnedIn}
                          onChange={(event) =>
                            setBurnedIn(event.target.checked)
                          }
                        >
                          {t("capsuleEdit.burnedIn")}
                        </Checkbox>
                        {burnedIn && (
                          <>
                            <Typography.Text type="secondary">
                              {t("capsuleEdit.eraseRectHint")}
                            </Typography.Text>
                            {previewImage?.playback_url && (
                              <RegionCanvas
                                imageUrl={previewImage.playback_url}
                                rect={eraseRect}
                                onChange={setEraseRect}
                              />
                            )}
                            <Space wrap>
                              {(["x", "y", "width", "height"] as const).map(
                                (k) => (
                                  <label key={k}>
                                    {t(`capsuleEdit.${k}`)}{" "}
                                    <InputNumber
                                      aria-label={t(`capsuleEdit.${k}`)}
                                      min={0}
                                      max={1}
                                      step={0.01}
                                      value={eraseRect[k]}
                                      onChange={(v) =>
                                        v !== null &&
                                        setEraseRect((r) => ({ ...r, [k]: v }))
                                      }
                                    />
                                  </label>
                                ),
                              )}
                            </Space>
                          </>
                        )}
                      </>
                    )}
                  </>
                )}
                {kind === "image_region" && (
                  <Button
                    onClick={() =>
                      void invoke({ action: "pickReference" })
                        .then((d) =>
                          setReferencePath(
                            typeof d.path === "string" ? d.path : "",
                          ),
                        )
                        .catch((e) => setError(String(e)))
                    }
                  >
                    {referencePath || t("capsuleEdit.pickReference")}
                  </Button>
                )}
                <Button
                  type="primary"
                  onClick={() => void submit()}
                  loading={busy && !selected.length}
                  disabled={busy}
                >
                  {t("capsuleEdit.generatePreview")}
                </Button>
              </Space>
            </Card>
          </div>
        )}
        {result?.playback_url && (
          <video
            controls
            src={result.playback_url}
            style={{
              width: "100%",
              maxHeight: "35vh",
              marginTop: 14,
              background: "#111",
            }}
          />
        )}
      </Modal>
      <CapsulePreviewStage
        open={previewOpen}
        state={previewState}
        onStateChange={setPreviewState}
        onClose={() => setPreviewOpen(false)}
        source={previewSource}
        keyframe={previewKeyframe}
        candidates={previewCandidates}
        result={previewResult}
      />
    </>
  );
}

function CheckboxLabel({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {children}
    </label>
  );
}
function RegionCanvas({
  imageUrl,
  rect,
  onChange,
}: {
  imageUrl: string;
  rect: { x: number; y: number; width: number; height: number };
  onChange: (v: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => void;
}) {
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = Math.min(0.99, Math.max(0, (e.clientX - box.left) / box.width));
    const y = Math.min(0.99, Math.max(0, (e.clientY - box.top) / box.height));
    onChange({
      ...rect,
      x: Math.min(x, rect.x + rect.width),
      y: Math.min(y, rect.y + rect.height),
      width: Math.max(0.01, Math.abs(x - rect.x)),
      height: Math.max(0.01, Math.abs(y - rect.y)),
    });
  };
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Image region bounds"
      aria-valuetext={`${rect.x}, ${rect.y}, ${rect.width}, ${rect.height}`}
      onPointerMove={drag}
      onKeyDown={(e) => {
        const d = e.shiftKey ? 0.05 : 0.01;
        if (e.key === "ArrowLeft")
          onChange({ ...rect, x: Math.max(0, rect.x - d) });
        if (e.key === "ArrowRight")
          onChange({ ...rect, x: Math.min(1 - rect.width, rect.x + d) });
        if (e.key === "ArrowUp")
          onChange({ ...rect, y: Math.max(0, rect.y - d) });
        if (e.key === "ArrowDown")
          onChange({ ...rect, y: Math.min(1 - rect.height, rect.y + d) });
      }}
      style={{
        position: "relative",
        width: "100%",
        aspectRatio: "16 / 9",
        backgroundImage: `url("${imageUrl}")`,
        backgroundPosition: "center",
        backgroundSize: "contain",
        backgroundRepeat: "no-repeat",
        backgroundColor: "#111",
        touchAction: "none",
      }}
    >
      <div
        style={{
          position: "absolute",
          left: `${rect.x * 100}%`,
          top: `${rect.y * 100}%`,
          width: `${rect.width * 100}%`,
          height: `${rect.height * 100}%`,
          border: "2px solid #ff4d4f",
          background: "#ff4d4f22",
          pointerEvents: "none",
        }}
      />
    </div>
  );
}
