import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Space, Spin, Typography } from "antd";
import { Wand2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  applyExternalAppPreset,
  listUnconfiguredPresets,
  type ExternalAppPreset,
} from "../api/externalAppPresets";
import { message } from "../utils/antdMessage";

/**
 * One-click configuration for the known external applications.
 *
 * The compact desktop navigation has no external-application group, so the
 * user has no other way to point the shell at the tools the video entries
 * depend on. This block configures them for real: it writes the entries into
 * the shell's own store and reports what the shell thinks of the result.
 */
export default function ExternalAppPresets({
  onConfigured,
}: {
  /** Called after an entry was written, so the caller can reload its own list. */
  onConfigured?: () => void;
}) {
  const { t } = useTranslation();
  const [presets, setPresets] = useState<ExternalAppPreset[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setPresets(await listUnconfiguredPresets());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const configure = useCallback(
    async (preset: ExternalAppPreset) => {
      setBusyId(preset.id);
      try {
        const entries = await applyExternalAppPreset(preset);
        const saved = entries.find((entry) => entry.id === preset.id);
        if (saved && !saved.validation.ok) {
          message.warning(saved.validation.message);
        } else {
          message.success(t("externalApps.presetSaved", { name: preset.name }));
        }
        onConfigured?.();
        await refresh();
      } catch (error) {
        message.error(
          error instanceof Error
            ? error.message
            : t("externalApps.saveFailed"),
        );
      } finally {
        setBusyId(null);
      }
    },
    [onConfigured, refresh, t],
  );

  if (loading) {
    return (
      <Space size={8}>
        <Spin size="small" />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t("externalApps.checkingApps", "检查外部应用…")}
        </Typography.Text>
      </Space>
    );
  }

  if (presets.length === 0) return null;

  return (
    <Alert
      type="info"
      showIcon
      icon={<Wand2 size={14} />}
      message={t("externalApps.presetTitle", "检测到可自动配置的应用")}
      description={
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          {presets.map((preset) => (
            <Space
              key={preset.id}
              size={8}
              style={{ width: "100%", justifyContent: "space-between" }}
            >
              <Typography.Text style={{ fontSize: 12 }}>
                {preset.name}
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {" "}
                  · {preset.path}
                </Typography.Text>
              </Typography.Text>
              <Button
                size="small"
                loading={busyId === preset.id}
                onClick={() => void configure(preset)}
              >
                {t("externalApps.presetConfigure", "自动配置")}
              </Button>
            </Space>
          ))}
        </Space>
      }
    />
  );
}
