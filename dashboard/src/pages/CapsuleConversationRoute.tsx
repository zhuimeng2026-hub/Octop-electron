import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Spin } from "antd";
import PageShell from "../layouts/PageShell";
import { useCurrentUser } from "../hooks/useCurrentUser";
import CapsuleConversation from "./CapsuleConversation";

/**
 * Sidebar route wrapper for the real LLM-assisted conversational surface.
 *
 * Like {@link ../CapsuleCreateRoute}, this only resolves the context the
 * conversation component expects as props:
 *
 * - `accountKey` — the signed-in user's id, used for per-account project
 *   restore and session invalidation.
 * - `projectKey` — a stable per-route constant; the conversation clears its
 *   selection and session whenever it changes.
 * - `productId` / `assetIds` — empty. These carry an explicit product pick
 *   made in the local video wizard; arriving from the sidebar there is no
 *   such pick, so the conversation runs in its text-only mode. The wizard's
 *   own entry point still passes them through.
 * - `onExit` — back to the wizard the entry was promoted from.
 */
export default function CapsuleConversationRoute() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const currentUser = useCurrentUser();

  // Referenced so the account switch invalidates the conversation the same
  // way it does inside the wizard.
  const accountKey = useMemo(
    () => (currentUser ? String(currentUser.id) : "anonymous"),
    [currentUser],
  );
  // The conversation resets its selection and session whenever this changes,
  // so it has to stay constant for the lifetime of the route.
  const projectKey = `capsule-conversation:${accountKey}`;

  if (!currentUser) {
    return (
      <PageShell title="" subtitle="">
        <Spin tip={t("localVideoWizard.loadingUser")} />
      </PageShell>
    );
  }

  return (
    <PageShell
      title={t("capsuleConversation.pageTitle")}
      subtitle={t("capsuleConversation.pageSubtitle")}
    >
      <CapsuleConversation
        accountKey={accountKey}
        projectKey={projectKey}
        productId=""
        assetIds={[]}
        onExit={() => navigate("/local-video-wizard")}
      />
    </PageShell>
  );
}
