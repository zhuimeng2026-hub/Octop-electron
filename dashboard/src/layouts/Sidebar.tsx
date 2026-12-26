import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import AvatarDropdown from "../components/AvatarDropdown";
import CurrentVersionBadge from "../components/CurrentVersionBadge";
import { ChevronDown, PanelLeftClose, X } from "lucide-react";
import cx from "classnames";
import { stripBase, withBase } from "../utils/basePath";
import { useTheme } from "../context/ThemeContext";
import { useLayoutMode } from "../context/LayoutModeContext";
import { useDesktopChromeStyle } from "../hooks/useDesktopChrome";
import { useUserRole } from "../hooks/useUserRole";
import { useCurrentUser, useSetCurrentUser } from "../hooks/useCurrentUser";
import { useUpdateStatus } from "../hooks/useUpdateStatus";
import { useServerCapabilities } from "../hooks/useServerCapabilities";
import { EXPAND_CHAT_RAIL_EVENT } from "../pages/Chat/chatRailEvents";
import {
  CHAT_HISTORY_RAIL_ID,
  OPEN_NAV_RECORDS_EVENT,
  isChatPath,
} from "./chatHistoryRail";
import type { MinimalNavPane } from "./layoutModeStorage";
import MinimalRecordsHost from "./MinimalRecordsHost";
import SidebarCollapsedIconNav from "./SidebarCollapsedIconNav";
import SidebarExternalApps from "./SidebarExternalApps";
import SidebarMinimalPaneToggle from "./SidebarMinimalPaneToggle";
import SidebarNavItemButton from "./SidebarNavItemButton";
import { useChatSidebarOpen } from "../pages/Chat/hooks/useChatSidebarState";
import {
  isMacPlatform,
  railShortcutAria,
  railShortcutLabel,
} from "../utils/railShortcuts";
import { preferencesApi } from "../api/modules/preferences";
import {
  isDesktopShellContext,
  resolveDesktopShellContext,
} from "../desktopShellDetection";
import {
  COLLAPSED_WIDTH,
  EXPANDED_WIDTH,
  buildNavSections,
  hideTempNavItems,
  navSectionLabel,
  type NavAction,
  type NavSection,
} from "./sidebarNav";
import { sectionsFromLayout, type SidebarNavLayout } from "./sidebarNavLayout";
import {
  loadSidebarNavLayout,
  saveSidebarNavLayout,
} from "./sidebarNavStorage";
import { logClientError, logClientEvent } from "../utils/clientLog";
import SidebarNavCustomizer from "./SidebarNavCustomizer";
import OnboardingGuide from "../components/OnboardingGuide";
import VideoReRenderModal from "../components/VideoReRenderModal";
import VideoBreakdownModal from "../components/VideoBreakdownModal";
import VideoNarrationModal from "../components/VideoNarrationModal";
import styles from "./Sidebar.module.less";

const NAV_GROUPS_STORAGE_KEY = "octop:sidebar-nav-groups";
const LEGACY_COLLAPSED_GROUP_IDS: Record<string, string> = {
  "nav.settings": "settings",
  "nav.control": "control",
  "nav.admin": "admin",
};

function loadCollapsedGroups(): Set<string> {
  try {
    const raw = localStorage.getItem(NAV_GROUPS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return new Set(
        parsed
          .filter((x): x is string => typeof x === "string")
          .map((id) => LEGACY_COLLAPSED_GROUP_IDS[id] ?? id),
      );
    }
  } catch {
    /* ignore */
  }
  return new Set();
}

function saveCollapsedGroups(collapsed: Set<string>) {
  try {
    localStorage.setItem(
      NAV_GROUPS_STORAGE_KEY,
      JSON.stringify([...collapsed]),
    );
  } catch {
    /* ignore */
  }
}

function useNavGroupCollapse(navSections: NavSection[], selectedKey: string) {
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() =>
    loadCollapsedGroups(),
  );
  const activeGroupId = navSections.find(
    (section) =>
      section.id && section.items.some((item) => item.key === selectedKey),
  )?.id;

  const toggleGroup = useCallback((groupId: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      saveCollapsedGroups(next);
      return next;
    });
  }, []);

  const isGroupCollapsed = useCallback(
    (groupId: string) => collapsedGroups.has(groupId),
    [collapsedGroups],
  );

  useEffect(() => {
    if (!activeGroupId) return;
    setCollapsedGroups((prev) => {
      if (!prev.has(activeGroupId)) return prev;
      const next = new Set(prev);
      next.delete(activeGroupId);
      saveCollapsedGroups(next);
      return next;
    });
  }, [activeGroupId, selectedKey]);

  return { toggleGroup, isGroupCollapsed };
}

interface SidebarProps {
  selectedKey: string;
  collapsed: boolean;
  onToggle: () => void;
  /** Desktop brand-row fold. Falls back to `onToggle`. */
  onNavFold?: () => void;
  isMobile?: boolean;
}

function NavList({
  sections,
  selectedKey,
  onNavigate,
  onAction,
  onToggleChatRail,
  showChatRailToggle,
  chatRailOpen,
  isMobile,
  isGroupCollapsed,
  toggleGroup,
  sectionFilter = "all",
  /** Group ids whose headers are omitted (items still render). */
  hideHeaderIds,
}: {
  sections: NavSection[];
  selectedKey: string;
  onNavigate: (path: string) => void;
  /** Runs an action row instead of navigating. */
  onAction?: (action: NavAction) => void;
  onToggleChatRail?: () => void;
  showChatRailToggle?: boolean;
  chatRailOpen?: boolean;
  isMobile?: boolean;
  isGroupCollapsed: (groupId: string) => boolean;
  toggleGroup: (groupId: string) => void;
  /** all = classic; primary = ungrouped; grouped = named groups */
  sectionFilter?: "all" | "primary" | "grouped";
  hideHeaderIds?: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  const role = useUserRole();
  const { hasUpdate } = useUpdateStatus();
  const navSections = sections.filter((section) => {
    if (sectionFilter === "primary") return !section.id;
    if (sectionFilter === "grouped") return Boolean(section.id);
    return true;
  });

  const MOBILE_HIDDEN_KEYS = new Set<string>();

  return (
    <div
      style={{
        padding:
          sectionFilter === "grouped"
            ? "0 12px 8px"
            : sectionFilter === "primary"
            ? "8px 12px 0"
            : "8px 12px",
      }}
    >
      {navSections.map((section, sectionIndex) => {
        const visibleItems = isMobile
          ? section.items.filter((item) => !MOBILE_HIDDEN_KEYS.has(item.key))
          : section.items;
        if (visibleItems.length === 0) return null;

        const sectionKey = section.id ?? `flat-${sectionIndex}`;
        const hideHeader = Boolean(
          section.id && hideHeaderIds?.has(section.id),
        );
        const isFlat = !section.id || hideHeader;
        const groupCollapsed = section.id
          ? isGroupCollapsed(section.id)
          : false;

        if (isFlat) {
          return (
            <div key={sectionKey} className={styles.navGroup}>
              <div className={styles.navGroupItems}>
                {visibleItems.map((item) => (
                  <SidebarNavItemButton
                    key={item.key}
                    item={item}
                    active={selectedKey === item.key}
                    isMobile={isMobile}
                    onNavigate={onNavigate}
                    onAction={onAction}
                    onToggleChatRail={onToggleChatRail}
                    showChatRailToggle={showChatRailToggle}
                    chatRailOpen={chatRailOpen}
                    role={role}
                    hasUpdate={hasUpdate}
                    t={t}
                  />
                ))}
              </div>
            </div>
          );
        }

        return (
          <div key={sectionKey} className={styles.navGroup}>
            <button
              type="button"
              className={styles.navGroupHeader}
              onClick={() => toggleGroup(section.id!)}
              aria-expanded={!groupCollapsed}
            >
              <span className={styles.navGroupLabel}>
                {navSectionLabel(section, t)}
              </span>
              <ChevronDown
                size={12}
                strokeWidth={2}
                className={cx(
                  styles.navGroupChevron,
                  groupCollapsed && styles.navGroupChevronFolded,
                )}
                aria-hidden
              />
            </button>

            {!groupCollapsed && (
              <div className={styles.navGroupItems}>
                {visibleItems.map((item) => (
                  <SidebarNavItemButton
                    key={item.key}
                    item={item}
                    active={selectedKey === item.key}
                    isMobile={isMobile}
                    onNavigate={onNavigate}
                    onAction={onAction}
                    onToggleChatRail={onToggleChatRail}
                    showChatRailToggle={showChatRailToggle}
                    chatRailOpen={chatRailOpen}
                    role={role}
                    hasUpdate={hasUpdate}
                    t={t}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function Sidebar({
  selectedKey,
  collapsed,
  onToggle,
  onNavFold,
  isMobile,
}: SidebarProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  const { isDark } = useTheme();
  const role = useUserRole();
  const user = useCurrentUser();
  const setUser = useSetCurrentUser();
  const { hasUpdate } = useUpdateStatus();
  const { mobileEnabled } = useServerCapabilities();
  const { layoutMode, minimalPane, setMinimalPane } = useLayoutMode();
  const isMinimal = layoutMode === "minimal";
  const onChatPath = isChatPath(location.pathname);
  const [chatSidebarOpen, setChatSidebarOpen] = useChatSidebarOpen();
  const showChatRailToggle = !isMinimal;
  const chatRailOpen = showChatRailToggle && onChatPath && chatSidebarOpen;
  const catalog = useMemo(
    () =>
      hideTempNavItems(
        buildNavSections(user, {
          mobileEnabled,
          isDesktop: isDesktopShellContext(),
        }),
      ),
    [user, mobileEnabled],
  );
  const [savedLayout, setSavedLayout] = useState<SidebarNavLayout | null>(null);
  const [customizerOpen, setCustomizerOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [reRenderOpen, setReRenderOpen] = useState(false);
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const [narrationOpen, setNarrationOpen] = useState(false);
  const onboardingChecked = useRef(false);
  const navSections = useMemo(
    () => sectionsFromLayout(catalog, savedLayout),
    [catalog, savedLayout],
  );
  const { toggleGroup, isGroupCollapsed } = useNavGroupCollapse(
    navSections,
    selectedKey,
  );

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const localLayout = loadSidebarNavLayout(user.id);
    setSavedLayout(localLayout === undefined ? null : localLayout);
    void preferencesApi
      .get()
      .then((prefs) => {
        if (cancelled) return;
        if (localLayout === undefined) {
          const migrated = prefs.sidebar_nav ?? null;
          const saved = saveSidebarNavLayout(user.id, migrated);
          logClientEvent({
            scope: "sidebar-nav",
            step: saved ? "layout.migrated" : "layout.migrate_failed",
            level: saved ? "info" : "error",
            data: {
              user_id: user.id,
              had_remote_layout: migrated !== null,
            },
          });
          setSavedLayout(migrated);
        }
        // Open the welcome guide once per session for users who have not
        // finished or skipped it yet.
        //
        // The desktop shell is a dedicated app for asset management and video
        // generation, not the generic Octop console the guide introduces
        // (chat, experts, models, channels, knowledge bases, skill packages).
        // Those pages are not what the desktop user came for, so the guide
        // stays closed there. The entry in the account menu is kept, so the
        // guide can still be opened on demand.
        if (prefs.onboarding_completed) return;
        if (isDesktopShellContext()) {
          // Already inside the shell — the shell marker was on the URL or the
          // profile is a known desktop profile.
          return;
        }
        // The shell injects its bridges a moment after the page starts
        // loading, so the preference request can win that race and report a
        // plain browser. Wait for the shell to identify itself before opening
        // the guide; if it stays silent, this is an ordinary browser and the
        // guide opens.
        void resolveDesktopShellContext().then((inDesktopShell) => {
          if (cancelled || inDesktopShell) return;
          if (onboardingChecked.current) return;
          onboardingChecked.current = true;
          setOnboardingOpen(true);
        });
      })
      .catch((error) => {
        /* keep the local (or default) nav */
        logClientError("sidebar-nav", "migration.prefs_failed", error, {
          user_id: user.id,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [user]);
  const isRailCollapsed = collapsed && !isMobile;
  const desktopChrome = useDesktopChromeStyle();
  // macOS traffic lights sit above the brand; Windows already has its own
  // caption row, so the logo starts at the top of the rail.
  const reserveTrafficLightBand = desktopChrome === "mac";
  const wordmarkSrc = isDark
    ? withBase("/logo_horizontal_white.png")
    : withBase("/logo_horizontal_dark.png");

  const selectMinimalPane = useCallback(
    (pane: MinimalNavPane, opts?: { expand?: boolean }) => {
      setMinimalPane(pane);
      if (opts?.expand && collapsed) {
        onToggle();
      }
    },
    [collapsed, onToggle, setMinimalPane],
  );

  // Pane choice is user-controlled; do not flip 记录/设置 when the route changes.
  // Both records-open events map to the same pane switch in minimal mode.
  useEffect(() => {
    if (!isMinimal) return;
    const handler = () => {
      selectMinimalPane("records", { expand: true });
    };
    window.addEventListener(OPEN_NAV_RECORDS_EVENT, handler);
    window.addEventListener(EXPAND_CHAT_RAIL_EVENT, handler);
    return () => {
      window.removeEventListener(OPEN_NAV_RECORDS_EVENT, handler);
      window.removeEventListener(EXPAND_CHAT_RAIL_EVENT, handler);
    };
  }, [isMinimal, selectMinimalPane]);

  const handleNavigate = (path: string) => {
    // When navigating to /chat, preserve the current chatId in the URL so the
    // Chat component is not remounted (key stays the same) and the user stays
    // on their most recent conversation instead of seeing a blank welcome screen.
    if (
      path === "/chat" &&
      stripBase(window.location.pathname).startsWith("/chat/")
    ) {
      if (isMobile) onToggle();
      return;
    }
    navigate(path);
    if (isMobile) onToggle();
  };

  // Action rows run a job instead of opening a route.
  const handleNavAction = useCallback((action: NavAction) => {
    if (action === "video-rerender") {
      setReRenderOpen(true);
      return;
    }
    if (action === "video-breakdown") {
      setBreakdownOpen(true);
      return;
    }
    if (action === "video-narration") {
      setNarrationOpen(true);
    }
  }, []);

  const brandInner = (
    <>
      <img
        src={isRailCollapsed ? withBase("/pwa-192.png") : wordmarkSrc}
        alt="Octop"
        className={isRailCollapsed ? styles.brandMarkCollapsed : undefined}
        style={{
          height: isRailCollapsed ? 26 : isMobile ? 38 : 36,
          width: "auto",
          maxWidth: isRailCollapsed ? 36 : isMobile ? 190 : 160,
          objectFit: "contain",
          display: "block",
          flexShrink: 0,
        }}
      />
      {!isRailCollapsed && !isMobile && (
        /* Let the version badges shrink without squeezing the wordmark. */
        <div className={styles.brandMeta}>
          <CurrentVersionBadge isMobile={isMobile} />
        </div>
      )}
    </>
  );

  const userFooter = (
    <div
      className={styles.sidebarUser}
      style={{
        flexShrink: 0,
        // Collapsed avatar is centered, so its left gap is half the leftover
        // rail width. The same gap sits under it. 32px is `.accountAvatar`.
        padding: isRailCollapsed
          ? `10px 0 calc((max(${COLLAPSED_WIDTH}px, var(--window-controls-inset-start, 0px)) - 32px) / 2)`
          : "10px 12px",
        display: "flex",
        justifyContent: isRailCollapsed ? "center" : "stretch",
      }}
    >
      <AvatarDropdown
        user={user}
        onUserChange={setUser}
        placement="sidebar"
        compact={isRailCollapsed}
        onBeforeOpenSettings={isMobile && !collapsed ? onToggle : undefined}
        onCustomizeNav={() => setCustomizerOpen(true)}
        onOpenOnboarding={() => setOnboardingOpen(true)}
      />
    </div>
  );

  const customizer = (
    <SidebarNavCustomizer
      open={customizerOpen}
      userId={user?.id ?? null}
      catalog={catalog}
      layout={savedLayout}
      onClose={() => setCustomizerOpen(false)}
      onSaved={setSavedLayout}
    />
  );

  const onboarding = (
    <OnboardingGuide
      open={onboardingOpen}
      onClose={() => setOnboardingOpen(false)}
    />
  );

  const reRender = (
    <VideoReRenderModal
      open={reRenderOpen}
      onClose={() => setReRenderOpen(false)}
    />
  );

  const breakdown = (
    <VideoBreakdownModal
      open={breakdownOpen}
      onClose={() => setBreakdownOpen(false)}
    />
  );

  const narration = (
    <VideoNarrationModal
      open={narrationOpen}
      onClose={() => setNarrationOpen(false)}
    />
  );

  const primaryItems = navSections.find((section) => !section.id)?.items ?? [];
  const namedSections = navSections.filter((section) => section.id);
  const firstNamed = namedSections[0];
  const settingsPaneLabel = firstNamed ? navSectionLabel(firstNamed, t) : null;
  const groupedItems = namedSections.flatMap((section) =>
    section.id && isGroupCollapsed(section.id) ? [] : section.items,
  );

  useEffect(() => {
    if (isMinimal && !settingsPaneLabel && minimalPane === "settings") {
      setMinimalPane("records");
    }
  }, [isMinimal, settingsPaneLabel, minimalPane, setMinimalPane]);

  const handleToggleChatRail = useCallback(() => {
    if (onChatPath && chatSidebarOpen) {
      setChatSidebarOpen(false);
      return;
    }
    window.dispatchEvent(new Event(EXPAND_CHAT_RAIL_EVENT));
    setChatSidebarOpen(true);
    if (!onChatPath) navigate("/chat");
  }, [chatSidebarOpen, navigate, onChatPath, setChatSidebarOpen]);

  const paneToggle = settingsPaneLabel ? (
    <SidebarMinimalPaneToggle
      settingsLabel={settingsPaneLabel}
      minimalPane={minimalPane}
      collapsed={isRailCollapsed}
      onSelect={selectMinimalPane}
    />
  ) : null;

  const classicNavBody = isRailCollapsed ? (
    <>
      <SidebarCollapsedIconNav
        items={navSections.flatMap((section) => {
          if (section.id && isGroupCollapsed(section.id)) {
            return [];
          }
          return section.items;
        })}
        selectedKey={selectedKey}
        onNavigate={handleNavigate}
        onAction={handleNavAction}
        role={role}
        hasUpdate={hasUpdate}
        t={t}
      />
      <SidebarExternalApps isMobile={isMobile} collapsed />
    </>
  ) : (
    <>
      <NavList
        sections={navSections}
        selectedKey={selectedKey}
        onNavigate={handleNavigate}
        onAction={handleNavAction}
        onToggleChatRail={handleToggleChatRail}
        showChatRailToggle={showChatRailToggle}
        chatRailOpen={chatRailOpen}
        isMobile={isMobile}
        isGroupCollapsed={isGroupCollapsed}
        toggleGroup={toggleGroup}
      />
      <SidebarExternalApps isMobile={isMobile} />
    </>
  );

  const minimalNavBody = (
    <div className={styles.minimalNavBody}>
      {isRailCollapsed ? (
        <div style={{ flexShrink: 0 }}>
          <SidebarCollapsedIconNav
            items={primaryItems}
            selectedKey={selectedKey}
            onNavigate={handleNavigate}
            onAction={handleNavAction}
            role={role}
            hasUpdate={hasUpdate}
            t={t}
          />
          {paneToggle}
          {minimalPane === "settings" ? (
            <SidebarCollapsedIconNav
              items={groupedItems}
              selectedKey={selectedKey}
              onNavigate={handleNavigate}
              onAction={handleNavAction}
              role={role}
              hasUpdate={hasUpdate}
              t={t}
            />
          ) : null}
        </div>
      ) : (
        <>
          <div className={styles.minimalPrimaryBlock}>
            <NavList
              sections={navSections}
              selectedKey={selectedKey}
              onNavigate={handleNavigate}
              onAction={handleNavAction}
              isMobile={isMobile}
              isGroupCollapsed={isGroupCollapsed}
              toggleGroup={toggleGroup}
              sectionFilter="primary"
            />
            {paneToggle}
          </div>
          <div
            className={styles.minimalSettingsPane}
            hidden={minimalPane !== "settings"}
          >
            <NavList
              sections={navSections}
              selectedKey={selectedKey}
              onNavigate={handleNavigate}
              onAction={handleNavAction}
              isMobile={isMobile}
              isGroupCollapsed={isGroupCollapsed}
              toggleGroup={toggleGroup}
              sectionFilter="grouped"
              hideHeaderIds={
                firstNamed?.id ? new Set([firstNamed.id]) : undefined
              }
            />
            <SidebarExternalApps isMobile={isMobile} />
          </div>
        </>
      )}
      {/*
        Chat route: empty mount point — Chat portals live sessions here.
        Other routes: MinimalRecordsHost keeps expert/session nav available.
      */}
      <div
        id={CHAT_HISTORY_RAIL_ID}
        className={styles.minimalRecordsPane}
        hidden={isRailCollapsed || minimalPane !== "records"}
      >
        {!onChatPath ? <MinimalRecordsHost /> : null}
      </div>
    </div>
  );

  const navScrollBody = isMinimal ? minimalNavBody : classicNavBody;

  // Mobile: fixed overlay drawer
  if (isMobile) {
    return (
      <div
        className={styles.mobileDrawer}
        style={{
          position: "fixed",
          top: 0,
          bottom: 0,
          left: 0,
          height: "auto",
          width: EXPANDED_WIDTH,
          boxSizing: "border-box",
          paddingLeft: "env(safe-area-inset-left, 0px)",
          background: "var(--fn-sidebar-bg)",
          borderRight: "1px solid var(--fn-sidebar-border)",
          zIndex: 100,
          display: "flex",
          flexDirection: "column",
          transform: collapsed ? "translateX(-100%)" : "translateX(0)",
          transition: "transform 0.25s cubic-bezier(0.4, 0, 0.2, 1)",
          boxShadow: collapsed ? "none" : "4px 0 20px rgba(0,0,0,0.10)",
        }}
      >
        <div
          style={{
            // Match Header: iOS PWA draws under the status bar (#664).
            height: "calc(56px + env(safe-area-inset-top, 0px))",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "env(safe-area-inset-top, 0px) 12px 0 16px",
            boxSizing: "border-box",
            flexShrink: 0,
            gap: 8,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              minWidth: 0,
              flex: 1,
            }}
          >
            {brandInner}
          </div>
          <button
            type="button"
            onClick={onToggle}
            aria-label={t("nav.collapseSidebar")}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 32,
              height: 32,
              border: "none",
              borderRadius: "var(--fn-radius-md)",
              background: "transparent",
              color: "var(--fn-text-tertiary)",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <X size={16} strokeWidth={1.8} />
          </button>
        </div>

        <div
          style={{
            flex: 1,
            overflow:
              isMinimal && minimalPane === "records" ? "hidden" : "auto",
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
          }}
        >
          {navScrollBody}
        </div>

        <div
          style={{
            paddingBottom: "calc(8px + env(safe-area-inset-bottom, 0px))",
          }}
        >
          {userFooter}
          {customizer}
          {onboarding}
          {reRender}
          {breakdown}
          {narration}
        </div>
      </div>
    );
  }

  const navFoldLabel = t(
    collapsed ? "layout.expandNav" : "layout.collapseNav",
    collapsed ? "展开导航栏" : "收起导航栏",
  );
  const navFoldHint = `${navFoldLabel} (${railShortcutLabel(
    "toggle-nav",
    isMacPlatform(),
  )})`;
  const navFoldButton = !isRailCollapsed ? (
    <button
      type="button"
      className={styles.navFold}
      onClick={onNavFold ?? onToggle}
      aria-expanded={!collapsed}
      aria-label={navFoldLabel}
      aria-keyshortcuts={railShortcutAria("toggle-nav")}
      title={navFoldHint}
    >
      <PanelLeftClose size={16} strokeWidth={1.8} aria-hidden />
    </button>
  ) : null;

  // Desktop: custom sidebar with icon-only collapsed mode.
  // Expanded: fold control sits in the brand row, right of the version.
  // Collapsed: the seam's center chevron expands it, so the mark stays clear.
  return (
    <div className={styles.navRailHost}>
      <div
        className={styles.navRail}
        style={{
          width: isRailCollapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH,
          // On macOS the collapsed rail is the traffic-light column.
          // Icons, logo and footer center on it; the shell centers the
          // lights on the same line.
          minWidth: `max(${
            isRailCollapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH
          }px, var(--window-controls-inset-start, 0px))`,
          background: "var(--fn-sidebar-bg)",
          borderRight: "none",
          transition:
            "width 0.25s cubic-bezier(0.4, 0, 0.2, 1), min-width 0.25s cubic-bezier(0.4, 0, 0.2, 1)",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
          flexShrink: 0,
          alignSelf: "stretch",
          minHeight: 0,
        }}
      >
        {/* macOS only: room for the traffic lights. Windows caption is a
            separate full-width row above the shell, so no blank here. */}
        {reserveTrafficLightBand ? (
          <div className={styles.navChrome} aria-hidden />
        ) : null}
        <div
          className={cx(
            styles.brandRow,
            isRailCollapsed && styles.brandRowCollapsed,
          )}
        >
          {brandInner}
          {navFoldButton}
        </div>
        <div
          className={isRailCollapsed ? styles.navScrollCollapsed : undefined}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY:
              isMinimal && minimalPane === "records" ? "hidden" : "auto",
            overflowX: "hidden",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {navScrollBody}
        </div>

        {userFooter}
        {customizer}
        {onboarding}
        {reRender}
        {breakdown}
        {narration}
      </div>
    </div>
  );
}
