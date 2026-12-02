import { Tooltip } from "antd";
import { ArrowLeftRight, Lock } from "lucide-react";
import type { TFunction } from "i18next";

import { prefetchRoute } from "../routes/prefetch";
import {
  isMacPlatform,
  railShortcutAria,
  railShortcutLabel,
} from "../utils/railShortcuts";
import { typeSize } from "../utils/mobileTypeScale";
import type { NavAction, NavItem } from "./sidebarNav";
import styles from "./Sidebar.module.less";

/**
 * One row of the sidebar navigation.
 *
 * Shared by the catalog sections and by the external-application group, so
 * both use exactly the same chrome (hover, active state, lock badge, the
 * chat-rail toggle).
 */
export default function NavItemButton({
  item,
  active,
  isMobile,
  onNavigate,
  onAction,
  onToggleChatRail,
  showChatRailToggle,
  chatRailOpen,
  role,
  hasUpdate,
  t,
}: {
  item: NavItem;
  active: boolean;
  isMobile?: boolean;
  onNavigate: (path: string) => void;
  /** Runs an action row instead of navigating. */
  onAction?: (action: NavAction) => void;
  onToggleChatRail?: () => void;
  showChatRailToggle?: boolean;
  chatRailOpen?: boolean;
  role: string | null;
  hasUpdate: boolean;
  t: TFunction<"translation", undefined>;
}) {
  const locked = Boolean(item.disabled);
  const lockedHint = locked
    ? t(item.disabledReasonKey ?? "nav.videoAnalysisLockedHint")
    : undefined;
  const showToggle = Boolean(
    showChatRailToggle && item.key === "chat" && onToggleChatRail,
  );
  const railLabel = chatRailOpen
    ? t("chat.collapseHistorySidebar", "收起对话历史")
    : t("chat.expandHistorySidebar", "展开对话历史");
  const railHint = `${railLabel} (${railShortcutLabel(
    "toggle-history",
    isMacPlatform(),
  )})`;

  /** Action rows run their job; every other row opens its route. */
  const activate = () => {
    if (item.action) {
      onAction?.(item.action);
      return;
    }
    if (item.path) onNavigate(item.path);
  };

  return (
    <div
      className={styles.navItemRow}
      data-nav-key={item.key}
      style={{
        background: active ? "var(--fn-sidebar-item-active-bg)" : "transparent",
      }}
      onMouseEnter={(e) => {
        if (item.path) prefetchRoute(item.path);
        if (!active && !locked) {
          e.currentTarget.style.background = "var(--fn-sidebar-item-hover)";
        }
      }}
      onMouseLeave={(e) => {
        if (!active && !locked) {
          e.currentTarget.style.background = "transparent";
        }
      }}
    >
      <Tooltip title={lockedHint} placement="right" mouseEnterDelay={0.2}>
        <button
          type="button"
          aria-disabled={locked || undefined}
          className={`${styles.navItemMain} ${
            locked ? styles.navItemLocked : ""
          }`}
          onClick={activate}
          style={{
            color: active
              ? "var(--fn-sidebar-item-active-text)"
              : "var(--fn-text-secondary)",
            fontSize: typeSize(14, isMobile),
            fontWeight: active ? 500 : 400,
            paddingRight: showToggle ? 4 : 12,
          }}
        >
          <span
            style={{
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              color: active
                ? "var(--fn-sidebar-item-active-text)"
                : "var(--fn-text-tertiary)",
            }}
          >
            {item.icon}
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
            {t(item.labelKey)}
            {locked && <Lock size={11} strokeWidth={1.8} aria-hidden />}
            {item.key === "admin-advanced" && role === "admin" && hasUpdate ? (
              <span className={styles.navUpdateBadge}>
                {t("nav.newVersionBadge", "有新版本")}
              </span>
            ) : null}
            {item.badge && (
              <span
                className="nav-badge-new"
                style={{
                  fontSize: typeSize(9, isMobile),
                  fontWeight: 600,
                  padding: "1px 4px",
                  borderRadius: "2px",
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                  textTransform: "uppercase",
                  lineHeight: 1.2,
                  letterSpacing: "0.5px",
                }}
              >
                {item.badge}
              </span>
            )}
          </span>
        </button>
      </Tooltip>
      {showToggle ? (
        <button
          type="button"
          className={styles.chatRailExpandBtn}
          onClick={(e) => {
            e.stopPropagation();
            onToggleChatRail?.();
          }}
          aria-expanded={Boolean(chatRailOpen)}
          aria-label={railLabel}
          aria-keyshortcuts={railShortcutAria("toggle-history")}
          title={railHint}
        >
          <ArrowLeftRight size={14} strokeWidth={1.8} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
