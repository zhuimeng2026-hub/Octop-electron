import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "antd";
import { Boxes, Settings2, Terminal } from "lucide-react";

import { useExternalApps } from "../hooks/useExternalApps";
import { message } from "../utils/antdMessage";
import { typeSize } from "../utils/mobileTypeScale";
import { dedupeExternalApps } from "../utils/externalAppPath";
import type { ExternalAppEntry } from "../utils/desktopBridge";
import ExternalAppsDrawer from "../components/ExternalAppsDrawer";
import styles from "./Sidebar.module.less";

/**
 * The "external applications" group of the sidebar.
 *
 * Every configured application becomes one row. Clicking the row runs the
 * application: a CLI entry is started, an MCP entry opens its tool list.
 * The gear button opens the configuration drawer.
 *
 * The video tools that used to sit here are reachable through the "re-render
 * video" and "video breakdown" action rows as well, which resolve the very
 * same external applications on their own. A hand-added entry next to a
 * preset one showed the same tool twice, so the group stays as a plain
 * configuration surface: the action rows restore an application they cannot
 * find, and this drawer is where that is configured.
 */
export default function SidebarExternalApps({
  isMobile,
  collapsed,
}: {
  isMobile?: boolean;
  /** Rail is icon-only; the group collapses into a single button. */
  collapsed?: boolean;
}) {
  const { t } = useTranslation();
  const { entries, loading, supported, invoke, tools, setEntries } =
    useExternalApps();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [mcpTools, setMcpTools] = useState<
    Record<string, { name: string; description?: string | null }[]>
  >({});

  /**
   * The entries the sidebar shows: one row per application.
   *
   * Two entries can point at the same application — a hand-added one and the
   * preset one carry different ids but the same directory. Listing both meant
   * the same MCP server appeared twice under two names, which reads as a
   * duplicate rather than as two ways to reach one tool. The directory is the
   * identity of an application, so the first entry for a directory wins.
   */
  const visible = useMemo(() => dedupeExternalApps(entries), [entries]);

  const handleRun = useCallback(
    async (entry: ExternalAppEntry) => {
      setBusyId(entry.id);
      try {
        if (entry.kind === "mcp") {
          const list = await tools(entry.id);
          setMcpTools((prev) => ({ ...prev, [entry.id]: list }));
          message.success(
            t("externalApps.toolsLoaded", {
              count: list.length,
              name: entry.name,
            }),
          );
          return;
        }
        const result = await invoke(entry.id);
        if (!result) {
          message.error(t("externalApps.notSupported"));
          return;
        }
        if (result.ok) {
          message.success(t("externalApps.runSucceeded", { name: entry.name }));
          return;
        }
        message.error(
          result.message || t("externalApps.runFailed", { name: entry.name }),
        );
      } catch (error) {
        message.error(
          error instanceof Error
            ? error.message
            : t("externalApps.runFailed", { name: entry.name }),
        );
      } finally {
        setBusyId(null);
      }
    },
    [invoke, t, tools],
  );

  if (!supported) return null;

  // Icon-only rail: one button opens the drawer, which lists every entry.
  if (collapsed) {
    return (
      <>
        <div className={styles.collapsedNav}>
          <Tooltip
            title={t("externalApps.groupLabel", "外部应用")}
            placement="right"
          >
            <button
              type="button"
              className={styles.collapsedNavBtn}
              aria-label={t("externalApps.groupLabel", "外部应用")}
              onClick={() => setDrawerOpen(true)}
            >
              <Boxes size={16} strokeWidth={1.8} />
            </button>
          </Tooltip>
        </div>
        <ExternalAppsDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          entries={entries}
          loading={loading}
          onRun={handleRun}
          onChanged={setEntries}
        />
      </>
    );
  }

  const groupHeader = (
    <div className={styles.navGroupHeader} style={{ cursor: "default" }}>
      <span className={styles.navGroupLabel}>
        {t("externalApps.groupLabel", "外部应用")}
      </span>
      <Tooltip title={t("externalApps.configure", "配置外部应用")}>
        <button
          type="button"
          className={styles.navGroupActionBtn}
          aria-label={t("externalApps.configure", "配置外部应用")}
          onClick={(e) => {
            e.stopPropagation();
            setDrawerOpen(true);
          }}
        >
          <Settings2 size={13} strokeWidth={1.8} aria-hidden />
        </button>
      </Tooltip>
    </div>
  );

  return (
    <>
      <div className={styles.navGroup}>
        {groupHeader}
        <div className={styles.navGroupItems}>
          {visible.length === 0 ? (
            <div className={styles.navGroupEmpty}>
              {loading
                ? t("externalApps.loading", "加载中…")
                : t("externalApps.empty", "尚未配置外部应用")}
            </div>
          ) : (
            visible.map((entry) => {
              const broken = !entry.validation.ok;
              const entryTools = mcpTools[entry.id] ?? [];
              return (
                <div
                  key={entry.id}
                  className={styles.navItemRow}
                  data-nav-key={`external-app:${entry.id}`}
                  onMouseEnter={(e) => {
                    if (!broken) {
                      e.currentTarget.style.background =
                        "var(--fn-sidebar-item-hover)";
                    }
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = "transparent";
                  }}
                >
                  <Tooltip
                    title={
                      broken
                        ? entry.validation.message
                        : entry.description ||
                          entry.validation.resolvedPath ||
                          undefined
                    }
                    placement="right"
                    mouseEnterDelay={0.2}
                  >
                    <button
                      type="button"
                      className={`${styles.navItemMain} ${
                        broken ? styles.navItemLocked : ""
                      }`}
                      onClick={() => void handleRun(entry)}
                      style={{
                        color: "var(--fn-text-secondary)",
                        fontSize: typeSize(14, isMobile),
                        fontWeight: 400,
                      }}
                    >
                      <span
                        style={{
                          flexShrink: 0,
                          display: "flex",
                          alignItems: "center",
                          color: "var(--fn-text-tertiary)",
                        }}
                      >
                        {entry.kind === "mcp" ? (
                          <Boxes size={16} strokeWidth={1.8} />
                        ) : (
                          <Terminal size={16} strokeWidth={1.8} />
                        )}
                      </span>
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          minWidth: 0,
                        }}
                      >
                        {entry.name}
                        {busyId === entry.id ? (
                          <span className={styles.navItemBusyDot} aria-hidden />
                        ) : null}
                        {entry.kind === "mcp" && entryTools.length > 0 ? (
                          <span className={styles.navItemCount}>
                            {entryTools.length}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </Tooltip>
                </div>
              );
            })
          )}
        </div>
      </div>
      <ExternalAppsDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        entries={entries}
        loading={loading}
        onRun={handleRun}
        onChanged={setEntries}
      />
    </>
  );
}
