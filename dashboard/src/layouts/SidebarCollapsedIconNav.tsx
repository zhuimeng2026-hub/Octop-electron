import type { TFunction } from "i18next";
import { Tooltip } from "antd";
import cx from "classnames";
import { prefetchRoute } from "../routes/prefetch";
import type { NavAction, NavItem } from "./sidebarNav";
import styles from "./Sidebar.module.less";

export default function SidebarCollapsedIconNav({
  items,
  selectedKey,
  onNavigate,
  onAction,
  role,
  hasUpdate,
  t,
}: {
  items: NavItem[];
  selectedKey: string;
  onNavigate: (path: string) => void;
  /** Runs an action row instead of navigating. */
  onAction?: (action: NavAction) => void;
  role: string | null;
  hasUpdate: boolean;
  t: TFunction<"translation", undefined>;
}) {
  return (
    <div className={styles.collapsedNav}>
      {items.map((item) => {
        const active = selectedKey === item.key;
        const locked = Boolean(item.disabled);
        const showUpdateBadge =
          item.key === "admin-advanced" && role === "admin" && hasUpdate;
        return (
          <Tooltip
            key={item.key}
            title={`${t(item.labelKey)}${
              showUpdateBadge
                ? ` (${t("nav.newVersionBadge", "有新版本")})`
                : item.badge
                ? ` (${item.badge})`
                : ""
            }${
              locked
                ? ` · ${t(
                    item.disabledReasonKey ?? "nav.videoAnalysisLockedHint",
                  )}`
                : ""
            }`}
            placement="right"
            mouseEnterDelay={0.2}
          >
            <button
              type="button"
              data-nav-key={item.key}
              className={cx(
                styles.collapsedNavBtn,
                active && styles.collapsedNavBtnActive,
                locked && styles.navItemLocked,
              )}
              aria-disabled={locked || undefined}
              aria-label={t(item.labelKey)}
              aria-current={active ? "page" : undefined}
              onClick={() => {
                if (item.action) {
                  onAction?.(item.action);
                  return;
                }
                if (item.path) onNavigate(item.path);
              }}
              onMouseEnter={() => {
                if (item.path) prefetchRoute(item.path);
              }}
            >
              {item.icon}
              {showUpdateBadge ? (
                <span
                  className={cx(
                    styles.navUpdateBadge,
                    styles.navUpdateBadgeCollapsed,
                  )}
                >
                  {t("nav.newVersionBadgeShort", "新")}
                </span>
              ) : null}
              {item.badge && (
                <span
                  className={`nav-badge-new nav-badge-new--collapsed ${styles.collapsedNavBadge}`}
                >
                  {item.badge.charAt(0).toUpperCase()}
                </span>
              )}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
