import { CAPSULE_CONVERSATION_CHANNEL, type RequestV1, type ReplyV1 } from "../shared/capsule-conversation";
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  IPC_CHANNELS,
  type CapsuleWorkspaceInfo,
  type CapsuleStoryboardInfo,
  type CapsuleSceneMediaInfo,
  type CapsuleShotInfo,
  type CapsuleEditAction,
  type CapsuleEditResult,
  type CapsuleAgentPlanResult,
  type CapsuleChangeCardsResult,
  type CapsuleStudioProfile,
  type ClientSettings,
  type DashboardUpdateResult,
  type ExternalAppConfig,
  type ExternalAppDiagnosis,
  type ExternalAppEntry,
  type ExternalAppInvokeOptions,
  type ExternalAppInvokeResult,
  type ExternalAppPresetInfo,
  type ExternalAppTool,
  type ManagedComponentInfo,
  type ManagedComponentInstallState,
  type ReaVideoExtrasInstallResult,
  type ReaVideoHistoryCleanupResult,
  type ExternalAppValidation,
  type IssuedSession,
  type LocalRemakeEditorAction,
  type LocalRemakeEditorResult,
  type OutputDirectorySettings,
  type OutputDirectoryValidation,
  type PlatformInfo,
  type UpdateCheckResult,
  type VideoBridgeAction,
  type VideoBridgeInfo,
  type WindowChromeTheme,
  type WsRelayEndpoint,
  type CapsuleBillingAck,
} from "../shared/ipc-contract";
import type {
  ActivityEvent,
  BillingBalanceResult,
  BillingCallStatusResult,
  BillingCompleteRequest,
  BillingCompleteResult,
  BillingConfigResult,
  BillingQuoteRequest,
  BillingQuoteResult,
  BillingResponse,
  BillingUsageRequest,
  OctopDesktopBillingBridge,
  UsagePage,
} from "../shared/billing-contract";

/**
 * Minimal, typed bridge exposed to the sandboxed renderer as ``window.octopDesktop``.
 * No raw ipcRenderer, no file system, no shell execution, no arbitrary URLs.
 */

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

/**
 * Read once and memoise: the relay binds before the window loads, so the value
 * cannot change during a launch, and URL builders call this from render paths
 * where awaiting is not an option.
 */
let wsEndpointCache: WsRelayEndpoint | null | undefined;

const bridge = {
  getPlatformInfo(): Promise<PlatformInfo> {
    return ipcRenderer.invoke(IPC_CHANNELS.getPlatformInfo);
  },
  openDirectoryPicker(): Promise<string | null> {
    return ipcRenderer.invoke(IPC_CHANNELS.openDirectoryPicker);
  },
  openFilePicker(): Promise<string | null> {
    return ipcRenderer.invoke(IPC_CHANNELS.openFilePicker);
  },
  rerenderResult: {
    checkWorkspace(appId: string, workspaceDir: string) {
      return ipcRenderer.invoke(IPC_CHANNELS.rerenderWorkspaceCheck, { appId, workspaceDir });
    },
    resolve(appId: string, workspaceDir: string, outputPath: string | undefined, startedAt: number, checks?: { baselineFingerprint?: string; expectedFingerprint?: string; baselineOnly?: boolean }): Promise<{ path: string; filename: string; size: number; modifiedAt: number; fingerprint: string; playbackUrl: string } | null> {
      return ipcRenderer.invoke(IPC_CHANNELS.rerenderResultResolve, { appId, workspaceDir, outputPath, startedAt, ...checks });
    },
    open(appId: string, workspaceDir: string, path: string, action: "play" | "reveal"): Promise<boolean> {
      return ipcRenderer.invoke(IPC_CHANNELS.rerenderResultOpen, { appId, workspaceDir, path, action });
    },
  },
  /**
   * The Capsule Cinema workspaces on this machine that can be re-rendered.
   *
   * The renderer cannot look at the filesystem, so the shell scans the studio's
   * own `output/` tree and reports the workspaces that carry a storyboard.
   */
  capsuleWorkspaces: {
    list(appId: string): Promise<CapsuleWorkspaceInfo[]> {
      return ipcRenderer.invoke(IPC_CHANNELS.capsuleWorkspacesList, appId);
    },
    /**
     * Whether a directory is a workspace the studio can re-render.
     *
     * A handoff may report a directory that holds no storyboard; the shell
     * checks, so the page can tell a real workspace from a bare folder.
     */
    check(appId: string, workspaceDir: string): Promise<boolean> {
      return ipcRenderer.invoke(IPC_CHANNELS.capsuleWorkspaceCheck, appId, workspaceDir);
    },
    /**
     * The shot list of a workspace.
     *
     * The renderer cannot look at the filesystem, so the shell reads the
     * storyboard and reports the shots. The user reviews them before the
     * studio spends anything on a render.
     */
    readStoryboard(appId: string, workspaceDir: string): Promise<CapsuleStoryboardInfo | null> {
      return ipcRenderer.invoke(IPC_CHANNELS.capsuleStoryboardRead, { appId, workspaceDir });
    },
    /**
     * One scene's media file.
     *
     * The renderer cannot look at the filesystem, so the shell resolves the
     * file inside the studio's output tree and hands over a URL for it.
     */
    readSceneMedia(
      appId: string,
      workspaceDir: string,
      path: string,
    ): Promise<CapsuleSceneMediaInfo | null> {
      return ipcRenderer.invoke(IPC_CHANNELS.capsuleSceneMediaRead, { appId, workspaceDir, path });
    },
    /**
     * The shots of a workspace.
     *
     * The studio regenerates one shot at a time, so the page has to know
     * which shots a workspace holds before it can offer to repair one.
     */
    shots(appId: string, workspaceDir: string): Promise<CapsuleShotInfo[]> {
      return ipcRenderer.invoke(IPC_CHANNELS.capsuleWorkspaceShots, appId, workspaceDir);
    },
  },
  reaVideoResult: {
    findRemakeWorkspace(appId: string, workspaceDir: string): Promise<{ appId: string; jobId: string; outDir: string } | null> {
      return ipcRenderer.invoke(IPC_CHANNELS.reaVideoFindRemakeWorkspace, { appId, workspaceDir });
    },
    open(appId: string, jobId: string, outDir: string, reportPath: string | undefined, action: "report" | "folder"): Promise<{ path: string; filename: string } | boolean | null> {
      return ipcRenderer.invoke(IPC_CHANNELS.reaVideoResultOpen, { appId, jobId, outDir, reportPath, action });
    },
    remakeProject(
      appId: string,
      jobId: string,
      outDir: string,
      action: "create" | "open",
      product?: { name: string; selling_points?: string[]; images: string[] } | null,
    ) {
      return ipcRenderer.invoke(IPC_CHANNELS.reaVideoRemakeProject, { appId, jobId, outDir, action, product });
    },
    localRemake(appId: string, jobId: string, outDir: string, request: LocalRemakeEditorAction, capsuleAppId?: string, billing?: CapsuleBillingAck): Promise<LocalRemakeEditorResult> {
      return ipcRenderer.invoke(IPC_CHANNELS.reaVideoLocalRemake, { appId, jobId, outDir, request, capsuleAppId, billing });
    },
  },
  onBackendReady(callback: (ready: { ok: boolean }) => void): () => void {
    return subscribe(IPC_CHANNELS.onBackendReady, callback);
  },
  /**
   * Report the page theme so the *native* window controls (traffic lights,
   * Windows caption buttons) match it. Linux draws its own square buttons and
   * drives them through ``windowControls``.
   */
  setWindowChrome(theme: WindowChromeTheme): void {
    ipcRenderer.send(IPC_CHANNELS.windowChromeTheme, theme);
  },
  /**
   * Linux caption buttons. The shell ignores these on macOS and Windows, where
   * the buttons stay native.
   */
  windowControls: {
    minimize(): void {
      ipcRenderer.send(IPC_CHANNELS.windowMinimize);
    },
    toggleMaximize(): void {
      ipcRenderer.send(IPC_CHANNELS.windowToggleMaximize);
    },
    close(): void {
      ipcRenderer.send(IPC_CHANNELS.windowClose);
    },
    isMaximized(): Promise<boolean> {
      return ipcRenderer.invoke(IPC_CHANNELS.windowIsMaximized);
    },
    onMaximizedChange(callback: (maximized: boolean) => void): () => void {
      return subscribe(IPC_CHANNELS.windowMaximized, callback);
    },
  },
  /**
   * Windows draws no native menu bar under the transparent caption, so the
   * page draws the titles and the submenus, then asks the shell to run a command.
   */
  windowsMenu: {
    model(): Promise<{
      titles: string[];
      menus: Array<Array<{ kind: "separator" } | { kind: "command"; id: string; label: string; accelerator: string | null }>>;
    } | null> {
      return ipcRenderer.invoke(IPC_CHANNELS.windowsMenuModel);
    },
    invoke(id: string): Promise<void> {
      return ipcRenderer.invoke(IPC_CHANNELS.windowsMenuInvoke, id);
    },
  },
  /**
   * Full screen hides the macOS traffic lights, so the page stops reserving
   * room for them. Fires only on change; the app never starts full screen.
   */
  onWindowFullscreenChange(callback: (fullscreen: boolean) => void): () => void {
    return subscribe(IPC_CHANNELS.windowChromeFullscreen, callback);
  },
  clientSettings: {
    get(): Promise<ClientSettings> {
      return ipcRenderer.invoke(IPC_CHANNELS.clientSettingsGet);
    },
    set(patch: Partial<ClientSettings>): Promise<ClientSettings> {
      return ipcRenderer.invoke(IPC_CHANNELS.clientSettingsSet, patch);
    },
  },
  /**
   * The output directory of the video tools.
   *
   * The renderer has no filesystem access, so the shell owns both the check
   * and the storage: the page asks it whether a directory is usable and
   * tells the user why it is not.
   */
  outputDirectory: {
    get(): Promise<OutputDirectorySettings> {
      return ipcRenderer.invoke(IPC_CHANNELS.outputDirectoryGet);
    },
    set(settings: OutputDirectorySettings): Promise<OutputDirectorySettings> {
      return ipcRenderer.invoke(IPC_CHANNELS.outputDirectorySet, settings);
    },
    validate(path: string): Promise<OutputDirectoryValidation> {
      return ipcRenderer.invoke(IPC_CHANNELS.outputDirectoryValidate, path);
    },
  },
  /**
   * Write a line into the shell's `desktop.log`.
   *
   * The renderer cannot write that file itself, and its console output dies
   * with the window — so the login chain reports its steps here and one file
   * then holds the whole sign-in. Fire-and-forget: a failed write must never
   * disturb the page.
   */
  log(level: "info" | "error", message: string): void {
    void ipcRenderer.invoke(IPC_CHANNELS.logWrite, level, message);
  },
  /**
   * Where to dial WebSockets (§5.2). ``null`` when the shell has no relay, in
   * which case the Dashboard keeps deriving the address from the page origin.
   */
  wsEndpoint(): WsRelayEndpoint | null {
    if (wsEndpointCache === undefined) {
      wsEndpointCache = (ipcRenderer.sendSync(IPC_CHANNELS.wsEndpoint) as WsRelayEndpoint | null) ?? null;
    }
    return wsEndpointCache;
  },
  checkForUpdates(): Promise<UpdateCheckResult> {
    return ipcRenderer.invoke(IPC_CHANNELS.checkForUpdates);
  },
  /**
   * Check for a new Dashboard bundle (front-end only, §13 M4).
   *
   * Takes no arguments on purpose: the shell re-reads the manifest itself, so
   * the page cannot point the download at another host.
   */
  checkDashboardUpdate(): Promise<DashboardUpdateResult> {
    return ipcRenderer.invoke(IPC_CHANNELS.dashboardUpdateCheck);
  },
  installUpdate(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.installUpdate);
  },
  /**
   * Configured external applications (CLI / MCP).
   *
   * The renderer edits a config list; the shell resolves the paths, validates
   * them and runs the entry. No path or command is executed from the
   * renderer side.
   */
  externalApps: {
    capsuleEdit(appId: string, workspaceDir: string, request: CapsuleEditAction): Promise<CapsuleEditResult> {
      return ipcRenderer.invoke(IPC_CHANNELS.capsuleEdit, { appId, workspaceDir, request });
    },
    capsuleAgentPlan(appId: string, workspaceDir: string, intent: string, selectedShotId?: string, token?: string, billing?: CapsuleBillingAck): Promise<CapsuleAgentPlanResult> {
      return ipcRenderer.invoke(IPC_CHANNELS.capsuleAgentPlan, { appId, workspaceDir, intent, selectedShotId, token, billing });
    },
    /**
     * Read-only multi-shot change-card planning.
     *
     * Never invokes a paid tool: it only reads the project and asks the
     * model what should change.
     */
    capsuleAgentChangeCards(appId: string, workspaceDir: string, intent: string, token?: string, billing?: CapsuleBillingAck): Promise<CapsuleChangeCardsResult> {
      return ipcRenderer.invoke(IPC_CHANNELS.capsuleAgentChangeCards, { appId, workspaceDir, intent, token, billing });
    },
    /** What the studio can do on this machine; read-only and free. */
    capsuleStudioProfile(appId: string): Promise<CapsuleStudioProfile> {
      return ipcRenderer.invoke(IPC_CHANNELS.capsuleStudioProfile, appId);
    },
    list(): Promise<ExternalAppEntry[]> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsList);
    },
    save(entry: ExternalAppConfig): Promise<ExternalAppEntry[]> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsSave, entry);
    },
    remove(id: string): Promise<ExternalAppEntry[]> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsDelete, id);
    },
    /** Check a directory the user picked, before it is saved. */
    validate(path: string): Promise<ExternalAppValidation> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsValidate, path);
    },
    invoke(
      id: string,
      options?: ExternalAppInvokeOptions,
    ): Promise<ExternalAppInvokeResult> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsInvoke, id, options ?? {});
    },
    /**
     * Close the live MCP session of one entry.
     *
     * Called after a component was upgraded: the cached session keeps the
     * old process (and therefore the old code) alive, so a capability probe
     * right after the upgrade would still report the previous version.
     */
    closeSession(id: string): Promise<boolean> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsCloseSession, id);
    },
    /** Tools exposed by an MCP-backed entry. */
    tools(id: string): Promise<ExternalAppTool[]> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsTools, id);
    },
    /**
     * Clear the breakdown history rea-video keeps under its project root.
     *
     * The records of the finished breakdowns go; the running one stays, and
     * the results on disk are not touched.
     */
    clearReaVideoHistory(id: string): Promise<ReaVideoHistoryCleanupResult> {
      return ipcRenderer.invoke(IPC_CHANNELS.reaVideoClearHistory, id);
    },
    /** Connection diagnostics: handshake + tool capability probe. */
    diagnose(id: string): Promise<ExternalAppDiagnosis> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsDiagnose, id);
    },
    /** Where the known applications live on this machine. */
    presets(): Promise<ExternalAppPresetInfo[]> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsPresets);
    },
    managed(): Promise<ManagedComponentInfo[]> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsManaged);
    },
    /** Fetch a managed component from the distribution repository. */
    installManaged(id: string, token?: string): Promise<ManagedComponentInstallState> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsManagedInstall, id, token);
    },
    /** The installation state of the managed components, for progress. */
    managedInstallStatus(): Promise<ManagedComponentInstallState[]> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsManagedInstallStatus);
    },
    /**
     * Fill rea-video's OCR/ASR extras from the distribution point with the
     * server-provided read-only token (no pip, no public index).
     */
    installReaVideoExtras(token?: string): Promise<ReaVideoExtrasInstallResult> {
      return ipcRenderer.invoke(IPC_CHANNELS.externalAppsInstallExtras, token);
    },
    reaVideo: {
      start(input: Record<string, unknown>): Promise<unknown> {
        return ipcRenderer.invoke(IPC_CHANNELS.reaVideoStart, input);
      },
      status(taskId: string): Promise<unknown> {
        return ipcRenderer.invoke(IPC_CHANNELS.reaVideoStatus, taskId);
      },
      cancel(taskId: string): Promise<unknown> {
        return ipcRenderer.invoke(IPC_CHANNELS.reaVideoCancel, taskId);
      },
    },
  },
  /**
   * Device session (§7 accounts). The renderer can ask for a JWT, but the
   * credential behind it never crosses this bridge.
   */
  session: {
    register(accessToken: string): Promise<boolean> {
      return ipcRenderer.invoke(IPC_CHANNELS.sessionRegister, accessToken);
    },
    renew(): Promise<IssuedSession | null> {
      return ipcRenderer.invoke(IPC_CHANNELS.sessionRenew);
    },
    revoke(accessToken: string): Promise<boolean> {
      return ipcRenderer.invoke(IPC_CHANNELS.sessionRevoke, accessToken);
    },
  },
  // T-008 政务微短剧 dramaV1 bridge (B group). Mounted on octopDesktop so the
  // page's `getDesktopBridge()?.dramaV1` finds it (and stops falling back to
  // its local mock). Each method maps to one IPC method call; the shell
  // resolves the account internally and returns a DramaResponse envelope.
  dramaV1: {
    capabilities(): Promise<unknown> {
      return ipcRenderer.invoke(IPC_CHANNELS.dramaV1Request, "capabilities");
    },
    generateStory(key: { project: unknown; question: string }): Promise<unknown> {
      return ipcRenderer.invoke(IPC_CHANNELS.dramaV1Request, "generateStory", key);
    },
    save(project: unknown): Promise<unknown> {
      return ipcRenderer.invoke(IPC_CHANNELS.dramaV1Request, "save", project);
    },
    load(key: { project_id: string; episode_id: string }): Promise<unknown> {
      return ipcRenderer.invoke(IPC_CHANNELS.dramaV1Request, "load", key);
    },
    submit(project: unknown): Promise<unknown> {
      return ipcRenderer.invoke(IPC_CHANNELS.dramaV1Request, "submit", project);
    },
    getJob(key: { job_id: string }): Promise<unknown> {
      return ipcRenderer.invoke(IPC_CHANNELS.dramaV1Request, "getJob", key);
    },
    cancel(key: { job_id: string }): Promise<unknown> {
      return ipcRenderer.invoke(IPC_CHANNELS.dramaV1Request, "cancel", key);
    },
    pause(key: { job_id: string }): Promise<unknown> {
      return ipcRenderer.invoke(IPC_CHANNELS.dramaV1Request, "pause", key);
    },
    resume(key: { job_id: string }): Promise<unknown> {
      return ipcRenderer.invoke(IPC_CHANNELS.dramaV1Request, "resume", key);
    },
    preview(key: { job_id: string; revision: number }): Promise<unknown> {
      return ipcRenderer.invoke(IPC_CHANNELS.dramaV1Request, "preview", key);
    },
    deliver(key: { job_id: string; revision: number }): Promise<unknown> {
      return ipcRenderer.invoke(IPC_CHANNELS.dramaV1Request, "deliver", key);
    },
  },
  // WeChat SSO (S7). This must be the ONLY exposeInMainWorld("octopDevSso")
  // call: Electron throws on a duplicate key and keeps the FIRST API bound,
  // so a later "fixed" bridge would never reach the renderer.
  octopDevSso: {
    request(kind: string): Promise<string> {
      return ipcRenderer.invoke(IPC_CHANNELS.ssoRequest, kind);
    },
  },
} as const;

export type OctopDesktopBridge = typeof bridge;

contextBridge.exposeInMainWorld("octopCapsuleCreate", {
  invoke(token: string, request: unknown): Promise<unknown> {
    return ipcRenderer.invoke("octop:capsule-create:v2", token, request);
  },
});
contextBridge.exposeInMainWorld("octopCapsuleConversation", {
  invoke(request: RequestV1): Promise<ReplyV1> {
    return ipcRenderer.invoke(CAPSULE_CONVERSATION_CHANNEL, request);
  },
});
contextBridge.exposeInMainWorld("octopDesktop", bridge);
contextBridge.exposeInMainWorld("octopDevSso", bridge.octopDevSso);

// OCTOP-APP-1 billing surface. Versioned separately from the shell bridge: the
// ticket, the relay and all billing rules live in main, the page only submits
// business messages with its own JWT and renders the structured result.
const billingBridge: OctopDesktopBillingBridge = {
  version: 1,
  getLlmConfig(token: string): Promise<BillingResponse<BillingConfigResult>> {
    return ipcRenderer.invoke(IPC_CHANNELS.llmConfigGet, token);
  },
  getBalance(token: string): Promise<BillingResponse<BillingBalanceResult>> {
    return ipcRenderer.invoke(IPC_CHANNELS.creditsBalanceGet, token);
  },
  quote(token: string, request: BillingQuoteRequest): Promise<BillingResponse<BillingQuoteResult>> {
    return ipcRenderer.invoke(IPC_CHANNELS.creditsQuote, token, request);
  },
  complete(token: string, request: BillingCompleteRequest): Promise<BillingResponse<BillingCompleteResult>> {
    return ipcRenderer.invoke(IPC_CHANNELS.llmComplete, token, request);
  },
  getCallStatus(token: string, callId: string): Promise<BillingResponse<BillingCallStatusResult>> {
    return ipcRenderer.invoke(IPC_CHANNELS.creditsCallGet, token, callId);
  },
  listUsage(token: string, request?: BillingUsageRequest): Promise<BillingResponse<UsagePage>> {
    return ipcRenderer.invoke(IPC_CHANNELS.creditsUsageList, token, request ?? {});
  },
  reportActivity(token: string, event: ActivityEvent): Promise<BillingResponse<{ accepted: true }>> {
    return ipcRenderer.invoke(IPC_CHANNELS.appActivityReport, token, event);
  },
};
contextBridge.exposeInMainWorld("octopDesktopBilling", billingBridge);

// The dashboard's video page calls this bridge directly. Keep its shape stable
// with the retired Go shell: version + environmentVersion + request(action).
const videoInfo = ipcRenderer.sendSync(IPC_CHANNELS.videoBridgeInfo) as VideoBridgeInfo;
const videoBridge = {
  version: videoInfo.version,
  outputBatchVersion: videoInfo.outputBatchVersion,
  minimalMode: videoInfo.minimalMode,
  environmentVersion: videoInfo.environmentVersion,
  environmentInstallerURL: videoInfo.environmentInstallerURL,
  request<T = unknown>(action: VideoBridgeAction, payload: Record<string, unknown> = {}): Promise<T> {
    return ipcRenderer.invoke(IPC_CHANNELS.videoRequest, action, payload);
  },
} as const;
contextBridge.exposeInMainWorld("octopDesktopVideo", videoBridge);

// The Dashboard asks the shell to install an optional Python runtime shard when
// the server answers FEATURE_DEPS_MISSING (S7: render-worker deps only, never a
// local backend). Shape matches dashboard/src/vite-env.d.ts: version + request.
const runtimeBridge = {
  version: 1,
  request<T = unknown>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
    return ipcRenderer.invoke(IPC_CHANNELS.runtimeRequest, action, payload);
  },
} as const;
contextBridge.exposeInMainWorld("octopDesktopRuntime", runtimeBridge);

// The product-library page calls this bridge directly. The material bytes and
// their classification live on this machine; the page only ever passes its
// bearer token so the shell can resolve the owner.
const libraryBridge = {
  version: 1,
  renderTargetsVersion: 1,
  request<T = unknown>(
    action: string,
    token: string,
    payload: Record<string, unknown> = {},
  ): Promise<T> {
    return ipcRenderer.invoke(IPC_CHANNELS.libraryRequest, action, token, payload);
  },
} as const;
contextBridge.exposeInMainWorld("octopDesktopLibrary", libraryBridge);

// The failure page's Retry lives in this same window (the splash is not a
// second BrowserWindow). Restart stays off `octopDesktop`. The channel string
// matches `EARLY_IPC.restart`; importing that module would split this preload.
contextBridge.exposeInMainWorld("octopShell", {
  restart(): void {
    ipcRenderer.send("octop:early-restart");
  },
  /**
   * A real, orderly exit. The crash page needs it because the shell stays
   * alive after a renderer crash — otherwise "退出应用" would only close the
   * window and leave the process running with nothing on screen.
   */
  quit(): void {
    ipcRenderer.send("octop:early-quit");
  },
});

