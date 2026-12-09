import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Collapse, Space, Tag, Typography } from "antd";
import { useTranslation } from "react-i18next";

import {
  getDesktopBridge,
  type CapsuleStudioProfile,
} from "../utils/desktopBridge";

/**
 * What the studio can do on this machine.
 *
 * The studio is an agent-driven video system: it owns recipes, a provider
 * registry and a planner that calls a model. None of that was visible on the
 * re-render screen — it offered a folder picker and a render button, so the
 * agent's capabilities only became visible when something failed.
 *
 * Every number here comes from the studio's own read-only report. Nothing
 * generates media and nothing calls a paid provider, so this panel can be
 * shown before the user spends anything.
 */
export default function CapsuleStudioProfilePanel({
  appId,
  disabled,
}: {
  appId: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [profile, setProfile] = useState<CapsuleStudioProfile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const call = getDesktopBridge()?.externalApps?.capsuleStudioProfile;
    if (!call) return;
    setLoading(true);
    setError("");
    try {
      setProfile(await call(appId));
    } catch (err) {
      setProfile(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [appId]);

  useEffect(() => {
    if (!appId) return;
    void load();
  }, [appId, load]);

  if (!appId) return null;

  const ready =
    profile?.capabilities.filter((item) => item.ready.length > 0) ?? [];
  const unlockable =
    profile?.capabilities.filter(
      (item) => item.ready.length === 0 && item.unlock.length > 0,
    ) ?? [];

  return (
    <section
      aria-label={t("capsuleProfile.title", "影棚 Agent 能力")}
      style={{
        border: "1px solid var(--fn-border-color, #e5e7eb)",
        borderRadius: 8,
        padding: 12,
      }}
    >
      <Space direction="vertical" size={8} style={{ width: "100%" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <Typography.Text strong>
            {t("capsuleProfile.title", "影棚 Agent 能力")}
          </Typography.Text>
          <Button
            size="small"
            type="link"
            loading={loading}
            disabled={disabled || loading}
            onClick={() => void load()}
            style={{ padding: 0 }}
          >
            {t("capsuleProfile.reload", "刷新")}
          </Button>
        </div>

        {error && <Alert type="error" showIcon message={error} />}
        {profile && !profile.ok && profile.error && (
          <Alert type="warning" showIcon message={profile.error} />
        )}

        {profile && (
          <>
            <Space wrap size={6}>
              <Tag
                color={profile.planningModelConfigured ? "green" : "default"}
              >
                {profile.planningModelConfigured
                  ? t("capsuleProfile.plannerReady", "规划模型已就绪")
                  : t("capsuleProfile.plannerMissing", "规划模型未配置")}
              </Tag>
              <Tag color={profile.ffmpegOk ? "green" : "orange"}>
                {profile.ffmpegOk
                  ? t("capsuleProfile.ffmpegReady", "FFmpeg 就绪")
                  : t("capsuleProfile.ffmpegMissing", "缺少 FFmpeg")}
              </Tag>
              <Tag>
                {t("capsuleProfile.recipes", "{{count}} 个配方", {
                  count: profile.recipeCount,
                })}
              </Tag>
            </Space>

            {ready.length > 0 && (
              <div style={{ fontSize: 12 }}>
                <Typography.Text type="secondary">
                  {t("capsuleProfile.providers", "可用能力")}
                </Typography.Text>
                <div style={{ marginTop: 4 }}>
                  {ready.map((item) => (
                    <div key={item.category}>
                      <Typography.Text type="secondary">
                        {item.category}
                      </Typography.Text>
                      ：{item.ready.join("、")}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {unlockable.length > 0 && (
              <div style={{ fontSize: 12 }}>
                <Typography.Text type="secondary">
                  {t("capsuleProfile.unlockable", "还需配置")}
                </Typography.Text>
                <div style={{ marginTop: 4 }}>
                  {unlockable.map((item) => (
                    <div key={item.category}>
                      <Typography.Text type="secondary">
                        {item.category}
                      </Typography.Text>
                      ：{item.unlock.join("、")}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {profile.recipes.length > 0 && (
              <Collapse
                size="small"
                items={[
                  {
                    key: "recipes",
                    label: t("capsuleProfile.recipeList", "配方目录"),
                    children: (
                      <Space
                        direction="vertical"
                        size={4}
                        style={{ width: "100%" }}
                      >
                        {profile.recipes.map((recipe) => (
                          <div key={recipe.name} style={{ fontSize: 12 }}>
                            <Typography.Text strong>
                              {recipe.displayName || recipe.name}
                            </Typography.Text>
                            {recipe.summary ? (
                              <Typography.Text type="secondary">
                                {" — "}
                                {recipe.summary}
                              </Typography.Text>
                            ) : null}
                            {recipe.requiredInputs?.length ? (
                              <div>
                                <Typography.Text type="secondary">
                                  {t("capsuleProfile.requires", "需要输入")}：
                                  {recipe.requiredInputs.join("、")}
                                </Typography.Text>
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </Space>
                    ),
                  },
                ]}
              />
            )}
          </>
        )}
      </Space>
    </section>
  );
}
