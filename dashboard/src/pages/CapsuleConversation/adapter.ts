import {
  getCapsuleConversationBridge,
  type CapsuleConversationBridge,
} from "../../utils/desktopBridge";
import { createDevSampleConversationBridge } from "./devSampleBridge";

export type CapsuleConversationAdapterSource = "desktop" | "dev-sample";

export interface CapsuleConversationAdapter {
  bridge: CapsuleConversationBridge;
  source: CapsuleConversationAdapterSource;
}

/**
 * Pick the bridge the page talks to.
 *
 * The real preload surface always wins. When it is missing, only a dev build
 * may load the identical local sample; a production build gets null so the
 * page can show "unavailable" and offer the original wizard instead.
 */
export function resolveCapsuleConversationAdapter(
  isDev: boolean,
): CapsuleConversationAdapter | null {
  const bridge = getCapsuleConversationBridge();
  if (bridge) return { bridge, source: "desktop" };
  if (isDev)
    return {
      bridge: createDevSampleConversationBridge(),
      source: "dev-sample",
    };
  return null;
}
