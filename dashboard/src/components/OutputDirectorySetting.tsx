import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Input, Space, Typography } from "antd";
import { FolderOpen, HardDriveDownload, Save } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  getOutputDirectory,
  outputDirectorySupported,
  setOutputDirectory,
  validateOutputDirectory,
} from "../api/outputDirectory";
import { message } from "../utils/antdMessage";
import { getDesktopBridge } from "../utils/desktopBridge";
import styles from "./OutputDirectorySetting.module.less";

/**
 * The output directory of the video tools.
 *
 * The user picks where the breakdowns land. The shell checks the directory —
 * it is the only side that can look at the filesystem — and this block reports
 * what it says:
 *
 *   - a directory that is missing, is a file, or cannot be written to is
 *     refused with the shell's own reason,
 *   - the user can type a path or pick one with the folder chooser,
 *   - the stored value is only replaced once the check passed, so a broken
 *     path never becomes the setting.
 *
 * The same check runs again before a job starts, so a directory that was
 * removed after it was chosen is caught there too.
 */
export default function OutputDirectorySetting({
  onChanged,
}: {
  /** Called after the directory was stored, so the caller can reload it. */
  onChanged?: (outputRoot: string) => void;
}) {
  const { t } = useTranslation();
  const supported = outputDirectorySupported();
  const [value, setValue] = useState("");
  const [stored, setStored] = useState("");
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState(false);

  const refresh = useCallback(async () => {
    const settings = await getOutputDirectory();
    setStored(settings.outputRoot);
    setValue(settings.outputRoot);
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /**
   * Check the path the user typed.
   *
   * The check runs against the shell, so the verdict matches what a job would
   * experience. A failed check keeps the previous value stored: the setting
   * stays as it was until a usable directory is named.
   */
  const check = useCallback(
    async (candidate: string) => {
      const path = candidate.trim();
      if (!path) {
        setError(t("outputDirectory.errors.empty"));
        setOk(false);
        return false;
      }
      setChecking(true);
      setError("");
      setOk(false);
      try {
        const validation = await validateOutputDirectory(path);
        if (!validation.ok) {
          setError(validation.message);
          return false;
        }
        setOk(true);
        return true;
      } finally {
        setChecking(false);
      }
    },
    [t],
  );

  /** Pick a directory with the shell's folder chooser. */
  const pick = useCallback(async () => {
    const shell = getDesktopBridge();
    if (!shell?.openDirectoryPicker) {
      message.error(t("outputDirectory.pickFailed"));
      return;
    }
    try {
      const picked = await shell.openDirectoryPicker();
      if (!picked) return;
      setValue(picked);
      await check(picked);
    } catch {
      message.error(t("outputDirectory.pickFailed"));
    }
  }, [check, t]);

  /** Store the directory, but only when the check passed. */
  const save = useCallback(async () => {
    const path = value.trim();
    if (!path) {
      setError(t("outputDirectory.errors.empty"));
      setOk(false);
      return;
    }
    setSaving(true);
    setError("");
    try {
      // The shell checks again: a directory that disappeared between the
      // check and the save must not be stored.
      const validation = await validateOutputDirectory(path);
      if (!validation.ok) {
        setError(validation.message);
        setOk(false);
        return;
      }
      const saved = await setOutputDirectory(validation.path);
      setStored(saved.outputRoot);
      setValue(saved.outputRoot);
      setOk(true);
      message.success(t("outputDirectory.saved"));
      onChanged?.(saved.outputRoot);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("outputDirectory.saveFailed"),
      );
      setOk(false);
    } finally {
      setSaving(false);
    }
  }, [onChanged, t, value]);

  /** Drop the setting; the tools fall back to their own default. */
  const clear = useCallback(async () => {
    setSaving(true);
    setError("");
    try {
      const saved = await setOutputDirectory("");
      setStored(saved.outputRoot);
      setValue("");
      setOk(false);
      message.success(t("outputDirectory.cleared"));
      onChanged?.("");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("outputDirectory.saveFailed"),
      );
    } finally {
      setSaving(false);
    }
  }, [onChanged, t]);

  if (!supported) {
    return (
      <Alert
        type="info"
        showIcon
        message={t("outputDirectory.title")}
        description={t("outputDirectory.unsupported")}
      />
    );
  }

  const dirty = value.trim() !== stored;

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <HardDriveDownload size={18} aria-hidden />
        <div>
          <div className={styles.title}>{t("outputDirectory.title")}</div>
          <div className={styles.hint}>{t("outputDirectory.hint")}</div>
        </div>
      </div>

      {loading ? (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t("outputDirectory.loading")}
        </Typography.Text>
      ) : (
        <>
          <Space.Compact style={{ width: "100%" }}>
            <Input
              value={value}
              status={error ? "error" : undefined}
              placeholder={t("outputDirectory.placeholder")}
              onChange={(event) => {
                setValue(event.target.value);
                setError("");
                setOk(false);
              }}
              onPressEnter={() => void save()}
            />
            <Button
              icon={<FolderOpen size={14} />}
              loading={checking}
              onClick={() => void pick()}
            >
              {t("outputDirectory.pick")}
            </Button>
          </Space.Compact>

          {error && (
            <Alert
              type="error"
              showIcon
              message={error}
              description={t("outputDirectory.errors.hint")}
            />
          )}
          {ok && !error && (
            <Alert
              type="success"
              showIcon
              message={t("outputDirectory.usable")}
            />
          )}

          <Space size={8} wrap>
            <Button
              type="primary"
              icon={<Save size={14} />}
              loading={saving}
              disabled={!value.trim() || !dirty}
              onClick={() => void save()}
            >
              {t("outputDirectory.save")}
            </Button>
            <Button disabled={!stored || saving} onClick={() => void clear()}>
              {t("outputDirectory.clear")}
            </Button>
            {stored && (
              <Typography.Text
                type="secondary"
                style={{ fontSize: 12 }}
                className={styles.current}
                copyable={{ text: stored }}
              >
                {t("outputDirectory.current", { path: stored })}
              </Typography.Text>
            )}
          </Space>
        </>
      )}
    </div>
  );
}
