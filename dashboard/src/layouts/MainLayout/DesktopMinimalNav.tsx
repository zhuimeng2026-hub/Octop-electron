import { Button } from "antd";
import { useTranslation } from "react-i18next";
import AvatarDropdown from "../../components/AvatarDropdown";
import {
  useCurrentUser,
  useSetCurrentUser,
} from "../../hooks/useCurrentUser";

/**
 * The compact navigation of the customer-facing desktop shell.
 *
 * The full sidebar (`layouts/Sidebar.tsx`) is not rendered in minimal mode, so
 * every entry the customer needs has to exist here too. Keeping this list in
 * its own component makes that contract testable: the shell's whole product
 * surface — navigation rows plus the account footer — lives here.
 */
export default function DesktopMinimalNav({
  currentPath,
  onNavigate,
  onReRender,
  onBreakdown,
  onExternalApps,
}: {
  /** The route currently shown, used to mark the active row. */
  currentPath: string;
  /** Navigate to one of the route entries. */
  onNavigate: (path: string) => void;
  /** Open the re-render dialog. */
  onReRender: () => void;
  /** Open the video-breakdown dialog. */
  onBreakdown: () => void;
  /** Open the external-application drawer. */
  onExternalApps: () => void;
}) {
  const { t } = useTranslation();
  const user = useCurrentUser();
  const setUser = useSetCurrentUser();

  return (
    <nav
      aria-label={t("nav.video")}
      style={{
        width: 200,
        flexShrink: 0,
        padding: 16,
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      {[
        ["/local-video-wizard", "nav.videoProduction"],
        ["/local-library", "nav.localLibrary"],
        ["/video-environment", "nav.videoEnvironment"],
      ].map(([path, label]) => (
        <Button
          key={path}
          type={currentPath === path ? "primary" : "text"}
          aria-current={currentPath === path ? "page" : undefined}
          onClick={() => onNavigate(path)}
          style={{ textAlign: "left", justifyContent: "flex-start" }}
        >
          {t(label)}
        </Button>
      ))}
      {/* Action row: re-renders through the Capsule Cinema MCP server
          instead of opening a route. The full sidebar (sidebarNav.tsx)
          carries the same entry, but the customer shell renders this
          compact nav, so the entry has to exist here too. */}
      <Button
        type="text"
        onClick={onReRender}
        style={{ textAlign: "left", justifyContent: "flex-start" }}
      >
        {t("nav.videoReRender")}
      </Button>
      {/* Action row: breaks a video down shot by shot through the
          rea-video MCP server instead of opening a route. */}
      <Button
        type="text"
        onClick={onBreakdown}
        style={{ textAlign: "left", justifyContent: "flex-start" }}
      >
        {t("nav.videoBreakdown")}
      </Button>
      {/* The external-application group (and the drawer that edits
          it) lives in Sidebar.tsx, which the customer shell does not
          render. Without this entry the user cannot configure the
          apps the two rows above depend on. */}
      <Button
        type="text"
        onClick={onExternalApps}
        style={{ textAlign: "left", justifyContent: "flex-start" }}
      >
        {t("externalApps.groupLabel", "外部应用")}
      </Button>
      {/* The full Sidebar owns the signed-in account footer. This nav replaces
          it in the desktop shell, so mount the same trigger here — otherwise
          the user's name and avatar vanish after login. */}
      <div style={{ marginTop: "auto", paddingTop: 12 }}>
        <AvatarDropdown
          user={user}
          onUserChange={setUser}
          placement="sidebar"
        />
      </div>
    </nav>
  );
}
