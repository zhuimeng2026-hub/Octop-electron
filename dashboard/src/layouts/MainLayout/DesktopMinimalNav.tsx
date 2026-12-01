import {
  AppstoreOutlined,
  PictureOutlined,
  ReloadOutlined,
  SettingOutlined,
  VideoCameraAddOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import { Button } from "antd";
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";

const navStyle: CSSProperties = {
  width: 200,
  flexShrink: 0,
  padding: 16,
  display: "flex",
  flexDirection: "column",
  gap: 16,
  overflowY: "auto",
};

const groupStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
};

const groupHeadingStyle: CSSProperties = {
  margin: "0 8px 4px",
  color: "var(--fn-text-secondary)",
  fontSize: 12,
  fontWeight: 600,
};

const entryStyle: CSSProperties = {
  width: "100%",
  height: 40,
  textAlign: "left",
  justifyContent: "flex-start",
};

const activeEntryStyle: CSSProperties = {
  ...entryStyle,
  color: "var(--ant-color-primary, var(--fn-color-primary))",
  background: "var(--fn-bg-secondary)",
  fontWeight: 600,
};

/** Compact navigation for the customer-facing desktop shell. */
export default function DesktopMinimalNav({
  currentPath,
  onNavigate,
  onReRender,
  onBreakdown,
  onExternalApps,
}: {
  currentPath: string;
  onNavigate: (path: string) => void;
  onReRender: () => void;
  onBreakdown: () => void;
  onExternalApps: () => void;
}) {
  const { t } = useTranslation();
  const startRoutes = [
    { path: "/local-video-wizard", label: "nav.videoProduction", icon: <VideoCameraOutlined /> },
    { path: "/local-library", label: "nav.localLibrary", icon: <PictureOutlined /> },
  ];
  const toolRoutes = [
    { path: "/video-environment", label: "nav.videoEnvironment", icon: <SettingOutlined /> },
  ];

  const renderRoute = ({ path, label, icon }: (typeof startRoutes)[number]) => {
    const active = currentPath === path;
    return (
      <Button
        key={path}
        type="text"
        icon={icon}
        aria-current={active ? "page" : undefined}
        onClick={() => onNavigate(path)}
        style={active ? activeEntryStyle : entryStyle}
      >
        {t(label)}
      </Button>
    );
  };

  return (
    <nav aria-label={t("nav.video")} style={navStyle}>
      <section aria-labelledby="desktop-minimal-start" style={groupStyle}>
        <h2 id="desktop-minimal-start" style={groupHeadingStyle}>{t("nav.minimalStart")}</h2>
        {startRoutes.map(renderRoute)}
      </section>

      <section aria-labelledby="desktop-minimal-tools" style={groupStyle}>
        <h2 id="desktop-minimal-tools" style={groupHeadingStyle}>{t("nav.minimalTools")}</h2>
        {toolRoutes.map(renderRoute)}
        <Button type="text" icon={<ReloadOutlined />} onClick={onReRender} style={entryStyle}>
          {t("nav.videoReRender")}
        </Button>
        <Button type="text" icon={<VideoCameraAddOutlined />} onClick={onBreakdown} style={entryStyle}>
          {t("nav.videoBreakdown")}
        </Button>
        <Button type="text" icon={<AppstoreOutlined />} onClick={onExternalApps} style={entryStyle}>
          {t("externalApps.groupLabel", "外部应用")}
        </Button>
      </section>
    </nav>
  );
}
