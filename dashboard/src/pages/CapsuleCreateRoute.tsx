import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Spin } from "antd";
import PageShell from "../layouts/PageShell";
import { useCurrentUser } from "../hooks/useCurrentUser";
import CapsuleCreateWorkbench from "./CapsuleCreate";

/**
 * Sidebar route wrapper for the original-video workbench.
 *
 * The workbench was written to be embedded in the local video wizard, so it
 * takes its context through props rather than reading it. This wrapper is the
 * only place that resolves that context for the standalone route:
 *
 * - `accountKey` — the signed-in user's id, the same source the wizard uses
 *   (`LocalVideoWizard` passes `currentUser.id`). It keys the per-account
 *   "last project" pointer in localStorage.
 * - `projectKey` — a stable per-route constant. The workbench resets itself
 *   whenever this value changes, so it must not change between renders.
 * - `onExit` — back to the wizard the entry was promoted from.
 *
 * The workbench component itself is used unchanged.
 */
export default function CapsuleCreateRoute() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const currentUser = useCurrentUser();

  const accountKey = useMemo(
    () => (currentUser ? String(currentUser.id) : "anonymous"),
    [currentUser],
  );
  // The workbench clears its in-flight work whenever this changes, so it has
  // to stay constant for the lifetime of the route.
  const projectKey = "capsule-create";

  if (!currentUser) {
    return (
      <PageShell title="" subtitle="">
        <Spin tip={t("localVideoWizard.loadingUser")} />
      </PageShell>
    );
  }

  return (
    <PageShell
      title={t("capsuleCreate.pageTitle")}
      subtitle={t("capsuleCreate.pageSubtitle")}
    >
      <CapsuleCreateWorkbench
        accountKey={accountKey}
        projectKey={projectKey}
        onExit={() => navigate("/local-video-wizard")}
      />
    </PageShell>
  );
}
