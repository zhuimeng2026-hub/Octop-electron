import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Empty, Input, Modal, Select, Space, Spin } from "antd";
import { Mic } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  downloadNarrationClips,
  renderNarration,
  type NarrationResult,
} from "../api/videoNarration";
import { localLibrary } from "../api/localLibrary";
import {
  productLibraryApi,
  type ProductProject,
  type StoryboardDraft,
} from "../api/modules/productLibrary";
import { message } from "../utils/antdMessage";
import { isDesktopShell } from "../utils/desktopBridge";

/**
 * The "edit narration" dialog.
 *
 * Picks a confirmed storyboard, lets the user rewrite the line of every shot,
 * then renders the audio only: the server returns one clip per scene plus an
 * `audio.json` plan, and the desktop shell re-renders the *same* script with
 * the new voice attached. The picture never regenerates, so a re-narrated video
 * can never differ from the frames the user approved.
 *
 * The last step runs on this machine (the renderer is local), so the dialog is
 * desktop-only; the web console shows why instead of pretending to work.
 */

const LAST_PROJECT_KEY = "octop:video-narration:project";

function loadLastProject(): string {
  try {
    return localStorage.getItem(LAST_PROJECT_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveLastProject(value: string): void {
  try {
    localStorage.setItem(LAST_PROJECT_KEY, value);
  } catch {
    /* The edit still works; only the shortcut is lost. */
  }
}

/** Base64 of a clip's bytes, the shape the shell's render payload expects. */
function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export default function VideoNarrationModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [projects, setProjects] = useState<ProductProject[]>([]);
  const [projectId, setProjectId] = useState("");
  const [draft, setDraft] = useState<StoryboardDraft | null>(null);
  const [lines, setLines] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  /** Guards the project list load, so reopening never stacks two fetches. */
  const loaded = useRef(false);
  /** The scene a typed line belongs to, resolved when the field is rendered. */
  const sceneField = useMemo(() => {
    const map: Record<string, "caption" | "subtitle" | "text"> = {};
    for (const scene of draft?.script.scenes ?? []) {
      if (scene.caption !== undefined) map[scene.id] = "caption";
      else if (scene.subtitle !== undefined) map[scene.id] = "subtitle";
      else map[scene.id] = "text";
    }
    return map;
  }, [draft]);

  // The renderer is local, so the whole action needs the desktop shell; a
  // browser has nothing to re-render with.
  const shellAvailable = isDesktopShell();

  // Load the project list once: it is the entry point of every edit.
  // `t` is deliberately not a dependency — it changes identity on every
  // render here, and re-running this effect would refetch the list in a loop.
  useEffect(() => {
    if (!open) return;
    if (loaded.current) return;
    loaded.current = true;
    setLoading(true);
    void productLibraryApi
      .projects()
      .then((result) => {
        setProjects(result.items);
        setProjectId((current) => current || loadLastProject());
      })
      .catch(() => setError(t("videoNarration.loadFailed")))
      .finally(() => setLoading(false));
  }, [open]);

  useEffect(() => {
    if (!open) {
      setError("");
      setRunning(false);
      return;
    }
  }, [open]);

  // Reading the draft is what tells us whether the lines may be edited at all.
  useEffect(() => {
    if (!open || !projectId) {
      setDraft(null);
      setLines({});
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void productLibraryApi
      .getStoryboard(projectId)
      .then((found) => {
        if (cancelled) return;
        setDraft(found);
        const next: Record<string, string> = {};
        for (const scene of found.script.scenes) {
          next[scene.id] = scene.caption ?? scene.subtitle ?? scene.text ?? "";
        }
        setLines(next);
      })
      .catch(() => {
        if (!cancelled) setError(t("videoNarration.loadFailed"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  /** The draft with every editable line replaced by what the user typed. */
  const editedScript = useMemo(() => {
    if (!draft) return null;
    return {
      ...draft.script,
      scenes: draft.script.scenes.map((scene) => {
        const line = lines[scene.id] ?? "";
        if (!line.trim()) return scene;
        // The field the scene actually renders wins: a title has `subtitle`,
        // an image shot has `caption`, a text card has `text`.
        return { ...scene, [sceneField[scene.id] ?? "text"]: line };
      }),
    };
  }, [draft, lines, sceneField]);

  const run = useCallback(async () => {
    if (!draft || !editedScript) {
      setError(t("videoNarration.projectRequired"));
      return;
    }
    if (!draft.confirmed) {
      setError(t("videoNarration.unconfirmed"));
      return;
    }
    setRunning(true);
    setError("");
    try {
      // 1. Persist the edited lines. The narration endpoint only ever reads the
      //    confirmed draft, so this step is what makes the edit the source.
      await productLibraryApi.saveStoryboard(draft.project_id, {
        request: draft.request,
        script: editedScript,
        confirmed: true,
      });
      // 2. Render the voice.
      const narration: NarrationResult = await renderNarration(
        draft.project_id,
        draft.narration_voice ?? null,
      );
      if (narration.clips.length === 0) {
        setError(t("videoNarration.degraded"));
        return;
      }
      if (narration.clips.length < narration.lines.length) {
        message.warning(t("videoNarration.partial"));
      }
      // 3. Re-render locally with the plan attached. Same script, new voice.
      const files = await downloadNarrationClips(
        draft.project_id,
        narration.clips,
      );
      // The shell copies the picture assets out of this machine's library, so
      // only the audio has to travel: an empty map is what "same frames,
      // local material" means here.
      await localLibrary.renderLocal({
        projectId: draft.project_id,
        title: draft.script.title,
        script: draft.script,
        assetMap: {},
        audioJson: narration.audio_plan,
        narrationClips: [...files].map(([filename, bytes]) => ({
          filename,
          data: toBase64(bytes),
        })),
      });
      saveLastProject(draft.project_id);
      message.success(t("videoNarration.succeeded"));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("videoNarration.failed"));
    } finally {
      setRunning(false);
    }
  }, [draft, editedScript, onClose, t]);

  const editableScenes = draft
    ? draft.script.scenes.filter(
        (scene) =>
          scene.caption !== undefined ||
          scene.subtitle !== undefined ||
          scene.text !== undefined,
      )
    : [];

  return (
    <Modal
      open={open}
      onCancel={running ? undefined : onClose}
      maskClosable={!running}
      title={t("videoNarration.title")}
      okText={t("videoNarration.start")}
      cancelText={t("videoNarration.cancel")}
      confirmLoading={running}
      onOk={() => void run()}
      okButtonProps={{
        disabled: !shellAvailable || !draft || !draft.confirmed || loading,
      }}
      width={640}
    >
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        {!shellAvailable ? (
          <Alert
            type="warning"
            showIcon
            message={t("videoNarration.desktopOnly")}
          />
        ) : null}

        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>
            {t("videoNarration.projectLabel")}
          </div>
          <Select
            style={{ width: "100%" }}
            value={projectId || undefined}
            onChange={setProjectId}
            placeholder={t("videoNarration.projectPlaceholder")}
            loading={loading}
            options={projects.map((project) => ({
              value: project.id,
              label: project.name || project.id,
            }))}
            showSearch
            optionFilterProp="label"
            disabled={running}
          />
        </div>

        {loading ? <Spin size="small" /> : null}

        {draft && !draft.confirmed ? (
          <Alert
            type="info"
            showIcon
            message={t("videoNarration.unconfirmed")}
          />
        ) : null}

        {draft
          ? editableScenes.map((scene, index) => (
              <div key={scene.id}>
                <div style={{ marginBottom: 4, fontSize: 12 }}>
                  {t("videoNarration.lineLabel", { index: index + 1 })}
                </div>
                <Input
                  value={lines[scene.id] ?? ""}
                  onChange={(event) => {
                    setLines({ ...lines, [scene.id]: event.target.value });
                    setError("");
                  }}
                  placeholder={t("videoNarration.linePlaceholder")}
                  disabled={running}
                />
              </div>
            ))
          : null}

        {draft && editableScenes.length === 0 ? (
          <Empty description={t("videoNarration.lineEmpty")} />
        ) : null}

        {error ? (
          <Alert
            type="error"
            showIcon
            closable
            message={error}
            onClose={() => setError("")}
          />
        ) : null}

        <div style={{ fontSize: 12, color: "var(--fn-text-tertiary)" }}>
          <Mic
            size={12}
            style={{ verticalAlign: "-2px", marginRight: 4 }}
            aria-hidden
          />
          {t("videoNarration.hint")}
        </div>
      </Space>
    </Modal>
  );
}
