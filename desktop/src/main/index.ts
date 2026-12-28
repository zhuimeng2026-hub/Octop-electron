import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  protocol,
  screen,
  shell,
  Tray,
  type NativeImage,
  type WebContents,
} from "electron";
import { execFileSync } from "node:child_process";
import { constants as fsConstants, existsSync, promises as fs } from "node:fs";
import { type as osType, release as osRelease } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

import {
  IPC_CHANNELS,
  SHELL_CONTRACT_VERSION,
  type ClientSettings,
  type DashboardUpdateResult,
  type ExternalAppConfig,
  type ExternalAppEntry,
  type IssuedSession,
  type LocalRemakeEditorResult,
  type OutputDirectorySettings,
  type OutputDirectoryValidation,
  type PlatformInfo,
  type UpdateCheckResult,
} from "../shared/ipc-contract";
import { resolveAppVersion } from "./app-version";
import { DEV_PARENT_PID_ENV, isProcessAlive, watchParentProcess } from "./dev/parent-watch";
import { DEV_LOCK_BUSY_EXIT_CODE, DEV_RELAUNCH_EXIT_CODE, DEV_RESTART_MARKER_ENV, watchDevRestart } from "./dev/dev-restart";
import { desktopLog, installDesktopLog } from "./log/desktop-log";
import { sanitizeRendererLog } from "./log/renderer-log";
import { DeviceCredentialStore } from "./session/device-credential";
import { DeviceSessionClient } from "./session/device-session";
import { requestDesktopSso } from "./dev-sso";
import { safeStorageCipher, warnIfKeychainUnavailable } from "./session/safe-storage-cipher";
import { ClientSettingsStore, defaultClientSettingsPath } from "./storage/client-settings";
import {
  OutputDirectoryStore,
  checkPayloadOutputDir,
  defaultOutputDirectoryPath,
  validateOutputDirectory,
} from "./storage/output-directory";
import {
  prepareWindowsGreenPaths,
  windowsGreenEnvironment,
  resolveAppDataDir,
  resolveUserDataRedirect,
  windowsGreenPaths,
} from "./storage/app-data-dir";
import { ExternalAppManager } from "./external-apps/manager";
import { ComponentInstaller, readCnbToken } from "./external-apps/component-installer";
import { capsuleRemakeProject, findCapsuleRemakeRunner, findCapsuleRemakeWorkspaceJob } from "./external-apps/capsule-remake-project";
import { applyLocalRemakeProduct, applyLocalRemakeProductToAll, importLocalRemakeAsset, LocalRemakeError, localRemakeOutput, localRemakeVersionOutput, nextLocalRemakeVersion, readLocalRemake, renderLocalRemake, saveLocalRemake } from "./external-apps/local-remake";
import { buildRemakeEditMessages, planRemakeEditsWithModel, planRemakeEditsWithRules, summaryFromDraft } from "./external-apps/remake-edit-planner";
import { planCapsuleEdit, type CapsuleSnapshot } from "./external-apps/capsule-agent";
import {
  buildChangeCardsMessages,
  changeShotsFromSnapshot,
  describeModelFailure,
  planChangeCardsWithModel,
  planChangeCardsWithRules,
  type CapsuleChangeCardsInput,
  type CapsuleChangeCardsModelFailure,
} from "./external-apps/capsule-change-cards";
import { readCapsuleStudioProfile } from "./external-apps/capsule-profile";
import { ReaVideoClient } from "./external-apps/rea-video-client";
import {
  CAPSULE_CINEMA_COMPONENT_MANIFEST,
  ManagedComponentRegistry,
  readManagedComponentDeveloperOverrides,
  REA_VIDEO_COMPONENT_MANIFEST,
} from "./external-apps/managed-registry";
import { newExternalAppId } from "./external-apps/ids";
import { resolveExternalAppEntry } from "./external-apps/entry-resolution";
import { isReaVideoApp, reaVideoEntries } from "./external-apps/rea-video-entries";
import { fetchComponentDownloadConfig } from "./external-apps/component-download";
import { installReaVideoExtras } from "./external-apps/rea-video-extras";
import {
  isCapsuleCinemaEntry,
  isReaVideoEntry,
  planToolModel,
} from "./external-apps/runtime-model";
import { BillingService, safeLogId } from "./billing/service";
import { LoopbackAdaptorManager } from "./billing/loopback-adaptor";
import { registerBillingIpc } from "./billing/billing-ipc";
import { loadOrCreateInstallationId } from "./billing/installation";
import {
  OCTOP_ERROR_CODES,
  messagesFingerprint,
  normalizeTaskBudgetAck,
  type BillingCallInfo,
  type BudgetQuote,
  type LlmMessage,
} from "../shared/billing-contract";
import {
  buildCapsulePlanMessages,
  planCapsuleEditWithModel,
  type CapsuleLlmCredentials,
} from "./external-apps/capsule-agent-llm";
import type { LlmCompleter } from "./external-apps/llm-completion";
import { ExternalAppStore, defaultExternalAppsPath } from "./external-apps/store";
import { validatePath } from "./external-apps/validate";
import { readLoginShellEnv, resolveOctopHome } from "./supervisor/shell-env";
import {
  resolveBundledDashboardDir,
  portableZipName,
  type BundledPortable,
  type LocalRuntime,
} from "./supervisor/runtime-extractor";
import { RuntimeInstallError, type RuntimeErrorCode } from "./runtime/types";
import { runtimeCacheDir, runtimeInstallRoot, runtimeReady } from "./runtime/download";
import { bundledActive, resolveActiveDashboard } from "./dashboard-update/resolver";
import { DashboardUpdateManager, INITIAL_CHECK_DELAY_MS } from "./dashboard-update/manager";
import { readState } from "./dashboard-update/state";
import { getRuntimeManager, RuntimeManager, runtimePlatform, setRuntimeManager } from "./runtime/manager";
import { sha256File } from "./supervisor/sha256";
import { contentTypeFor, isExternalLink, resolveDashboardFile, resolveStaticPath } from "./protocol/static-handler";
import { isApiPath, sanitizeForwardHeaders, toBackendUrl } from "./protocol/stream-proxy";
import { createBackendTransport } from "./protocol/backend-session";
import type { BackendTransport } from "./protocol/backend-transport";
import { serveDrop } from "./drop/protocol";
import { parseWsUpstream, WsRelay } from "./protocol/ws-relay";
import {
  channelHeadTag,
  manifestFromDownloadsResponse,
  platformAssetKey,
  selectRelease,
  type DownloadManifest,
  type SelectedRelease,
} from "./update/update-coordinator";
import { downloadToFile } from "./update/download";
import { installUpdate, type InstallOutcome, type InstallerKind } from "./update/installer";
import {
  VideoEnvironmentManager,
  resolveVideoRuntimeDir,
} from "./video/environment";
import { VideoJobManager, streamVideoFile } from "./video/job-manager";
import { firstNonEmpty } from "./video/urls";
import { CAPSULE_CONVERSATION_CHANNEL, type ReplyV1 } from "../shared/capsule-conversation";
import { runCapsuleConversation } from "./video/capsule-conversation";
import { registerVideoBridgeIpc } from "./video/bridge-ipc";
import { registerLibraryBridgeIpc } from "./library/bridge-ipc";
import { registerDramaBridgeIpc } from "./micro-drama/bridge-ipc";
import { DramaBridge } from "./micro-drama/bridge";
import { DramaStore } from "./micro-drama/store";
import { BillingLedger } from "./micro-drama/billing";
import type { DeliverySpec } from "./micro-drama/delivery";
import { defaultLicenseRegistry } from "./micro-drama/delivery";
import { checkRerenderWorkspace, isPathInside, resolveRerenderResult } from "./video/rerender-result";
import {
  isCreationWorkspace,
  isCapsuleWorkspace,
  listCapsuleWorkspaces,
} from "./video/capsule-workspaces";
import { readCapsuleStoryboard } from "./video/storyboard";
import { resolveSceneMedia } from "./video/scene-media";
import { listCapsuleShots } from "./video/capsule-shots";
import { verifiedLibraryOwner } from "./library/owner-cache";
import { videoDurationSpec } from "./video/capsule-create-planner";
import { creationProducer, reconcileProduction } from "./video/capsule-create-production";
import { creationRequest } from "./video/capsule-create";
import { resolveCreationLibrary } from "./video/capsule-conversation-library";
import { userVideoJobsRoot } from "./storage/user-data-root";
import { LocalLibraryStore } from "./library/store";
import {
  jobStatus as libraryJobStatus,
  renderLocal as libraryRenderLocal,
  resolveStream as resolveLibraryStream,
  saveLocal as librarySaveLocal,
} from "./library/render";
import {
  dashboardDevOrigin,
  readDashboardDev,
  startDashboardDevServer,
  stopDashboardDevServer,
} from "./dev/dashboard-dev-server";
import {
  formatAboutDetail,
  formatAboutOs,
  resolveGitStamp,
  windowsInstallScope,
} from "./windows/about-info";
import {
  windowsApplicationMenu,
  windowsMenuCommandId,
  windowsMenuModel,
  type WindowsMenuCommandId,
} from "./windows/app-menu";
import { createEarlyWindow } from "./windows/early-window";
import { hasRendererCrashed, isQuitRequestedByUser } from "./windows/crash-watch";
import { runDesktopSso } from "./sso/desktop-sso";
import { DESKTOP_SSO_KIND, SsoError } from "./sso/sso-url";
import { hostUnavailableReason, isHostUnavailable, preloadWebView2Sso, runWebView2Sso, type HostUnavailableReason } from "./sso/webview2-sso";
import { createMainWindow, installDashboardGuards } from "./windows/main-window";
import { DEFAULT_WINDOW_SIZE, MIN_WINDOW_SIZE } from "./windows/size";
import type { EarlyWindow } from "./windows/early-window";
import { isWindowOnScreen, presentWindows, shouldKeepWindowOnClose } from "./windows/present";
import {
  shouldInstallSystemTray,
  trayExecutableFallback,
  trayIconCandidates,
  trayIconImagePath,
  trayMenuLabels,
  WINDOWS_APP_USER_MODEL_ID,
} from "./windows/tray";
import {
  applyNativeTheme,
  applyWindowChromeTheme,
  concealWindowsMenuBar,
  dashboardEntryUrl,
  DASHBOARD_THEME_QUERY,
  isAppNavigation,
  PACKAGED_APP_ORIGIN,
  parseWindowChromeTheme,
  remoteAppOrigin,
  resolveBackendUrl,
  resolveRemoteDashboardUrl,
  resolveWindowChromeTheme,
  usesCaptionOverlay,
  windowBackground,
} from "./windows/chrome";

/** Baked at build time; a runtime env var may still override it. */
declare const VIDEO_COMPONENTS_URL: string;
/** The Remotion renderer catalog, baked at build time. */
declare const REMOTION_COMPONENTS_URL: string;
/** Runtime shard manifest URL (or base URL). Version-decoupled by design. */
declare const RUNTIME_MANIFEST_URL: string;

const UPDATE_ENDPOINT = "https://octop.cloud/api/downloads";
/**
 * Update channel of the video client.
 *
 * The Blender Octop app shares the same downloads host, so the video shell
 * names its own channel and never adopts an Octop release built for Blender.
 */
const UPDATE_CHANNEL = "octop-video";

function updateManifestUrl(): string {
  const separator = UPDATE_ENDPOINT.includes("?") ? "&" : "?";
  return UPDATE_ENDPOINT + separator + "channel=" + encodeURIComponent(UPDATE_CHANNEL);
}

/**
 * Whole-shell in-app updates are for packaged macOS/Linux builds only.
 * Windows ships as a green package (manual unzip) and unpackaged dev runs must
 * never fetch or launch a release installer from the legacy download endpoint.
 */
function shellUpdateDisabledReason(): "dev" | "windows_green" | null {
  if (!app.isPackaged) return "dev";
  if (process.platform === "win32") return "windows_green";
  return null;
}
// Packaged renderer origin. Local dev replaces this with the Vite origin before
// the relay starts, and the relay accepts upgrades only from that origin (§5.2).
const WINDOW_ORIGIN = "octop://app";
const PRELOAD_PATH = join(__dirname, "../preload/index.js");
const rerenderVideoCapabilities = new Map<string, { path: string; fileName: string; size: number; modifiedAt: number; expiresAt: number }>();
// Media of a single scene (a still or a clip from a "try this shot" run).
// It gets its own table because it may be an image, and because it lives
// under the studio's work/ tree rather than next to a finished cut.
const sceneMediaCapabilities = new Map<string, { path: string; fileName: string; size: number; modifiedAt: number; contentType: string; expiresAt: number }>();
// Verified still images produced by the conversational image mode (T-009).
// Keyed by absolute path so repeated snapshots of one job reuse the URL.
const creationImageCapabilities = new Map<string, { path: string; fileName: string; size: number; modifiedAt: number; contentType: string; expiresAt: number }>();
const creationImageTokens = new Map<string, string>();
// Remote thin-shell pages need the video bridge but must not receive the local
// shell bridge, so they get a dedicated preload with only that surface.
const VIDEO_PRELOAD_PATH = join(__dirname, "../preload/video.js");
const SPLASH_PATH = join(__dirname, "../renderer/splash.html");
const ERROR_PATH = join(__dirname, "../renderer/error.html");

interface PortableManifestFile {
  version: string;
  sha256: string;
}

let settingsStore: ClientSettingsStore;
// The directory the video tools write their results into. The user picks it;
// the shell validates it before anything is written there.
let outputDirectoryStore: OutputDirectoryStore;
// Configured external applications (CLI / MCP). Built during boot, once the
// user-data directory is known.
let externalApps: ExternalAppManager;
let reaVideoClient: ReaVideoClient;
// Downloads the managed video components. They are too large to ship inside
// the package, so they are fetched on demand into the layout the managed
// registry resolves.
let componentInstaller: ComponentInstaller | null = null;
// The directory the shell writes its own data to. Resolved during boot: it is
// next to the executable, so a green copy of the application keeps its
// configuration when it is moved to another machine.
let appDataDir = "";
// §7 accounts: renews the Dashboard session without a password. Registered by
// the renderer once it holds a JWT; used whenever that JWT has expired.
let deviceSession: DeviceSessionClient | null = null;
// Resolved after `whenReady` — `app.getVersion()` must not run at module load.
let appVersion = "";
// `<OCTOP_HOME>/dashboard`: where hot-updated front-ends live (§4). Set during
// boot so the settings-page check can answer `current` without re-deriving it.
let dashboardUpdateRoot = "";
// Constructed during boot; null when the manager itself could not be created.
let dashboardUpdater: DashboardUpdateManager | null = null;
function dashboardActiveVersion(): string | null {
  if (!dashboardUpdateRoot) return null;
  try {
    return readState(dashboardUpdateRoot)?.active?.version ?? null;
  } catch {
    return null;
  }
}
// §6.3 step 1: once an install is under way the proxy answers 503 so no new API
// request is admitted while Python shuts down.
let apiAdmissionClosed = false;
let preloadedWebView2Sso: ReturnType<typeof preloadWebView2Sso>;
let updateInFlight = false;
let quitting = false;
// Default matches ClientSettingsStore. Boot and the settings IPC keep it current.
let closeBehavior: "quit" | "tray" = "tray";
// Windows notification area. Null until the icon is actually on screen.
let tray: Tray | null = null;
// Kept for the life of the tray. A resized bitmap is dropped from the
// notification area once the window hides, and a collected image goes blank.
let trayIcon: NativeImage | null = null;
// Set once the Dashboard has opened, so a later Dock click can open it again.
let dashboardOrigin: string | null = null;

/** OCTOP-APP-1 billing coordinator and task-scoped tool adaptors (main only). */
let billingService: BillingService | null = null;
let billingAdaptors: LoopbackAdaptorManager | null = null;
// S7: the shell hosts no backend of its own. `backendBase` is the external
// service every API/WS call goes to — read per request (not captured), so a
// configuration change takes effect without a relaunch.
let backendBase: string | null = null;
// T-008 dramaV1: the account is resolved INSIDE the shell from the registered
// device session — the page supplies no token and cannot claim another user.
// Default is a deterministic offline account so the green build works without
// a backend; a successful session register replaces it with the verified owner.
let dramaAccountId = "local-offline";
// The transport the API path uses. Created during boot: it owns the direct
// session and the system-proxy fallback, and it warms the connection so the
// first request after a login does not pay a cold TLS handshake.
let backendTransport: BackendTransport | null = null;
// The render jobs. Created during boot; the protocol handler reads it per
// request, so the file is only ever touched after the job manager exists.
let videoJobs: VideoJobManager | null = null;
let videoRuntimeDir = "";

/**
 * The per-owner local libraries the shell has seen this session.
 *
 * The library bridge creates one store per owner (resolved from the page's
 * bearer token); the video stream route needs the same list to find a local
 * render, because those jobs live under the owner's own directory rather than
 * in the G1 job table.
 */
const localLibraryStores = new Map<string, LocalLibraryStore>();
// §5.2: WebSockets cannot ride the custom scheme, so the page dials this relay.
let wsRelay: WsRelay | null = null;
let videoEnvironment: VideoEnvironmentManager | null = null;
// Python runtime shards: first boot and the dashboard bridge share one manager.
let runtimeInstallManager: RuntimeManager | null = null;

// A custom scheme used as the renderer origin must be declared privileged
// BEFORE the app is ready, otherwise `octop://app/` is not treated as a
// standard/secure origin and fetch/XHR/CORS break.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "octop",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

const strictWindowsGreen = app.isPackaged && process.platform === "win32";
const strictGreen = strictWindowsGreen ? windowsGreenPaths(dirname(process.execPath)) : null;
let strictGreenStartupFailure: string | null = null;
if (strictGreen) {
  const portableDir = (process.env.PORTABLE_EXECUTABLE_DIR ?? "").trim();
  const failure = portableDir
    ? "检测到自解压便携启动目录。请解压 ZIP 后直接运行应用目录中的 Octop.exe。"
    : prepareWindowsGreenPaths(strictGreen)
      ? "应用目录不可写。请将 ZIP 解压到可写目录后重试。"
      : null;
  strictGreenStartupFailure = failure;
  if (failure) {
    dialog.showErrorBox("Octop 绿色版无法启动", failure);
    app.quit();
  } else {
    app.setPath("userData", strictGreen.data);
    app.setPath("sessionData", strictGreen.sessionData);
    app.setPath("temp", strictGreen.temp);
    app.setPath("logs", strictGreen.logs);
    app.setPath("crashDumps", strictGreen.crashDumps);
    process.env.TEMP = strictGreen.temp;
    process.env.TMP = strictGreen.temp;
    Object.assign(process.env, windowsGreenEnvironment(strictGreen));
    delete process.env.OCTOP_LOG_DIR;
    installDesktopLog(strictGreen.data);
  }
}

// The green layout: Chromium's own storage (cache, local storage, GPU cache)
// follows the application folder, so a copied directory leaves nothing behind
// on the machine it was used on. This has to happen before the app is ready —
// Electron creates the user-data directory during startup.
//
// A read-only installation (Program Files) keeps the default location: the
// folder cannot be written to there, and Chromium would fail to start.
const legacyUserDataDir = app.getPath("userData");
const userDataRedirect = strictWindowsGreen ? null : resolveUserDataRedirect({
  override: process.env.OCTOP_DESKTOP_DATA_DIR,
  executableDir: dirname(process.execPath),
});
if (userDataRedirect) {
  app.setPath("userData", userDataRedirect);
}

function resourcesRoot(): string {
  return app.isPackaged ? process.resourcesPath : join(__dirname, "../../resources");
}

/** Map to the green-pack naming used by desktop/portable (`darwin-arm64`, …). */
function portablePlatformTag(): string {
  const arch = process.arch === "arm64" ? "arm64" : "amd64";
  if (process.platform === "darwin") return `darwin-${arch}`;
  if (process.platform === "win32") return `windows-${arch}`;
  return `linux-${arch}`;
}

function portableZipPath(): string {
  // CI places one zip at resources/portable.
  return join(resourcesRoot(), "portable", portableZipName(portablePlatformTag(), appVersion));
}

async function readBundledPortable(): Promise<BundledPortable> {
  const manifest = JSON.parse(
    await fs.readFile(join(resourcesRoot(), "portable", "portable-version.json"), "utf8"),
  ) as PortableManifestFile;
  return { version: manifest.version, sha256: manifest.sha256 };
}

async function readLocalRuntime(octopHome: string): Promise<LocalRuntime> {
  const versionPath = join(octopHome, "portable", "version.json");
  let version: string | null = null;
  try {
    const raw = JSON.parse(await fs.readFile(versionPath, "utf8")) as { version?: unknown };
    version = typeof raw.version === "string" ? raw.version : null;
  } catch {
    version = null;
  }
  const interpreterPath = join(octopHome, "portable", "runtime", process.platform === "win32" ? "python.exe" : "bin/python3");
  let interpreterExists = false;
  try {
    // X_OK, not F_OK. A previous extract could leave `python3` as a mode-0666
    // text file where the archive stored a symlink. The path exists, spawn
    // fails with EACCES, and a same-version launch would otherwise skip
    // extraction forever. On Windows X_OK is the same check as F_OK.
    await fs.access(interpreterPath, fsConstants.X_OK);
    interpreterExists = true;
  } catch {
    interpreterExists = false;
  }
  return { version, interpreterExists };
}

/**
 * The one product version (shell + Dashboard + runtime share a release). Read
 * the bundled portable manifest first, then the dev runtime, and only then fall
 * back to `package.json` — see `app-version.ts` for why the placeholder there
 * must not win.
 */
async function resolveProductVersion(): Promise<string> {
  return resolveAppVersion({
    readBundled: async () => (await readBundledPortable()).version,
    readDevRuntime: async () => {
      if (strictWindowsGreen) return null;
      const dir = (process.env.OCTOP_PORTABLE_DIR ?? "").trim();
      if (!dir) return null;
      const raw = JSON.parse(await fs.readFile(join(dir, "version.json"), "utf8")) as {
        version?: unknown;
      };
      return typeof raw.version === "string" ? raw.version : null;
    },
    readPackage: () => app.getVersion(),
  });
}

async function writeLocalVersion(octopHome: string, version: string): Promise<void> {
  const dir = join(octopHome, "portable");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(join(dir, "version.json"), JSON.stringify({ version, sha256: "" }, null, 2), "utf8");
}

/**
 * Export a finished video through the native save dialog.
 *
 * Shared by the G1 video bridge and the local library bridge: both hand a
 * finished file to the same dialog, and the copy is the only place the shell
 * writes outside its own directories.
 */
async function saveVideoToDisk(fileName: string, sourcePath: string): Promise<boolean> {
  const win = BrowserWindow.getAllWindows()[0] ?? null;
  const options: Electron.SaveDialogOptions = {
    title: "保存视频",
    defaultPath: fileName,
    filters:
      fileName.toLowerCase().endsWith(".zip")
        ? [{ name: "ZIP 压缩包", extensions: ["zip"] }]
        : [{ name: "MP4 视频", extensions: ["mp4"] }],
  };
  const result = win
    ? await dialog.showSaveDialog(win, options)
    : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath) return false;
  await fs.copyFile(sourcePath, result.filePath);
  return true;
}

/**
 * Serve one finished video over the custom scheme.
 *
 * The path is `/video/<jobId>/<capability>[/<targetId>]`. The capability is
 * an unguessable token minted when the render finished, so a page that
 * guesses a job id still cannot read the file. Nothing else is reachable:
 * there is no path that turns into a directory listing.
 */
async function resolveLocalVideoStream(
  jobId: string,
  capability: string,
  targetId?: string,
): Promise<{ path: string; fileName: string } | null> {
  if (localLibraryStores.size === 0) return null;
  return resolveLibraryStream(
    [...localLibraryStores.values()],
    videoRuntimeDir,
    jobId,
    capability,
    targetId,
  );
}

async function serveVideoStream(pathname: string, request: Request): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405 });
  }
  const parts = pathname.replace(/^\/+/, "").split("/").filter(Boolean);
  if (parts[0] !== "video") return new Response("not found", { status: 404 });
  const route = parts.slice(1);
  if (route[0] === "rerender" && route.length === 2) {
    const capability = route[1]!;
    const item = rerenderVideoCapabilities.get(capability);
    if (!item || item.expiresAt < Date.now()) {
      rerenderVideoCapabilities.delete(capability);
      return new Response("not found", { status: 404 });
    }
    const actual = await fs.realpath(item.path).catch(() => "");
    const stat = actual ? await fs.stat(actual).catch(() => null) : null;
    if (actual !== item.path || !stat?.isFile() || stat.size !== item.size || stat.mtimeMs !== item.modifiedAt) {
      rerenderVideoCapabilities.delete(capability);
      return new Response("not found", { status: 404 });
    }
    return streamVideoFile(item.path, item.fileName, request, rangeFromRequest(request));
  }
  if (route[0] === "creation-image" && route.length === 2) {
    const capability = route[1]!;
    const item = creationImageCapabilities.get(capability);
    if (!item || item.expiresAt < Date.now()) {
      creationImageCapabilities.delete(capability);
      creationImageTokens.delete(item?.path ?? "");
      return new Response("not found", { status: 404 });
    }
    const actual = await fs.realpath(item.path).catch(() => "");
    const stat = actual ? await fs.stat(actual).catch(() => null) : null;
    if (actual !== item.path || !stat?.isFile() || stat.size !== item.size || stat.mtimeMs !== item.modifiedAt) {
      creationImageCapabilities.delete(capability);
      creationImageTokens.delete(item.path);
      return new Response("not found", { status: 404 });
    }
    const headers = new Headers({ "content-type": item.contentType });
    headers.set("content-length", String(item.size));
    const buffer = await fs.readFile(item.path);
    return new Response(buffer, { status: 200, headers });
  }
  if (route[0] === "scene" && route.length === 2) {
    const capability = route[1]!;
    const item = sceneMediaCapabilities.get(capability);
    if (!item || item.expiresAt < Date.now()) {
      sceneMediaCapabilities.delete(capability);
      return new Response("not found", { status: 404 });
    }
    const actual = await fs.realpath(item.path).catch(() => "");
    const stat = actual ? await fs.stat(actual).catch(() => null) : null;
    if (actual !== item.path || !stat?.isFile() || stat.size !== item.size || stat.mtimeMs !== item.modifiedAt) {
      sceneMediaCapabilities.delete(capability);
      return new Response("not found", { status: 404 });
    }
    const headers = new Headers({ "content-type": item.contentType });
    // A still is small enough to read at once; a clip gets the same range
    // support as a finished cut so the page can seek in it.
    const range = rangeFromRequest(request);
    if (range) {
      headers.set("accept-ranges", "bytes");
      headers.set("content-length", String(range.end - range.start + 1));
      const buffer = await fs.readFile(item.path);
      return new Response(buffer.subarray(range.start, range.end + 1), {
        status: 206,
        headers,
      });
    }
    headers.set("content-length", String(item.size));
    const buffer = await fs.readFile(item.path);
    return new Response(buffer, { status: 200, headers });
  }
  if (route.length !== 2 && route.length !== 3) return new Response("not found", { status: 404 });
  const [jobId, capability, targetId] = route;
  if (!jobId || !capability) return new Response("not found", { status: 404 });
  // Two job tables live behind this route: the G1 server-side renders and the
  // local-library renders, which keep their own registry. Both guard the file
  // with the capability token, so a guess still reaches nothing.
  const resolved =
    videoJobs?.resolveStream(jobId, capability, targetId) ??
    (await resolveLocalVideoStream(jobId, capability, targetId));
  if (!resolved) return new Response("not found", { status: 404 });

  // Range support lets the page seek without downloading the whole file.
  const range = request.headers.get("range");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Number(match[2]) : Number.MAX_SAFE_INTEGER;
      if (Number.isFinite(start) && Number.isFinite(end) && start <= end) {
        return streamVideoFile(resolved.path, resolved.fileName, request, { start, end });
      }
    }
  }
  return streamVideoFile(resolved.path, resolved.fileName, request, null);
}

function rangeFromRequest(request: Request): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec((request.headers.get("range") ?? "").trim());
  if (!match) return null;
  const start = match[1] ? Number(match[1]) : 0;
  const end = match[2] ? Number(match[2]) : Number.MAX_SAFE_INTEGER;
  return Number.isFinite(start) && Number.isFinite(end) && start <= end ? { start, end } : null;
}

function registerProtocol(staticRootDir: string): void {
  protocol.handle("octop", async (request) => {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // A finished video is served from the shell, not from the Dashboard
    // bundle. The path carries an unguessable capability token, so the
    // renderer never gets filesystem access — only the one file the token
    // names.
    if (pathname.startsWith("/video/")) {
      return serveVideoStream(pathname, request);
    }

    // A chat attachment dropped on the window: the shell mints an unguessable
    // URL per file, so the page gets bytes without ever seeing a path.
    const drop = serveDrop(pathname);
    if (drop) return drop;

    if (isApiPath(pathname)) {
      if (apiAdmissionClosed) return new Response("update in progress", { status: 503 });
      const target = toBackendUrl(backendBase, pathname, url.search);
      if (!target) {
        return new Response("backend not configured", { status: 503 });
      }
      const headers = sanitizeForwardHeaders(request.headers);
      headers["x-octop-proxy"] = "1";
      const transport = backendTransport;
      // `duplex` is required for a streaming request body; the DOM's
      // RequestInit does not declare it.
      const init = {
        method: request.method,
        headers,
        body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
        duplex: "half" as const,
      };
      if (!transport) {
        return net.fetch(target, init as RequestInit);
      }
      return transport.fetch(target, init);
    }

    // Escape stays forbidden. A client route with no file falls back to
    // index.html; otherwise View → Reload of /chat returns an empty page.
    if (!resolveStaticPath(staticRootDir, pathname)) {
      return new Response("forbidden", { status: 403 });
    }
    const filePath = resolveDashboardFile(staticRootDir, pathname, existsSync);
    if (!filePath) return new Response("not found", { status: 404 });
    // Serve via file URL so large assets stream instead of buffering in memory.
    return net.fetch(pathToFileURL(filePath).toString()).then((res) => {
      const out = new Response(res.body, { status: res.status, headers: res.headers });
      if (!out.headers.get("content-type")) out.headers.set("content-type", contentTypeFor(filePath));
      return out;
    });
  });
}

async function fetchUpdateManifest(): Promise<{ manifest: DownloadManifest; stableOnly: boolean }> {
  const settings = settingsStore.load();
  const res = await net.fetch(updateManifestUrl(), { cache: "no-store" });
  if (!res.ok) throw new Error(`downloads endpoint returned ${res.status}`);
  return {
    manifest: manifestFromDownloadsResponse(await res.json()),
    stableOnly: settings.stableOnly,
  };
}

async function resolveSelectedRelease(): Promise<SelectedRelease | null> {
  const { manifest, stableOnly } = await fetchUpdateManifest();
  return selectRelease(
    manifest,
    appVersion,
    platformAssetKey(process.platform, process.arch),
    stableOnly,
  );
}

function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A JWT the shell will forward: non-empty, bounded, nothing else assumed. */
function isUsableAccessToken(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 4096;
}

/**
 * Only the main frame of the configured dashboard origin may call the
 * billing channels. A sub-frame, another window or a remote page is refused.
 */
function isTrustedIpcSender(event: Electron.IpcMainInvokeEvent): boolean {
  const origin = dashboardOrigin;
  if (!origin || event.senderFrame !== event.sender.mainFrame) return false;
  try {
    const actual = new URL(event.senderFrame.url);
    const expected = new URL(origin);
    return actual.protocol === expected.protocol && actual.host === expected.host;
  } catch {
    return false;
  }
}

async function showShellMessage(
  win: BrowserWindow | null,
  message: string,
  detail: string,
): Promise<void> {
  const options = { type: "info" as const, buttons: ["好"], message, detail, noLink: true };
  if (win) await dialog.showMessageBox(win, options);
  else await dialog.showMessageBox(options);
}

async function showShellError(
  win: BrowserWindow | null,
  message: string,
  detail: string,
): Promise<void> {
  const options = {
    type: "error" as const,
    buttons: ["好"],
    message,
    detail,
    noLink: true,
  };
  if (win) await dialog.showMessageBox(win, options);
  else await dialog.showMessageBox(options);
}

/** Temp staging area for installers — never inside OCTOP_HOME (user data). */
function updateDownloadDir(): string {
  return join(app.getPath("temp"), "octop-update");
}

async function handOffToInstaller(kind: InstallerKind, path: string): Promise<void> {
  if (kind === "appimage") await fs.chmod(path, 0o755);
  const failure = await shell.openPath(path);
  if (failure) throw new Error(failure);
}

/**
 * Re-open API admissions after the installer failed to take over.
 *
 * S7: there is no local backend to restart — the external service was never
 * stopped. Only the admission gate is reopened, then the page reloads.
 */
async function reopenApiAdmissions(win: BrowserWindow | null): Promise<void> {
  apiAdmissionClosed = false;
  win?.webContents.reload();
}

async function runShellUpdate(
  win: BrowserWindow | null,
  selected: SelectedRelease,
): Promise<InstallOutcome> {
  updateInFlight = true;
  try {
    const dir = updateDownloadDir();
    // Start from an empty staging dir so an aborted earlier attempt cannot be
    // mistaken for (or re-used as) this download.
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    return await installUpdate(selected, {
      download: async (plan) => {
        const dest = join(dir, plan.filename);
        await downloadToFile(plan.url, dest, net.fetch, {
          onProgress: (received, total) => {
            if (total > 0) win?.setProgressBar(received / total);
          },
        });
        return dest;
      },
      // §6.1 assets carry no digest; the URL is already pinned to https on
      // download.octop.cloud by isValidAssetUrl() before it reaches this point.
      verify: async () => true,
      stopSidecar: async () => {
        // §6.3 step 1 — refuse new API admissions. S7: the shell hosts no
        // backend, so there is no local process to stop.
        apiAdmissionClosed = true;
        return { clean: true, exitCode: null };
      },
      handOff: handOffToInstaller,
      onHandOffFailure: async () => {
        await reopenApiAdmissions(win);
      },
    });
  } finally {
    win?.setProgressBar(-1);
    updateInFlight = false;
  }
}

/**
 * External applications (CLI / MCP) configured by the user.
 *
 * The renderer never names a path of its own: it edits a config list and the
 * shell resolves, validates and runs the entry. Failures come back as a
 * stable error code so the sidebar can show a readable message.
 */
function registerExternalAppsIpc(): void {
  ipcMain.handle(IPC_CHANNELS.capsuleEdit, async (event, args: unknown) => {
    const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
    const appId = typeof input.appId === "string" ? input.appId : "";
    const workspaceDir = typeof input.workspaceDir === "string" ? input.workspaceDir.trim() : "";
    const request = input.request && typeof input.request === "object" ? input.request as Record<string, unknown> : {};
    const action = request.action;
    const fail = (status: string, ...issues: string[]) => ({ ok: false, status, issues });
    if (!appId || !isAbsolute(workspaceDir)) return fail("invalid_request", "workspace_dir must be absolute");
    const entry = resolveExternalApp(appId);
    const configuredEntry = externalApps.list().find((candidate) => candidate.id === appId);
    if (!entry || !entry.enabled || !isCapsuleApp(entry) || (configuredEntry !== undefined && !configuredEntry.validation.ok)) return fail("unavailable", "Capsule Cinema is not available");
    if (entry.kind !== "mcp") return fail("update-required", "This Capsule Cinema installation needs an MCP editing companion");
    const outputRoot = await fs.realpath(join(entry.path, "output")).catch(() => null);
    const workspace = await fs.realpath(workspaceDir).catch(() => null);
    if (!outputRoot || !workspace || !isPathInside(outputRoot, workspace) || await isCreationWorkspace(workspace) || !(await fs.stat(workspace).catch(() => null))?.isDirectory()) return fail("invalid_workspace", "Workspace is outside the registered Capsule output directory");
    if (input.sourceBinding && typeof input.sourceBinding === "object") {
      const binding = input.sourceBinding as Record<string, unknown>;
      try {
        const confirmed = await confirmReaVideoOutput(binding, false);
        const runner = await resolveCapsuleRemakeRunner(appId);
        if (!runner) return fail("update-required", "Capsule Cinema source companion is unavailable");
        const jobsResult = await externalApps.invoke(String(binding.appId ?? ""), { tool: "list_jobs" });
        const jobsPayload = jobsResult.data && typeof jobsResult.data === "object" ? jobsResult.data as Record<string, unknown> : {};
        const jobs = (jobsPayload.data && typeof jobsPayload.data === "object" ? (jobsPayload.data as Record<string, unknown>).jobs : jobsPayload.jobs);
        const matched = jobsResult.ok && Array.isArray(jobs) ? await findCapsuleRemakeWorkspaceJob(runner, workspace, jobs) : null;
        if (!matched || matched.jobId !== confirmed.jobId || matched.outDir !== confirmed.outDir) return fail("source_unconfirmed", "Workspace is not bound to the confirmed rea-video source job");
      } catch {
        return fail("source_unconfirmed", "rea-video source binding could not be confirmed");
      }
    }
    if (action === "pickReference") {
      const win = BrowserWindow.fromWebContents(event.sender);
      const picked = win
        ? await dialog.showOpenDialog(win, { properties: ["openFile"], filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }] })
        : await dialog.showOpenDialog({ properties: ["openFile"], filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }] });
      if (picked.canceled || !picked.filePaths[0]) return fail("cancelled");
      const source = await fs.realpath(picked.filePaths[0]);
      const sourceStat = await fs.stat(source);
      if (!sourceStat.isFile() || sourceStat.size > 25 * 1024 * 1024) return fail("invalid_reference", "Reference image is invalid or too large");
      const targetDir = join(workspace, "edits", "source");
      await fs.mkdir(targetDir, { recursive: true });
      const ext = source.slice(source.lastIndexOf(".")).toLowerCase();
      const name = `reference-${randomBytes(8).toString("hex")}${ext}`;
      await fs.copyFile(source, join(targetDir, name), fsConstants.COPYFILE_EXCL);
      return { ok: true, status: "ready", data: { path: `edits/source/${name}` }, issues: [] };
    }
    const toolByAction: Record<string, string> = { read: "read_editable_project", preview: "preview_edit", status: "get_edit_job", render: "render_edit_version" };
    const tool = toolByAction[String(action)];
    if (!tool) return fail("invalid_request", "Unsupported Capsule edit action");
    let payload: Record<string, unknown>;
    if (action === "read") payload = { workspace_dir: workspace };
    else if (action === "preview") payload = { workspace_dir: workspace, revision: request.revision, request_id: request.request_id, edit: request.edit };
    else if (action === "status") payload = { workspace_dir: workspace, job_id: request.job_id };
    else payload = { workspace_dir: workspace, revision: request.revision, request_id: request.request_id, preview_ids: request.preview_ids };
    try {
      const tools = await externalApps.listTools(appId);
      if (!tools.some((item) => item.name === tool)) return fail("update-required", `Capsule Cinema does not expose ${tool}`);
      const invoked = await externalApps.invoke(appId, { tool, payload, timeoutMs: action === "render" ? 600_000 : 120_000 });
      if (!invoked.ok) return fail(invoked.code || "tool_failed", invoked.message);
      const envelope = invoked.data && typeof invoked.data === "object" ? invoked.data as Record<string, unknown> : {};
      const data = (envelope.data && typeof envelope.data === "object" ? envelope.data : envelope) as Record<string, unknown>;
      if (envelope.ok === false || data.ok === false) return fail(typeof envelope.status === "string" ? envelope.status : "tool_failed", ...(Array.isArray(envelope.issues) ? envelope.issues.filter((item): item is string => typeof item === "string") : [invoked.message]));
      const attachAssetUrl = async (asset: unknown): Promise<unknown> => {
        if (!asset || typeof asset !== "object") return asset;
        const item = asset as Record<string, unknown>;
        const relativePath = typeof item.path === "string" ? item.path : "";
        if (!relativePath || isAbsolute(relativePath)) return item;
        const resolved = await fs.realpath(join(workspace, relativePath)).catch(() => null);
        if (!resolved || !isPathInside(workspace, resolved) || !(await fs.stat(resolved).catch(() => null))?.isFile()) return item;
        const capability = randomBytes(32).toString("hex");
        const stat = await fs.stat(resolved);
        rerenderVideoCapabilities.set(capability, { path: resolved, fileName: resolved.slice(resolved.lastIndexOf(sep) + 1), size: stat.size, modifiedAt: stat.mtimeMs, expiresAt: Date.now() + 12 * 60 * 60 * 1000 });
        return { ...item, playback_url: `octop://app/video/rerender/${capability}` };
      };
      const withPlayback = async (value: unknown): Promise<unknown> => {
        if (Array.isArray(value)) return Promise.all(value.map(withPlayback));
        if (!value || typeof value !== "object") return value;
        const record = value as Record<string, unknown>;
        const out = { ...record };
        for (const [key, child] of Object.entries(record)) {
          if (["assets", "preview_assets", "candidate_assets"].includes(key) && Array.isArray(child)) out[key] = await Promise.all(child.map(attachAssetUrl));
          else if (["preview", "candidate", "rendered"].includes(key) && child && typeof child === "object") out[key] = await withPlayback(child);
        }
        return out;
      };
      return { ok: true, status: typeof envelope.status === "string" ? envelope.status : "ready", data: await withPlayback(data), issues: Array.isArray(envelope.issues) ? envelope.issues.filter((item): item is string => typeof item === "string") : [] };
    } catch (error) {
      desktopLog().warn(`[capsule-edit] ${tool} failed: ${error instanceof Error ? error.message : String(error)}`);
      return fail("failed", "Capsule Cinema editing request failed");
    }
  });
  // Read-only intent planner. The only MCP tool it may invoke is
  // `read_editable_project`; every workspace/path check is the same one the
  // capsuleEdit handler uses above (no forked validation).
  ipcMain.handle(IPC_CHANNELS.capsuleAgentPlan, async (_event, args: unknown) => {
    const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
    const appId = typeof input.appId === "string" ? input.appId : "";
    const workspaceDir = typeof input.workspaceDir === "string" ? input.workspaceDir.trim() : "";
    const intent = typeof input.intent === "string" ? input.intent.trim() : "";
    const selectedShotId = typeof input.selectedShotId === "string" ? input.selectedShotId.trim() : "";
    const fail = (status: string, ...issues: string[]) => ({ ok: false, status, data: {}, issues });
    if (!appId || !intent || !isAbsolute(workspaceDir)) return fail("invalid_request", "appId, intent and an absolute workspace_dir are required");
    try {
      const read = await readCapsuleProjectSnapshot(appId, workspaceDir);
      if (!read.ok) return fail(read.status, ...read.issues);
      const snapshot = read.snapshot;
      const token = typeof input.token === "string" ? input.token : "";
      const billingAck = parsePlannerBillingAck(input.billing);
      const planInput = { intent, selectedShotId, snapshot };
      const fallback = () => planCapsuleEdit(planInput);
      const prep = await preparePlannerBilling({
        token,
        messages: buildCapsulePlanMessages(planInput),
        maxTokens: 2048,
        billing: billingAck,
        scope: "capsule-edit-planner",
      });
      if (prep.state === "quote_required") {
        return {
          ok: false,
          status: "payment_required",
          data: { revision: snapshot.revision ?? "" },
          issues: [prep.billing.message ?? "调用模型会消耗积分，请确认预估费用。"],
          billing: prep.billing,
        };
      }
      if (prep.state === "fallback") {
        const plan = fallback();
        desktopLog().warn(`[capsule-agent] plan fell back to the local rules: ${prep.billing.code ?? "unavailable"}`);
        return {
          ok: plan.ok,
          status: plan.status,
          data: { ...(plan.data ?? {}), source: "rules" as const },
          issues: [prep.reason, ...plan.issues],
          billing: prep.billing,
        };
      }
      let failureCode = "";
      const modelPlan = await planCapsuleEditWithModel(
        { model: prep.model, complete: prep.complete },
        planInput,
        { onFailure: (code) => { failureCode = code; } },
      );
      const billing = prep.finalBilling();
      if (modelPlan) {
        return { ok: modelPlan.ok, status: modelPlan.status, data: modelPlan.data, issues: modelPlan.issues, billing };
      }
      const plan = fallback();
      const reason = billing.code ?? (failureCode || "unavailable");
      desktopLog().warn(`[capsule-agent] plan fell back to the local rules: ${reason}`);
      return {
        ok: plan.ok,
        status: plan.status,
        data: { ...(plan.data ?? {}), source: "rules" as const },
        issues: [`模型规划不可用（${reason}），已回落到本地规则。`, ...plan.issues],
        billing,
      };
    } catch (error) {
      desktopLog().warn(`[capsule-agent] plan failed: ${error instanceof Error ? error.message : String(error)}`);
      return fail("failed", "Capsule Cinema planning failed");
    }
  });
  // Read-only multi-shot change-card planner. It shares the workspace read
  // and every check with the planner above, so a card can never be planned
  // for a workspace the single-shot path would refuse.
  ipcMain.handle(IPC_CHANNELS.capsuleAgentChangeCards, async (_event, args: unknown) => {
    const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
    const appId = typeof input.appId === "string" ? input.appId : "";
    const workspaceDir = typeof input.workspaceDir === "string" ? input.workspaceDir.trim() : "";
    const intent = typeof input.intent === "string" ? input.intent.trim() : "";
    const fail = (status: string, ...issues: string[]) => ({
      ok: false,
      status,
      cards: [],
      issues,
    });
    if (!appId || !intent || !isAbsolute(workspaceDir)) return fail("invalid_request", "appId, intent and an absolute workspace_dir are required");
    try {
      const read = await readCapsuleProjectSnapshot(appId, workspaceDir);
      if (!read.ok) return fail(read.status, ...read.issues);
      const snapshot = read.snapshot;
      // Only the shot summary leaves the machine: the cards are planned from
      // the wording the studio already holds, never from a file path.
      const shots = changeShotsFromSnapshot(snapshot);
      const token = typeof input.token === "string" ? input.token : "";
      const billingAck = parsePlannerBillingAck(input.billing);
      const cardsInput: CapsuleChangeCardsInput = {
        intent,
        shots,
        voices: snapshot.voices,
        capabilities: snapshot.capabilities,
        candidates: snapshot.candidates,
      };
      const prep = await preparePlannerBilling({
        token,
        messages: buildChangeCardsMessages(cardsInput),
        maxTokens: 2048,
        billing: billingAck,
        scope: "capsule-change-cards",
      });
      if (prep.state === "quote_required") {
        return {
          ok: false,
          status: "payment_required",
          cards: [],
          issues: [prep.billing.message ?? "调用模型会消耗积分，请确认预估费用。"],
          billing: prep.billing,
        };
      }
      if (prep.state === "fallback") {
        const plan = planChangeCardsWithRules(cardsInput);
        desktopLog().warn(`[capsule-agent] change cards fell back to the local rules: ${prep.billing.code ?? "unavailable"}`);
        return {
          ok: plan.ok,
          status: plan.status ?? (plan.ok ? "ready" : "needs_disambiguation"),
          cards: plan.cards,
          issues: [prep.reason, ...plan.issues],
          source: plan.source,
          billing: prep.billing,
        };
      }
      const modelFailure: { value: CapsuleChangeCardsModelFailure | null } = { value: null };
      const modelPlan = await planChangeCardsWithModel(
        { model: prep.model, complete: prep.complete },
        cardsInput,
        { onFailure: (reason) => { modelFailure.value = reason; } },
      );
      const billing = prep.finalBilling();
      const plan = modelPlan ?? planChangeCardsWithRules(cardsInput);
      if (modelFailure.value) {
        desktopLog().warn(`[capsule-agent] change cards fell back to the local rules: ${modelFailure.value}`);
      }
      const issues = [...plan.issues];
      if (!modelPlan && modelFailure.value) {
        issues.unshift(`模型规划不可用（${describeModelFailure(modelFailure.value)}），已回落到本地规则。`);
      }
      return {
        ok: plan.ok,
        status: plan.status ?? (plan.ok ? "ready" : "needs_disambiguation"),
        cards: plan.cards,
        issues,
        source: plan.source,
        billing,
      };
    } catch (error) {
      desktopLog().warn(`[capsule-agent] change cards failed: ${error instanceof Error ? error.message : String(error)}`);
      return fail("failed", "Capsule Cinema planning failed");
    }
  });
  // What the studio can do on this machine. The tools behind it are
  // read-only and free, so the re-render screen can show the agent's real
  // capabilities before anything is spent.
  ipcMain.handle(IPC_CHANNELS.capsuleStudioProfile, async (_event, appId: unknown) => {
    const id = typeof appId === "string" ? appId : "";
    const entry = resolveExternalApp(id);
    if (!entry || !entry.enabled || !isCapsuleApp(entry)) {
      return {
        ok: false,
        planningModelConfigured: false,
        ffmpegOk: false,
        recipeCount: 0,
        recipes: [],
        capabilities: [],
        error: "Capsule Cinema is not available",
      };
    }
    return readCapsuleStudioProfile(
      (target, options) => externalApps.invoke(target, options),
      id,
    );
  });
  ipcMain.handle(IPC_CHANNELS.rerenderWorkspaceCheck, async (_event, args: unknown) => {
    const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
    const appId = typeof input.appId === "string" ? input.appId : "";
    const workspace = typeof input.workspaceDir === "string" ? input.workspaceDir.trim() : "";
    const entry = resolveExternalApp(appId);
    const outputRoot = await capsuleOutputRoot(appId);
    if (!entry || !outputRoot || !isAbsolute(workspace)) return "missingWorkspace";
    return checkRerenderWorkspace(outputRoot, workspace, entry.path);
  });
  ipcMain.handle(IPC_CHANNELS.externalAppsList, () => {
    const entries = externalApps.list();
    // The "应用未找到" dialog is shown when no entry matches, and the user
    // has no way to tell "not configured" from "the shell could not read its
    // configuration" — so both facts are logged here.
    desktopLog().info(
      `[external-apps] list entries=${entries.length} ` +
        `ids=${entries.map((entry) => `${entry.id}:${entry.kind}:${entry.enabled ? "on" : "off"}`).join(",") || "-"}`,
    );
    return entries;
  });

  ipcMain.handle(
    IPC_CHANNELS.externalAppsSave,
    (_event, entry: unknown): ExternalAppEntry[] => {
      const parsed = parseExternalAppEntry(entry);
      if (!parsed) {
        throw new Error("INVALID_CONFIG");
      }
      return externalApps.save(parsed);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.externalAppsDelete,
    (_event, id: unknown): ExternalAppEntry[] => {
      if (typeof id !== "string" || !id) {
        throw new Error("INVALID_CONFIG");
      }
      return externalApps.remove(id);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.externalAppsValidate,
    (_event, path: unknown) => {
      if (typeof path !== "string") {
        throw new Error("INVALID_CONFIG");
      }
      return validatePath(path);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.externalAppsInvoke,
    async (_event, id: unknown, args: unknown) => {
      if (typeof id !== "string" || !id) {
        throw new Error("INVALID_CONFIG");
      }
      const options = args && typeof args === "object"
        ? (args as {
            tool?: unknown;
            payload?: unknown;
            timeoutMs?: unknown;
            token?: unknown;
            taskBudget?: unknown;
          })
        : {};
      const tool = typeof options.tool === "string" ? options.tool : undefined;
      // V-R2: a paid tool only gets the loopback model adaptor when the renderer
      // carries an explicit, well-formed task budget confirmation. Invalid or
      // missing confirmations are dropped here (the tool then runs with model
      // calls disabled) instead of being trusted.
      const taskBudget = normalizeTaskBudgetAck(options.taskBudget) ?? undefined;
      const timeoutMs =
        typeof options.timeoutMs === "number" && options.timeoutMs > 0
          ? options.timeoutMs
          : undefined;
      const payload =
        options.payload && typeof options.payload === "object"
          ? (options.payload as Record<string, unknown>)
          : {};
      // The output directory is checked here, before the tool is started.
      // The tool would otherwise spawn, fail on its first write and leave the
      // user with a job that dies for a reason the page cannot explain.
      if (typeof payload.workspace_dir === "string" && isAbsolute(payload.workspace_dir) &&
          await isCreationWorkspace(payload.workspace_dir)) {
        throw new Error("INVALID_WORKSPACE");
      }
      const outputDirProblem = checkPayloadOutputDir(payload);
      if (outputDirProblem) {
        desktopLog().warn(
          `[external-apps] invoke rejected id=${id} tool=${tool} out_dir=${outputDirProblem.path} reason=${outputDirProblem.code}`,
        );
        return {
          ok: false,
          code: "INVALID_CONFIG",
          message: `输出目录不可用：${outputDirProblem.message}`,
        };
      }
      // An external app is a separate process: it can fail to start, hang, or
      // exit with a code of its own, and none of that reaches the shell's log
      // unless it is written here.
      desktopLog().info(
        `[external-apps] invoke id=${id} tool=${tool ?? "-"} timeoutMs=${timeoutMs ?? "-"} taskBudget=${taskBudget ? "confirmed" : "none"}`,
      );
      try {
        const result = await externalApps.invoke(id, {
          tool,
          payload,
          timeoutMs,
          token: typeof options.token === "string" ? options.token : undefined,
          ...(taskBudget ? { taskBudget } : {}),
        });
        desktopLog().info(
          `[external-apps] invoke done id=${id} tool=${tool ?? "-"} ok=${result?.ok ?? "?"}`,
        );
        return result;
      } catch (err) {
        desktopLog().error(
          `[external-apps] invoke failed id=${id} tool=${tool ?? "-"} error=${err instanceof Error ? err.message : String(err)}`,
        );
        throw err;
      }
    },
  );

  // A cached MCP session keeps its server process — and therefore the code it
  // started with — alive between calls. After a component was upgraded that
  // process still answers from the old package, so the caller asks for the
  // session to be dropped and the next call to start the new code.
  ipcMain.handle(
    IPC_CHANNELS.externalAppsCloseSession,
    async (_event, id: unknown) => {
      if (typeof id !== "string" || !id) {
        throw new Error("INVALID_CONFIG");
      }
      const closed = externalApps.closeSession(id);
      desktopLog().info(
        `[external-apps] close-session id=${id} closed=${closed}`,
      );
      return closed;
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.externalAppsTools,
    async (_event, id: unknown) => {
      if (typeof id !== "string" || !id) {
        throw new Error("INVALID_CONFIG");
      }
      return externalApps.listTools(id);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.externalAppsDiagnose,
    async (_event, id: unknown) => {
      if (typeof id !== "string" || !id) {
        throw new Error("INVALID_CONFIG");
      }
      // Diagnostics are read-only: no store write, no session kept alive.
      return externalApps.diagnose(id);
    },
  );

  ipcMain.handle(IPC_CHANNELS.rerenderResultResolve, async (_event, args: unknown) => {
    const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
    const appId = typeof input.appId === "string" ? input.appId : "";
    const workspace = typeof input.workspaceDir === "string" ? input.workspaceDir.trim() : "";
    const outputPath = typeof input.outputPath === "string" ? input.outputPath.trim() : "";
    const startedAt = typeof input.startedAt === "number" && Number.isFinite(input.startedAt) ? input.startedAt : 0;
    const baselineFingerprint = typeof input.baselineFingerprint === "string" ? input.baselineFingerprint : "";
    const expectedFingerprint = typeof input.expectedFingerprint === "string" ? input.expectedFingerprint : "";
    const baselineOnly = input.baselineOnly === true;
    if (!appId || !workspace || !isAbsolute(workspace)) throw new Error("INVALID_CONFIG");
    const outputRoot = await capsuleOutputRoot(appId);
    if (!outputRoot) throw new Error("INVALID_CONFIG");
    const result = await resolveRerenderResult(outputRoot, workspace, outputPath, {
      startedAt, baselineFingerprint, expectedFingerprint,
    });
    if (!result) return null;
    if (baselineOnly) return { ...result, playbackUrl: "" };
    return { ...result, playbackUrl: issueRerenderPlayback(result) };
  });

  ipcMain.handle(IPC_CHANNELS.rerenderResultOpen, async (_event, args: unknown) => {
    const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
    const appId = typeof input.appId === "string" ? input.appId : "";
    const workspace = typeof input.workspaceDir === "string" ? input.workspaceDir.trim() : "";
    const target = typeof input.path === "string" ? input.path.trim() : "";
    const action = input.action === "reveal" ? "reveal" : "play";
    if (!appId || !workspace || !target || !isAbsolute(workspace) || !isAbsolute(target)) throw new Error("INVALID_CONFIG");
    const outputRoot = await capsuleOutputRoot(appId);
    if (!outputRoot) throw new Error("INVALID_CONFIG");
    const result = await resolveRerenderResult(outputRoot, workspace, target);
    if (!result) throw new Error("NOT_FOUND");
    if (action === "reveal") shell.showItemInFolder(result.path);
    else if (await shell.openPath(result.path)) throw new Error("OPEN_FAILED");
    return true;
  });
  ipcMain.handle(IPC_CHANNELS.reaVideoResultOpen, async (_event, args: unknown) => {
    const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
    const requestedReport = typeof input.reportPath === "string" ? input.reportPath.trim() : "";
    const action = input.action === "folder" ? "folder" : "report";
    const { outDir } = await confirmReaVideoOutput(input, true);
    const isInside = (base: string, target: string) => {
      const rel = relative(base, target);
      return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
    };
    if (action === "folder") {
      const failure = await shell.openPath(outDir);
      if (failure) throw new Error("OPEN_FAILED");
      return true;
    }
    let reportPath = "";
    const reportCandidate = join(outDir, "report.html");
    if (requestedReport && isAbsolute(requestedReport)) {
      const real = await fs.realpath(requestedReport).catch(() => null);
      if (real && real.toLowerCase().endsWith(".html") && isInside(outDir, real) && real === await fs.realpath(reportCandidate).catch(() => "") && (await fs.stat(real)).isFile()) reportPath = real;
    } else {
      const real = await fs.realpath(reportCandidate).catch(() => null);
      if (real && real.toLowerCase().endsWith(".html") && isInside(outDir, real) && (await fs.stat(real)).isFile()) reportPath = real;
    }
    if (!reportPath) throw new Error("NOT_FOUND");
    const failure = await shell.openPath(reportPath);
    if (failure) throw new Error("OPEN_FAILED");
    return { path: reportPath, filename: reportPath.slice(reportPath.lastIndexOf(sep) + 1) };
  });
  ipcMain.handle(IPC_CHANNELS.reaVideoRemakeProject, async (_event, args: unknown) => {
    const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
    const action = input.action;
    if (action !== "create" && action !== "open") throw new Error("INVALID_CONFIG");
    const source = await confirmReaVideoOutput(input, false).catch(() => null);
    if (!source) return { status: "packageMissing" };
    try {
      const runner = await resolveCapsuleRemakeRunner();
      if (!runner) return { status: "capsuleMissing" };
      if (action === "create") {
        const files = await Promise.all(["VIDEO.md", "breakdown.json"].map((name) => fs.stat(join(source.outDir, name)).catch(() => null)));
        if (!files.every((file) => file?.isFile())) return { status: "packageMissing" };
      }
      // The product a commerce remake is built around. Its photos are read
      // from disk by the studio, so only real paths are accepted here.
      const rawProduct = input.product;
      const product = rawProduct && typeof rawProduct === "object"
        ? {
            name: typeof (rawProduct as Record<string, unknown>).name === "string"
              ? (rawProduct as Record<string, unknown>).name as string
              : "",
            selling_points: Array.isArray((rawProduct as Record<string, unknown>).selling_points)
              ? ((rawProduct as Record<string, unknown>).selling_points as unknown[]).filter(
                  (item): item is string => typeof item === "string",
                )
              : [],
            images: Array.isArray((rawProduct as Record<string, unknown>).images)
              ? ((rawProduct as Record<string, unknown>).images as unknown[]).filter(
                  (item): item is string => typeof item === "string" && isAbsolute(item),
                )
              : [],
          }
        : null;
      const directory = await capsuleRemakeProject(runner, source.outDir, source.jobId, action, product);
      if (!directory || (action === "open" && await shell.openPath(directory))) return { status: "failed" };
      return { status: "ready", directory };
    } catch (error) {
      desktopLog().warn(`[capsule-remake] ${action} failed: ${error instanceof Error ? error.message : String(error)}`);
      return { status: "failed" };
    }
  });
  ipcMain.handle(IPC_CHANNELS.reaVideoFindRemakeWorkspace, async (_event, args: unknown) => {
    const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
    const appId = typeof input.appId === "string" ? input.appId : "";
    const workspace = typeof input.workspaceDir === "string" ? input.workspaceDir.trim() : "";
    if (!isAbsolute(workspace)) return null;
    const entries = reaVideoEntries(
      externalApps.list(),
      externalApps.listManagedComponents(),
    );
    const runner = appId ? await resolveCapsuleRemakeRunner(appId) : null;
    if (!runner) return null;
    for (const entry of entries) {
      const result = await externalApps.invoke(entry.id, { tool: "list_jobs" });
      const payload = result.data as { ok?: boolean; jobs?: unknown; data?: { jobs?: unknown } } | undefined;
      const jobs = payload?.data?.jobs ?? payload?.jobs;
      if (!result.ok || payload?.ok === false || !Array.isArray(jobs)) continue;
      const match = await findCapsuleRemakeWorkspaceJob(runner, workspace, jobs);
      if (match) return { appId: entry.id, ...match };
    }
    return null;
  });
  ipcMain.handle(IPC_CHANNELS.reaVideoLocalRemake, async (event, args: unknown): Promise<LocalRemakeEditorResult> => {
    const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
    const request = input.request && typeof input.request === "object" ? input.request as Record<string, unknown> : {};
    const { action } = request;
    if (action !== "load" && action !== "open" && action !== "pick" && action !== "save" && action !== "render" && action !== "plan" && action !== "applyAndRender" && action !== "applyProduct" && action !== "applyProductAll") return { status: "invalidDraft" };
    try {
      const capsuleAppId = typeof input.capsuleAppId === "string" ? input.capsuleAppId : undefined;
      const [source, runner] = await Promise.all([confirmReaVideoOutput(input, false).catch(() => null), resolveCapsuleRemakeRunner(capsuleAppId)]);
      if (!source || !runner) return { status: "missingProject" };
      const project = await capsuleRemakeProject(runner, source.outDir, source.jobId, "open");
      if (!project) return { status: "missingProject" };

      const changingDraft = action === "save" || action === "render" || action === "applyAndRender";
      if (changingDraft && (!request.draft || typeof request.draft !== "object")) return { status: "invalidDraft" };
      let { state, shots } = await readLocalRemake(project, source.video, changingDraft ? request.draft : undefined, source.outDir);
      let picked: true | undefined;
      if (action === "pick") {
        const { kind, shotId } = request;
        if (kind !== "music" && ((kind !== "video" && kind !== "voice") || !shots.some((shot) => shot.shot === shotId))) return { status: "invalidDraft" };
        const options = {
          properties: ["openFile"] as "openFile"[],
          filters: kind === "video"
            ? [{ name: "Video", extensions: ["mp4", "mov", "mkv", "webm", "m4v", "avi"] }]
            : [{ name: "Audio", extensions: ["wav", "mp3", "aac", "m4a", "flac", "ogg", "opus"] }],
        };
        const win = BrowserWindow.fromWebContents(event.sender);
        const chosen = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
        if (!chosen.canceled && chosen.filePaths[0]) {
          await importLocalRemakeAsset(project, kind, kind === "music" ? 0 : Number(shotId), chosen.filePaths[0]);
          picked = true;
          ({ state } = await readLocalRemake(project, source.video, undefined, source.outDir));
        }
      }
      // The product photo replaces the picture of one shot. Only the photos the
      // project was built around are accepted: an arbitrary path would let a
      // caller put anything on the timeline.
      if (action === "applyProduct") {
        const shotId = Number(request.shotId);
        const image = typeof request.image === "string" ? request.image : "";
        const product = state.product;
        if (!product || !product.images.includes(image)) return { status: "invalidDraft" };
        if (!shots.some((shot) => shot.shot === shotId)) return { status: "invalidDraft" };
        await applyLocalRemakeProduct(project, shotId, image);
        ({ state } = await readLocalRemake(project, source.video, undefined, source.outDir));
      }
      // The same photo goes into every shot the breakdown says shows a
      // product. The shots come from the project itself, so a caller cannot
      // aim this at shots the product was not meant for.
      if (action === "applyProductAll") {
        const image = typeof request.image === "string" ? request.image : "";
        const product = state.product;
        if (!product || !product.images.includes(image)) return { status: "invalidDraft" };
        const suggested = product.suggestedShots ?? [];
        const known = new Set(shots.map((shot) => shot.shot));
        const targets = suggested.filter((shotId) => known.has(shotId));
        if (!targets.length) return { status: "invalidDraft" };
        await applyLocalRemakeProductToAll(project, targets, image);
        ({ state } = await readLocalRemake(project, source.video, undefined, source.outDir));
      }
      // Planning reads the wording and proposes changes without touching the
      // draft, so the user can keep adjusting before anything is applied.
      if (action === "plan") {
        const intent = typeof request.intent === "string" ? request.intent.trim() : "";
        if (!intent) return { status: "invalidDraft" };
        const summary = summaryFromDraft(state.draft);
        const planInput = { intent, shots: summary };
        const prep = await preparePlannerBilling({
          token: typeof request.token === "string" ? request.token : "",
          messages: buildRemakeEditMessages(planInput),
          maxTokens: 2048,
          billing: parsePlannerBillingAck(input.billing),
          scope: "remake-plan",
        });
        if (prep.state === "quote_required") {
          return { status: "ready", state, picked, planBilling: prep.billing };
        }
        if (prep.state === "fallback") {
          return { status: "ready", state, picked, plan: planRemakeEditsWithRules(planInput), planBilling: prep.billing };
        }
        let failureCode = "";
        const plan = await planRemakeEditsWithModel(
          { model: prep.model, complete: prep.complete },
          planInput,
          { onFailure: (code) => { failureCode = code; } },
        );
        const planBilling = prep.finalBilling();
        const resolved = plan ?? planRemakeEditsWithRules(planInput);
        if (!plan) {
          desktopLog().warn(`[rea-video] remake plan fell back to the local rules: ${planBilling.code ?? failureCode ?? "unavailable"}`);
        }
        return { status: "ready", state, picked, plan: resolved, planBilling };
      }
      // The version a render lands in. A retry reuses the number it was
      // given, so a failed take does not burn a version.
      const version = action === "applyAndRender"
        ? (typeof request.version === "number" && Number.isSafeInteger(request.version) && request.version > 0
          ? request.version
          : await nextLocalRemakeVersion(project))
        : undefined;
      if (action === "save") await saveLocalRemake(project, state.draft);
      if (action === "render" || action === "applyAndRender") {
        await renderLocalRemake(
          project,
          source.video,
          state,
          shots,
          source.outDir,
          strictGreen?.root ?? dirname(process.execPath),
          strictWindowsGreen,
          version,
        );
      }
      const outputRoot = await fs.realpath(join(runner.root, "output"));
      // A versioned render resolves its own file; without one the flat path
      // is the latest take.
      const result = await resolveRerenderResult(
        outputRoot,
        project,
        version === undefined ? localRemakeOutput(project) : localRemakeVersionOutput(project, version),
      );
      if (result) {
        if (action === "open" && await shell.openPath(result.path)) return { status: "failed" };
        state.preview = {
          playbackUrl: issueRerenderPlayback(result),
          filename: result.filename,
          ...(version === undefined ? {} : { version }),
        };
      } else if (action === "open" || action === "render" || action === "applyAndRender") {
        return { status: "failed" };
      }
      return { status: "ready", state, picked };
    } catch (error) {
      if (error instanceof LocalRemakeError) {
        // The detail names the tool and the place that was searched, so the
        // user can act on it instead of guessing what "FFmpeg 不可用" means.
        if (error.detail) desktopLog().warn(`[local-remake] ${error.status}: ${error.detail}`);
        return error.detail ? { status: error.status, detail: error.detail } : { status: error.status };
      }
      desktopLog().warn(`[local-remake] ${action} failed: ${error instanceof Error ? error.message : String(error)}`);
      return { status: "failed" };
    }
  });
  ipcMain.handle(IPC_CHANNELS.externalAppsPresets, () => externalApps.listPresets());
  ipcMain.handle(IPC_CHANNELS.externalAppsManaged, () => {
    const managed = externalApps.listManagedComponentInfo();
    // The managed components live in their own channel, apart from the
    // user-configured entries: a feature that looks for its component here
    // and finds nothing must be able to say *why* in the log.
    desktopLog().info(
      `[external-apps] managed components: ` +
        managed
          .map((item) => `${item.id}=${item.state}${item.message ? ` (${item.message})` : ""}`)
          .join("; ") || "(none)",
    );
    return managed;
  });

  // Installing a managed component is a long download; the renderer asks for
  // it once and then polls the status channel for progress.
  ipcMain.handle(IPC_CHANNELS.externalAppsManagedInstallStatus, () => {
    return componentInstaller?.snapshot() ?? [];
  });
  ipcMain.handle(IPC_CHANNELS.externalAppsManagedInstall, async (_event, id: unknown, token?: unknown) => {
    if (!componentInstaller) throw new Error("NO_INSTALLER");
    if (typeof id !== "string" || !id) throw new Error("INVALID_CONFIG");
    const expected: Record<string, string> = {
      "rea-video": REA_VIDEO_COMPONENT_MANIFEST.version,
      "capsule-cinema": CAPSULE_CINEMA_COMPONENT_MANIFEST.version,
    };
    if (!expected[id]) throw new Error("INVALID_CONFIG");
    // The server owns the live catalog URL and repository token. Read them
    // just before the install so an operator can repoint or rotate without a
    // rebuild; fall back to the build-time values if the server has none.
    const coordinates = await fetchComponentDownloadConfig(
      backendBase,
      typeof token === "string" ? token : "",
    );
    if (coordinates) {
      componentInstaller.configure(coordinates);
      desktopLog().info(
        `[external-apps] component install ${id}: using server-provided distribution coordinates`,
      );
    }
    const state = await componentInstaller.install(id, expected);
    desktopLog().info(
      `[external-apps] component install ${id} -> ${state.state}${state.errorCode ? ` (${state.errorCode})` : ""}`,
    );
    return state;
  });

  // Fill OCR/ASR extras from the distribution point. Uses the server-provided
  // read-only token (same channel as the managed installer) and never pip.
  ipcMain.handle(
    IPC_CHANNELS.externalAppsInstallExtras,
    async (_event, token: unknown) => {
      // Unpack into the copy the registry resolved now. In a dev shell that
      // can be a source checkout with its own venv, not the packaged path.
      const registration = externalApps
        ?.listManagedComponents()
        .find(
          (item) =>
            item.id === REA_VIDEO_COMPONENT_MANIFEST.id &&
            item.state !== "unregistered",
        );
      const paths = registration?.paths ?? null;
      return installReaVideoExtras({
        backendBase,
        loginToken: typeof token === "string" ? token : "",
        appDataDirectory: appDataDir,
        componentDirectory:
          paths?.componentDirectory ??
          join(
            appDataDir,
            "components",
            "rea-video",
            REA_VIDEO_COMPONENT_MANIFEST.version,
          ),
        runtimePath: paths?.runtimePath,
        developerOverride: registration?.developerOverride ?? false,
        version: REA_VIDEO_COMPONENT_MANIFEST.version,
        fetchImpl: net.fetch as typeof fetch,
      });
    },
  );

  ipcMain.handle(IPC_CHANNELS.reaVideoStart, async (_event, input: unknown) => {
    if (!input || typeof input !== "object") throw new Error("INVALID_CONFIG");
    const requested = input as Parameters<ReaVideoClient["start"]>[0];
    // The user's output directory is the default when the caller did not
    // name one: it is the directory they chose for their results, and the
    // tool's own default lives inside the component's install folder.
    const outputRoot = outputDirectoryStore.load().outputRoot;
    let outputDir = requested.outputDir;
    if (!outputDir && outputRoot) {
      const validation = validateOutputDirectory(outputRoot);
      if (!validation.ok) {
        throw new Error(`输出目录不可用：${validation.message}`);
      }
      outputDir = join(validation.path, "rea-video");
    }
    // A copy: the caller's object must not be modified.
    return reaVideoClient.start({ ...requested, outputDir });
  });
  ipcMain.handle(IPC_CHANNELS.reaVideoStatus, async (_event, taskId: unknown) => {
    if (typeof taskId !== "string" || !taskId) throw new Error("INVALID_CONFIG");
    return reaVideoClient.status(taskId);
  });
  ipcMain.handle(IPC_CHANNELS.reaVideoCancel, async (_event, taskId: unknown) => {
    if (typeof taskId !== "string" || !taskId) throw new Error("INVALID_CONFIG");
    return reaVideoClient.cancel(taskId);
  });

  ipcMain.handle(IPC_CHANNELS.capsuleWorkspacesList, async (_event, appId: unknown) => {
    if (typeof appId !== "string" || !appId) throw new Error("INVALID_CONFIG");
    const outputRoot = await capsuleOutputRoot(appId);
    if (!outputRoot) throw new Error("INVALID_CONFIG");
    return listCapsuleWorkspaces(outputRoot);
  });

  ipcMain.handle(
    IPC_CHANNELS.capsuleWorkspaceCheck,
    // The preload bridge sends two positional arguments (see preload/index.ts),
    // not one object: reading `args.appId` here parsed the app id string as an
    // empty object, so every check threw INVALID_CONFIG and every handoff was
    // reported as an incomplete workspace.
    async (_event, appId: unknown, workspaceDir: unknown) => {
      const id = typeof appId === "string" ? appId : "";
      const workspace = typeof workspaceDir === "string" ? workspaceDir.trim() : "";
      if (!id || !workspace || !isAbsolute(workspace)) throw new Error("INVALID_CONFIG");
      const outputRoot = await capsuleOutputRoot(id);
      if (!outputRoot) throw new Error("INVALID_CONFIG");
      // The directory must sit inside the studio's own output tree, or it is
      // not the studio's workspace and the check would say nothing.
      const real = await fs.realpath(workspace).catch(() => null);
      if (!real || !isPathInside(outputRoot, real)) return false;
      return isCapsuleWorkspace(real);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.capsuleStoryboardRead,
    async (_event, args: unknown) => {
      const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
      const appId = typeof input.appId === "string" ? input.appId : "";
      const workspace = typeof input.workspaceDir === "string" ? input.workspaceDir.trim() : "";
      if (!appId || !workspace || !isAbsolute(workspace)) throw new Error("INVALID_CONFIG");
      const outputRoot = await capsuleOutputRoot(appId);
      const studioRoot = await capsuleStudioRoot(appId);
      if (!outputRoot || !studioRoot) throw new Error("INVALID_CONFIG");
      // A directory outside the studio's own output tree holds no workspace
      // the studio could render, so there is nothing to report.
      const real = await fs.realpath(workspace).catch(() => null);
      if (!real || !isPathInside(outputRoot, real)) return null;
      return readCapsuleStoryboard(outputRoot, real, studioRoot);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.capsuleSceneMediaRead,
    async (_event, args: unknown) => {
      const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
      const appId = typeof input.appId === "string" ? input.appId : "";
      const workspace = typeof input.workspaceDir === "string" ? input.workspaceDir.trim() : "";
      const mediaPath = typeof input.path === "string" ? input.path.trim() : "";
      if (!appId || !workspace || !mediaPath) throw new Error("INVALID_CONFIG");
      const outputRoot = await capsuleOutputRoot(appId);
      const studioRoot = await capsuleStudioRoot(appId);
      if (!outputRoot || !studioRoot) throw new Error("INVALID_CONFIG");
      const real = await fs.realpath(workspace).catch(() => null);
      if (!real || !isPathInside(outputRoot, real)) return null;
      const media = await resolveSceneMedia(outputRoot, real, studioRoot, mediaPath);
      if (!media) return null;
      return { ...media, playbackUrl: issueSceneMediaPlayback(media) };
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.capsuleWorkspaceShots,
    async (_event, appId: unknown, workspaceDir: unknown) => {
      const id = typeof appId === "string" ? appId : "";
      const workspace = typeof workspaceDir === "string" ? workspaceDir.trim() : "";
      if (!id || !workspace || !isAbsolute(workspace)) throw new Error("INVALID_CONFIG");
      const outputRoot = await capsuleOutputRoot(id);
      if (!outputRoot) throw new Error("INVALID_CONFIG");
      // Same boundary as the check above: a directory outside the studio's
      // output tree is not a workspace, so it has no shots to list.
      const real = await fs.realpath(workspace).catch(() => null);
      if (!real || !isPathInside(outputRoot, real)) return [];
      const entry = resolveExternalApp(id);
      return listCapsuleShots(real, entry?.path);
    },
  );

}

async function confirmReaVideoOutput(input: Record<string, unknown>, allowCancelled: boolean) {
  const appId = typeof input.appId === "string" ? input.appId : "";
  const jobId = typeof input.jobId === "string" ? input.jobId : "";
  const output = typeof input.outDir === "string" ? input.outDir.trim() : "";
  const entry = resolveExternalApp(appId);
  if (!entry || !isReaVideoApp(entry) || !jobId || !isAbsolute(output)) throw new Error("INVALID_CONFIG");
  // Trust the path only after the configured MCP confirms it for this job.
  const status = await externalApps.invoke(appId, { tool: "get_job", payload: { job_id: jobId }, timeoutMs: 120_000 });
  if (!status.ok || !status.data || typeof status.data !== "object") throw new Error("NOT_FOUND");
  const statusData = status.data as Record<string, unknown>;
  if (statusData.ok === false) throw new Error("NOT_FOUND");
  const reported = statusData.data && typeof statusData.data === "object" ? statusData.data as Record<string, unknown> : statusData;
  if (reported.status !== "completed" && !(allowCancelled && reported.status === "cancelled")) throw new Error("NOT_FOUND");
  const confirmedOutput = typeof reported.out_dir === "string" ? reported.out_dir : typeof reported.out === "string" ? reported.out : "";
  if (!isAbsolute(confirmedOutput)) throw new Error("NOT_FOUND");
  const [outDir, confirmedDir] = await Promise.all([fs.realpath(output), fs.realpath(confirmedOutput)]);
  if (outDir !== confirmedDir || !(await fs.stat(outDir)).isDirectory()) throw new Error("NOT_FOUND");
  const video = typeof reported.video === "string" && isAbsolute(reported.video) ? reported.video : "";
  return { outDir, jobId, video };
}

function issueRerenderPlayback(result: NonNullable<Awaited<ReturnType<typeof resolveRerenderResult>>>): string {
  const capability = randomBytes(32).toString("hex");
  rerenderVideoCapabilities.set(capability, {
    path: result.path, fileName: result.filename, size: result.size,
    modifiedAt: result.modifiedAt, expiresAt: Date.now() + 12 * 60 * 60 * 1000,
  });
  return `octop://app/video/rerender/${capability}`;
}

/**
 * Mint a URL the renderer can load one scene's media from.
 *
 * The renderer has no filesystem access, so the bytes are served by the
 * shell under an unguessable token. The token names exactly one file and
 * is invalidated when the file changes, so a stale preview cannot be
 * mistaken for the current one.
 */
function issueSceneMediaPlayback(
  result: { path: string; filename: string; kind: "image" | "video"; size: number; modifiedAt: number },
): string {
  const capability = randomBytes(32).toString("hex");
  sceneMediaCapabilities.set(capability, {
    path: result.path, fileName: result.filename, size: result.size,
    modifiedAt: result.modifiedAt,
    contentType: result.kind === "image" ? "image/png" : "video/mp4",
    expiresAt: Date.now() + 12 * 60 * 60 * 1000,
  });
  return `octop://app/video/scene/${capability}`;
}

/**
 * Mint a URL the renderer can load one verified creation still image from.
 * One capability per absolute path so repeated snapshots of the same job reuse
 * the same URL; the token expires after 12 hours and is invalidated when the
 * file changes on disk.
 */
async function issueCreationImagePlayback(path: string): Promise<string> {
  const existing = creationImageTokens.get(path);
  if (existing) {
    const item = creationImageCapabilities.get(existing);
    if (item && item.expiresAt > Date.now()) return `octop://app/video/creation-image/${existing}`;
  }
  const stat = await fs.stat(path).catch(() => null);
  if (!stat?.isFile()) return "";
  const ext = path.toLowerCase().endsWith(".png") ? "image/png" : path.toLowerCase().endsWith(".webp") ? "image/webp" : "image/jpeg";
  const capability = randomBytes(32).toString("hex");
  creationImageCapabilities.set(capability, {
    path,
    fileName: path.slice(path.lastIndexOf(sep) + 1),
    size: stat.size,
    modifiedAt: stat.mtimeMs,
    contentType: ext,
    expiresAt: Date.now() + 12 * 60 * 60 * 1000,
  });
  creationImageTokens.set(path, capability);
  return `octop://app/video/creation-image/${capability}`;
}

function resolveCapsuleRemakeRunner(appId?: string) {
  const configured = externalApps.list().filter((entry) =>
    entry.enabled && entry.kind === "mcp" && entry.validation.ok && isCapsuleApp(entry));
  const managed = externalApps.listManagedComponents().find((item) => item.id === "capsule-cinema" && item.state === "ready")?.entry;
  const entries = managed ? [...configured, managed] : configured;
  return findCapsuleRemakeRunner(appId ? entries.filter((entry) => entry.id === appId) : entries);
}

function isCapsuleApp(entry: ExternalAppConfig): boolean {
  return entry.path.toLowerCase().includes("capsule-cinema") || entry.name.toLowerCase().includes("capsule") || entry.name.includes("胶囊");
}

/**
 * Read a workspace's editable snapshot.
 *
 * Both the single-shot planner and the change-card planner read the project
 * through this one function, so the checks a workspace has to pass are the
 * same for both — a change card can never be planned for a workspace the
 * single-shot path would refuse.
 */
async function readCapsuleProjectSnapshot(
  appId: string,
  workspaceDir: string,
): Promise<
  | { ok: true; snapshot: CapsuleSnapshot }
  | { ok: false; status: string; issues: string[] }
> {
  const entry = resolveExternalApp(appId);
  const configuredEntry = externalApps.list().find((candidate) => candidate.id === appId);
  if (!entry || !entry.enabled || !isCapsuleApp(entry) || (configuredEntry !== undefined && !configuredEntry.validation.ok)) return { ok: false, status: "unavailable", issues: ["Capsule Cinema is not available"] };
  if (entry.kind !== "mcp") return { ok: false, status: "update-required", issues: ["This Capsule Cinema installation needs an MCP editing companion"] };
  const outputRoot = await fs.realpath(join(entry.path, "output")).catch(() => null);
  const workspace = await fs.realpath(workspaceDir).catch(() => null);
  if (!outputRoot || !workspace || !isPathInside(outputRoot, workspace) || await isCreationWorkspace(workspace) || !(await fs.stat(workspace).catch(() => null))?.isDirectory()) return { ok: false, status: "invalid_workspace", issues: ["Workspace is outside the registered Capsule output directory"] };
  const tools = await externalApps.listTools(appId);
  if (!tools.some((item) => item.name === "read_editable_project")) return { ok: false, status: "update-required", issues: ["Capsule Cinema does not expose read_editable_project"] };
  const invoked = await externalApps.invoke(appId, { tool: "read_editable_project", payload: { workspace_dir: workspace }, timeoutMs: 120_000 });
  if (!invoked.ok) return { ok: false, status: invoked.code || "failed", issues: [invoked.message] };
  const envelope = invoked.data && typeof invoked.data === "object" ? invoked.data as Record<string, unknown> : {};
  const data = (envelope.data && typeof envelope.data === "object" ? envelope.data : envelope) as Record<string, unknown>;
  if (envelope.ok === false || data.ok === false) return { ok: false, status: typeof envelope.status === "string" ? envelope.status : "failed", issues: Array.isArray(envelope.issues) ? envelope.issues.filter((item): item is string => typeof item === "string") : [invoked.message] };
  return { ok: true, snapshot: data as unknown as CapsuleSnapshot };
}

/**
 * Resolve an entry by id, user-configured first and managed second.
 *
 * The Capsule Cinema studio is normally a managed component, so it is not in
 * the user's external-app store; looking only at `list()` made every IPC that
 * needs its directory treat a ready studio as "not configured".
 *
 * A configured entry that the shell cannot start is skipped: the legacy
 * preset still points at `D:\rea-video`, which does not exist on this
 * machine, and it shadowed the managed component the shell had ready.
 */
function resolveExternalApp(appId: string): ExternalAppConfig | null {
  return resolveExternalAppEntry(
    appId,
    externalApps.list(),
    externalApps.listManagedComponents(),
  );
}

async function capsuleOutputRoot(appId: string): Promise<string | null> {
  const entry = resolveExternalApp(appId);
  if (!entry || !entry.enabled || !isCapsuleApp(entry)) return null;
  return fs.realpath(join(entry.path, "output")).catch(() => null);
}

interface PlannerBillingAck {
  taskId: string;
  callId: string;
  quoteId: string;
  pricingVersion: number;
  ackQuota: number;
}

function parsePlannerBillingAck(raw: unknown): PlannerBillingAck | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.taskId !== "string" || typeof value.callId !== "string" || typeof value.quoteId !== "string") return null;
  if (typeof value.pricingVersion !== "number" || !Number.isInteger(value.pricingVersion) || value.pricingVersion < 1) return null;
  if (typeof value.ackQuota !== "number" || !Number.isInteger(value.ackQuota) || value.ackQuota < 0) return null;
  return {
    taskId: value.taskId,
    callId: value.callId,
    quoteId: value.quoteId,
    pricingVersion: value.pricingVersion,
    ackQuota: value.ackQuota,
  };
}

function plannerCallInfo(input: {
  taskId: string | null;
  callId: string | null;
  status: string;
  code?: string;
  message?: string;
  quote?: BudgetQuote | null;
  billingUncertain?: boolean;
  finishReason?: string | null;
  truncated?: boolean;
  netCredits?: string | null;
}): BillingCallInfo {
  return {
    taskId: input.taskId,
    callId: input.callId,
    status: input.status,
    ...(input.code ? { code: input.code } : {}),
    ...(input.message ? { message: input.message } : {}),
    ...(input.quote ? { quote: input.quote } : {}),
    ...(input.billingUncertain !== undefined ? { billingUncertain: input.billingUncertain } : {}),
    ...(input.finishReason !== undefined ? { finishReason: input.finishReason } : {}),
    ...(input.truncated !== undefined ? { truncated: input.truncated } : {}),
    ...(input.netCredits !== undefined ? { netCredits: input.netCredits } : {}),
  };
}

type PlannerBillingPrep =
  | { state: "ready"; model: string; complete: LlmCompleter; finalBilling: () => BillingCallInfo }
  | { state: "quote_required"; billing: BillingCallInfo }
  | { state: "fallback"; billing: BillingCallInfo; reason: string };

/**
 * Run the config/balance -> quote -> confirm -> completion preparation for a
 * planner model call through the main-process billing relay.
 *
 * Without a user acknowledgement only a read-only quote is requested; the
 * caller returns it to the UI and no model call is made. Capability or credit
 * failures return a fallback record so the planner keeps its free rules path.
 */
async function preparePlannerBilling(input: {
  token: string;
  messages: LlmMessage[];
  maxTokens: number;
  billing: PlannerBillingAck | null;
  scope?: string;
}): Promise<PlannerBillingPrep> {
  const log = desktopLog();
  const scope = input.scope ?? "planner";
  const service = billingService;
  if (!service || !backendBase) {
    log.warn(`[planner-billing] fallback scope=${scope} reason=service_unavailable`);
    return {
      state: "fallback",
      reason: "积分计费服务未就绪，已回落到本地规则。",
      billing: plannerCallInfo({ taskId: input.billing?.taskId ?? null, callId: input.billing?.callId ?? null, status: "unavailable", code: OCTOP_ERROR_CODES.billingUnavailable }),
    };
  }
  if (!input.token) {
    log.warn(`[planner-billing] fallback scope=${scope} reason=token_missing`);
    return {
      state: "fallback",
      reason: "本机没有可用的登录状态，已回落到本地规则。",
      billing: plannerCallInfo({ taskId: input.billing?.taskId ?? null, callId: input.billing?.callId ?? null, status: "unavailable", code: OCTOP_ERROR_CODES.authRequired }),
    };
  }
  const configResult = await service.getConfig(input.token);
  if (!configResult.ok) {
    const code = configResult.code;
    log.warn(`[planner-billing] fallback scope=${scope} reason=config_unavailable code=${code}`);
    const reason =
      code === OCTOP_ERROR_CODES.accessExpired ? "本应用的授权已到期，已回落到本地规则。"
        : code === OCTOP_ERROR_CODES.accessDenied ? "当前账号没有使用本应用的权限，已回落到本地规则。"
          : code === OCTOP_ERROR_CODES.upgradeRequired ? "当前客户端版本过旧，已回落到本地规则。"
            : "模型计费配置不可用，已回落到本地规则。";
    return {
      state: "fallback",
      reason,
      billing: plannerCallInfo({ taskId: input.billing?.taskId ?? null, callId: input.billing?.callId ?? null, status: "unavailable", code, message: configResult.message }),
    };
  }
  const model = configResult.config.model;
  const ack = input.billing;
  const ackRef = ack ? ` task=${safeLogId(ack.taskId)} call=${safeLogId(ack.callId)}` : "";
  const quoteMaxTokens = configResult.config.maxTokens !== null ? Math.min(input.maxTokens, configResult.config.maxTokens) : input.maxTokens;
  if (!ack) {
    const quoted = await service.quote(input.token, { messages: input.messages, maxTokens: quoteMaxTokens });
    if (!quoted.ok) {
      log.warn(`[planner-billing] quote failed scope=${scope} code=${quoted.code}`);
      return {
        state: "fallback",
        reason: `计费报价不可用（${quoted.code}），已回落到本地规则。`,
        billing: plannerCallInfo({ taskId: null, callId: null, status: "unavailable", code: quoted.code, message: quoted.message }),
      };
    }
    const quote = quoted.quote;
    if (quote.submittable) {
      log.info(
        `[planner-billing] quote ready scope=${scope} model=${model} max_tokens=${quoteMaxTokens} estimated_quota=${quote.estimatedQuota ?? "-"} task=${safeLogId(quoted.taskId)} call=${safeLogId(quoted.callId)}`,
      );
      return {
        state: "quote_required",
        billing: plannerCallInfo({ taskId: quoted.taskId, callId: quoted.callId, status: "payment_required", message: "调用模型会消耗积分，请确认预估费用。", quote }),
      };
    }
    if (quote.status === "insufficient" || quote.sufficient === false) {
      log.warn(
        `[planner-billing] quote blocked scope=${scope} model=${model} status=${quote.status} code=${OCTOP_ERROR_CODES.creditInsufficient} shortfall=${quote.shortfallCredits ?? "-"}`,
      );
      const shortfall = quote.shortfallCredits ? `（还差 ${quote.shortfallCredits} 积分）` : "";
      return {
        state: "fallback",
        reason: `积分不足${shortfall}，已回落到本地规则。`,
        billing: plannerCallInfo({ taskId: quoted.taskId, callId: quoted.callId, status: "insufficient", code: OCTOP_ERROR_CODES.creditInsufficient, quote }),
      };
    }
    log.warn(
      `[planner-billing] quote blocked scope=${scope} model=${model} status=${quote.status} code=${OCTOP_ERROR_CODES.billingUnavailable}`,
    );
    return {
      state: "fallback",
      reason: "当前应用未启用积分计费，已回落到本地规则。",
      billing: plannerCallInfo({ taskId: quoted.taskId, callId: quoted.callId, status: "unavailable", code: OCTOP_ERROR_CODES.billingUnavailable, quote }),
    };
  }
  log.info(
    `[planner-billing] confirm ready scope=${scope} model=${model} max_tokens=${input.maxTokens}${ackRef}`,
  );
  let finalBilling: BillingCallInfo | null = null;
  const expected = messagesFingerprint(input.messages);
  const complete: LlmCompleter = async (request) => {
    if (messagesFingerprint(request.messages) !== expected) {
      log.warn(`[planner-billing] complete blocked scope=${scope} reason=input_changed${ackRef}`);
      const message = "报价对应的输入已变化，请重新确认。";
      finalBilling = plannerCallInfo({ taskId: ack.taskId, callId: ack.callId, status: "payment_required", code: OCTOP_ERROR_CODES.budgetReconfirm, message });
      return { ok: false, code: OCTOP_ERROR_CODES.budgetReconfirm, message, billingUncertain: false };
    }
    const result = await service.complete(input.token, {
      taskId: ack.taskId,
      callId: ack.callId,
      model,
      messages: request.messages,
      stream: false,
      budget: { quoteId: ack.quoteId, pricingVersion: ack.pricingVersion, ackQuota: ack.ackQuota },
    });
    if (!result.ok) {
      log.warn(
        `[planner-billing] complete failed scope=${scope} code=${result.code} uncertain=${result.billingUncertain === true}${ackRef}`,
      );
      finalBilling = plannerCallInfo({
        taskId: ack.taskId,
        callId: ack.callId,
        status: result.billingUncertain ? "pending" : "failed",
        code: result.code,
        message: result.message,
        billingUncertain: result.billingUncertain,
      });
      return { ok: false, code: result.code, message: result.message, billingUncertain: result.billingUncertain };
    }
    const outcome = result.outcome;
    if (outcome.kind === "result") {
      const truncated = (outcome.finishReason ?? "").toLowerCase() === "length";
      log.info(
        `[planner-billing] complete ok scope=${scope} status=${outcome.billingStatus || "-"} finish=${outcome.finishReason ?? "-"} truncated=${truncated}${ackRef}`,
      );
      finalBilling = plannerCallInfo({
        taskId: outcome.taskId,
        callId: outcome.callId,
        status: outcome.billingStatus || "unknown",
        finishReason: outcome.finishReason,
        truncated,
      });
      return { ok: true, content: outcome.content, finishReason: outcome.finishReason, billingStatus: outcome.billingStatus };
    }
    const status = outcome.kind === "status" ? outcome.billingStatus || "processing" : `unknown_${outcome.reason}`;
    log.warn(
      `[planner-billing] complete pending scope=${scope} state=${status}${ackRef}`,
    );
    const code = outcome.kind === "status" ? "BILLING_PENDING" : OCTOP_ERROR_CODES.network;
    const message = "模型调用结果待核对，请按任务 ID 查询账单。";
    finalBilling = plannerCallInfo({ taskId: outcome.taskId, callId: outcome.callId, status, code, message, billingUncertain: true });
    return { ok: false, code, message, billingUncertain: true };
  };
  return {
    state: "ready",
    model,
    complete,
    finalBilling: () => finalBilling ?? plannerCallInfo({ taskId: ack.taskId, callId: ack.callId, status: "unknown" }),
  };
}

/**
 * The fallback notice for a host that could not be used.
 *
 * The wording decides what the user does next, so each cause names the fix
 * instead of calling the machine incapable. A checkout that never built the
 * host is the common case and the easiest one to misread: the old single
 * message sent people to check their WeChat installation for a build problem.
 */
function hostUnavailableMessage(reason: HostUnavailableReason): { zh: string; en: string } {
  switch (reason) {
    case "host-missing":
      return {
        zh: "微信快速登录组件未构建，已切换到扫码登录。请在 desktop/sso-host 目录执行 go build -o build/octop-sso-host.exe . 后重试。",
        en: "The WeChat quick-login host is not built, so QR login is used instead. Run \"go build -o build/octop-sso-host.exe .\" in desktop/sso-host and retry.",
      };
    case "runtime-missing":
      return {
        zh: "本机缺少 WebView2 运行时，已切换到扫码登录。安装 WebView2 Runtime 后即可使用快速登录。",
        en: "The WebView2 runtime is missing, so QR login is used instead. Install the WebView2 Runtime to enable quick login.",
      };
    case "host-spawn-failed":
      return {
        zh: "微信快速登录组件无法启动，已切换到扫码登录。",
        en: "The WeChat quick-login host could not start, so QR login is used instead.",
      };
    case "unsupported-platform":
      return {
        zh: "当前系统不支持微信快速登录，已切换到扫码登录。",
        en: "WeChat quick login is not supported on this system, so QR login is used instead.",
      };
  }
}

/**
 * The root of the configured Capsule Cinema install.
 *
 * The studio resolves the media paths it writes into the storyboard against
 * its own root, so the shell has to resolve them against the same place to
 * tell a generated clip from one that was only planned.
 */
async function capsuleStudioRoot(appId: string): Promise<string | null> {
  const entry = (await externalApps.list()).find((candidate) => candidate.id === appId && candidate.enabled && candidate.kind === "mcp");
  if (!entry || !isCapsuleApp(entry)) return null;
  return fs.realpath(entry.path).catch(() => null);
}

/**
 * Accept an entry from the renderer.
 *
 * A missing id means "create a new entry", so the shell assigns one. Every
 * other field is validated here — the renderer may not smuggle an arbitrary
 * shape into the store.
 */
function parseExternalAppEntry(raw: unknown): ExternalAppConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;

  const id = typeof entry.id === "string" && entry.id.trim()
    ? entry.id.trim()
    : newExternalAppId();
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  if (!name) return null;

  const kind = entry.kind === "mcp" ? "mcp" : entry.kind === "cli" ? "cli" : null;
  if (!kind) return null;

  const path = typeof entry.path === "string" ? entry.path.trim() : "";
  if (!path) return null;

  const command = typeof entry.command === "string" ? entry.command.trim() : "";
  if (!command) return null;

  const args = Array.isArray(entry.args)
    ? entry.args.filter((arg): arg is string => typeof arg === "string")
    : [];

  const cwd = typeof entry.cwd === "string" ? entry.cwd.trim() : "";
  const description =
    typeof entry.description === "string" ? entry.description.trim() : "";

  return {
    id,
    name,
    kind,
    path,
    command,
    args,
    cwd: cwd || null,
    description: description || null,
    enabled: entry.enabled !== false,
  };
}

function registerIpcHandlers(): void {
  ipcMain.handle(CAPSULE_CONVERSATION_CHANNEL, (event, request: unknown): ReplyV1 => {
    if (!isTrustedIpcSender(event)) return { ok: false, code: "INVALID_INPUT" };
    return runCapsuleConversation(request);
  });

  ipcMain.handle(IPC_CHANNELS.getPlatformInfo, (): PlatformInfo => ({
    platform: process.platform as PlatformInfo["platform"],
    arch: process.arch,
    isDesktop: true,
  }));

  // Folder chooser used by the external-application configuration. The
  // contract and the preload already expose this channel; the handler was
  // missing, so every call used to hang.
  ipcMain.handle(
    IPC_CHANNELS.openDirectoryPicker,
    async (event): Promise<string | null> => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const options = {
        title: "选择应用目录",
        properties: ["openDirectory", "createDirectory"] as ("openDirectory" | "createDirectory")[],
      };
      const result = win
        ? await dialog.showOpenDialog(win, { ...options })
        : await dialog.showOpenDialog({ ...options });
      const picked = result.filePaths[0];
      return result.canceled || !picked ? null : picked;
    },
  );

  // File chooser. The contract and the preload already expose this channel;
  // the handler was missing, so every call used to hang. Video files are the
  // common case (the rea-video breakdown picks a clip), so the filter starts
  // there but still allows any file.
  ipcMain.handle(
    IPC_CHANNELS.openFilePicker,
    async (event): Promise<string | null> => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const options = {
        title: "选择文件",
        properties: ["openFile"] as ("openFile")[],
        filters: [
          {
            name: "视频文件",
            extensions: [
              "mp4",
              "mov",
              "mkv",
              "avi",
              "webm",
              "flv",
              "wmv",
              "m4v",
              "mpg",
              "mpeg",
            ],
          },
          { name: "所有文件", extensions: ["*"] },
        ],
      };
      const result = win
        ? await dialog.showOpenDialog(win, { ...options })
        : await dialog.showOpenDialog({ ...options });
      const picked = result.filePaths[0];
      return result.canceled || !picked ? null : picked;
    },
  );

  ipcMain.handle(IPC_CHANNELS.windowsMenuModel, () => {
    if (!usesCaptionOverlay()) return null;
    return windowsMenuModel(app.getLocale());
  });
  ipcMain.handle(IPC_CHANNELS.windowsMenuInvoke, (event, id: unknown) => {
    const command = windowsMenuCommandId(id);
    if (!command || !usesCaptionOverlay()) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    runWindowsMenuCommand(win, command);
  });

  ipcMain.on(IPC_CHANNELS.windowMinimize, (event) => {
    linuxCaptionWindow(event.sender)?.minimize();
  });
  ipcMain.on(IPC_CHANNELS.windowToggleMaximize, (event) => {
    const win = linuxCaptionWindow(event.sender);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on(IPC_CHANNELS.windowClose, (event) => {
    linuxCaptionWindow(event.sender)?.close();
  });
  ipcMain.handle(IPC_CHANNELS.windowIsMaximized, (event): boolean => {
    return linuxCaptionWindow(event.sender)?.isMaximized() ?? false;
  });

  ipcMain.handle(IPC_CHANNELS.clientSettingsGet, (): ClientSettings => settingsStore.load());
  ipcMain.handle(IPC_CHANNELS.clientSettingsSet, (_e, patch: Partial<ClientSettings>) => {
    const saved = settingsStore.save(patch);
    closeBehavior = saved.closeBehavior;
    return saved;
  });

  // The output directory of the video tools. The user picks it in the
  // Dashboard, so the shell owns the check: it is the only side that can look
  // at the filesystem.
  ipcMain.handle(
    IPC_CHANNELS.outputDirectoryGet,
    (): OutputDirectorySettings => outputDirectoryStore.load(),
  );
  ipcMain.handle(
    IPC_CHANNELS.outputDirectorySet,
    (_e, settings: unknown): OutputDirectorySettings => {
      const raw = settings && typeof settings === "object"
        ? (settings as { outputRoot?: unknown })
        : {};
      const requested = typeof raw.outputRoot === "string" ? raw.outputRoot : "";
      // An empty value clears the setting — the tools fall back to their own
      // default. Anything else has to be a usable directory, so a broken path
      // is never stored: the next run would fail with the same message the
      // user already saw.
      if (requested.trim()) {
        const validation = validateOutputDirectory(requested, { create: true });
        if (!validation.ok) throw new Error(validation.message);
        return outputDirectoryStore.save({ outputRoot: validation.path });
      }
      return outputDirectoryStore.save({ outputRoot: "" });
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.outputDirectoryValidate,
    (_e, path: unknown): OutputDirectoryValidation => {
      if (typeof path !== "string") {
        return {
          ok: false,
          code: "EMPTY",
          message: "尚未设置输出目录",
          path: "",
        };
      }
      // The candidate directory is created when it does not exist yet: the
      // user named it as the place for their results, so making it is part
      // of accepting it.
      return validateOutputDirectory(path, { create: true });
    },
  );

  // Synchronous on purpose: the renderer builds WebSocket URLs inside render
  // paths and cannot await (§5.2). Answers null (never the sidecar port) while
  // no relay is listening.
  ipcMain.on(IPC_CHANNELS.wsEndpoint, (event) => {
    event.returnValue = wsRelay?.endpoint ?? null;
  });

  // Dashboard bundle update (§13 M4). Takes no arguments: `checkNow` re-reads
  // the manifest itself, so the renderer can never name a URL (§9).
  ipcMain.handle(IPC_CHANNELS.dashboardUpdateCheck, async (): Promise<DashboardUpdateResult> => {
    const current = dashboardActiveVersion();
    if (!dashboardUpdater) {
      return { status: "failed", version: null, current, detail: "hot update unavailable" };
    }
    try {
      const outcome = await dashboardUpdater.checkNow();
      // `disabled`/`not-due`/`error` are shell-side states the page does not
      // need to distinguish; they all read as "nothing to install".
      const status =
        outcome.status === "disabled" || outcome.status === "not-due" || outcome.status === "error"
          ? "up-to-date"
          : outcome.status;
      return {
        status,
        version: outcome.status === "updated" ? outcome.version : null,
        current,
        detail: "detail" in outcome ? outcome.detail : "",
      };
    } catch (err) {
      return { status: "failed", version: null, current, detail: errorMessageOf(err) };
    }
  });

  // Renderer log lines (the login chain mostly). The renderer cannot write to
  // the shell's log file, and its console output dies with the window, so the
  // chain reports here and lands in the same `desktop.log`.
  //
  // The message is sanitised: it is a log line, not a command. A page that
  // manages to call this must not be able to forge the level, smuggle newlines
  // that split one entry into several, or grow the file without bound.
  ipcMain.handle(
    IPC_CHANNELS.logWrite,
    (_event, level: unknown, message: unknown): void => {
      const line = sanitizeRendererLog(level, message);
      if (!line) return;
      desktopLog()[line.level](line.message);
    },
  );

  ipcMain.handle(IPC_CHANNELS.checkForUpdates, async (): Promise<UpdateCheckResult> => {
    const disabled = shellUpdateDisabledReason();
    if (disabled) {
      desktopLog().info(`[update] check skipped reason=${disabled} version=${appVersion}`);
      return {
        status: "up-to-date",
        currentVersion: appVersion,
        latestVersion: appVersion,
        error: null,
      };
    }
    try {
      const { manifest, stableOnly } = await fetchUpdateManifest();
      const platform = platformAssetKey(process.platform, process.arch);
      // Channel head is what the page shows, even when it is not an upgrade.
      // The installable selection still has to be newer and carry a local asset.
      const listed = channelHeadTag(manifest, stableOnly);
      const selected = selectRelease(manifest, appVersion, platform, stableOnly);
      if (!selected) {
        return { status: "up-to-date", currentVersion: appVersion, latestVersion: listed, error: null };
      }
      return {
        status: "update-available",
        currentVersion: appVersion,
        latestVersion: selected.tag,
        error: null,
      };
    } catch (err) {
      return {
        status: "error",
        currentVersion: appVersion,
        latestVersion: null,
        error: errorMessageOf(err),
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.installUpdate, async (event) => {
    // The page already confirmed. Ignore every argument and re-select the
    // release here, so the renderer cannot name a package URL (§6.2).
    if (updateInFlight) return;
    const win = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getAllWindows()[0] ?? null;
    const disabled = shellUpdateDisabledReason();
    if (disabled === "windows_green") {
      desktopLog().warn("[update] install blocked reason=windows_green");
      await showShellMessage(
        win,
        "绿色版请手动更新",
        "请下载新的 ZIP 并解压到新目录。退出旧版后，将原有 data 目录复制到新目录。",
      );
      return;
    }
    if (disabled === "dev") {
      desktopLog().warn("[update] install blocked reason=dev");
      await showShellMessage(
        win,
        "开发模式不安装更新",
        "请更新源码，热加载会重新构建并启动应用。",
      );
      return;
    }

    let selected: SelectedRelease | null;
    try {
      selected = await resolveSelectedRelease();
    } catch (err) {
      await showShellError(win, "检查更新失败", errorMessageOf(err));
      return;
    }
    if (!selected) {
      await showShellMessage(win, "已是最新版本", `当前版本 ${appVersion}。`);
      return;
    }

    const outcome = await runShellUpdate(win, selected);
    if (!outcome.ok) {
      await showShellError(win, "升级失败", outcome.message);
      return;
    }
    // §6.3 step 3: the installer owns the rest — hand it our exit.
    app.quit();
  });

  // Python runtime shards. The bridge never sees a URL or manifest; it can only
  // ask for a named part and read the current snapshot.
  ipcMain.handle(
    IPC_CHANNELS.runtimeRequest,
    async (_event, action: unknown, payload: unknown): Promise<unknown> => {
      // The shards go into the application data directory, so a green build
      // keeps them inside the application folder.
      const manager = getRuntimeManager(appDataDir) ?? runtimeInstallManager;
      const args = (payload ?? {}) as Record<string, unknown>;
      const fail = (code: RuntimeErrorCode): never => {
        throw new RuntimeInstallError(code);
      };
      if (action === "parts" || action === "status") {
        return manager?.snapshot() ?? { version: 1, ready: false, parts: [] };
      }
      if (action === "install_part") {
        if (!manager) fail("RUNTIME_UNAVAILABLE");
        const part = args.part;
        if (typeof part !== "string" || !part.trim()) fail("NOT_FOUND");
        // The server owns the live catalog URL and repository token. Read them
        // just before the install so an operator can repoint or rotate without
        // a rebuild; fall back to the build-time values if the server has none.
        const coordinates = await fetchComponentDownloadConfig(
          backendBase,
          typeof args.token === "string" ? args.token : "",
        );
        if (coordinates?.runtimeManifestURL) {
          (manager as RuntimeManager).configure({
            manifestURL: coordinates.runtimeManifestURL,
            token: coordinates.token,
          });
          desktopLog().info(
            "[runtime] shard install: using server-provided distribution coordinates",
          );
        } else if (coordinates?.token) {
          (manager as RuntimeManager).configure({ token: coordinates.token });
        }
        await (manager as RuntimeManager).installPart(String(part).trim());
        return (manager as RuntimeManager).snapshot();
      }
      fail("NOT_FOUND");
    },
  );

  ipcMain.handle(IPC_CHANNELS.sessionRegister, async (_event, accessToken: unknown): Promise<boolean> => {
    if (!isUsableAccessToken(accessToken)) return false;
    const ok = await (deviceSession?.register(accessToken) ?? Promise.resolve(false));
    if (ok) {
      // Resolve the verified owner inside the shell and scope all drama data
      // to it. Falls back to the offline account when no backend is available.
      try {
        dramaAccountId = await verifiedLibraryOwner(accessToken, backendBase);
      } catch {
        dramaAccountId = "local-offline";
      }
    }
    return ok;
  });

  ipcMain.handle(IPC_CHANNELS.sessionRenew, (): Promise<IssuedSession | null> => {
    return deviceSession?.renew() ?? Promise.resolve(null);
  });

  ipcMain.handle(IPC_CHANNELS.sessionRevoke, async (_event, accessToken: unknown): Promise<boolean> => {
    if (!isUsableAccessToken(accessToken)) return false;
    try {
      const ok = (await deviceSession?.revoke(accessToken)) ?? false;
      if (ok) dramaAccountId = "local-offline";
      return ok;
    } finally {
      // Logging out drops the app ticket, issued quotes, in-flight requests
      // and every tool adaptor tied to this account immediately.
      billingService?.clearSession(accessToken);
      await billingAdaptors?.closeByToken(accessToken).catch(() => undefined);
    }
  });

  if (billingService) {
    registerBillingIpc(ipcMain, {
      service: billingService,
      channels: IPC_CHANNELS,
      isTrustedSender: (event) => isTrustedIpcSender(event),
      verifyUser: async (token) => {
        try {
          return await verifiedLibraryOwner(token, backendBase);
        } catch {
          return null;
        }
      },
    });
  }

  // WeChat SSO (S7): the shell owns the OAuth window and returns only the
  // one-time exchange code. The renderer then calls /auth/oidc/exchange itself;
  // no token, cookie or cross-origin postMessage crosses this bridge.
  ipcMain.handle(IPC_CHANNELS.ssoRequest, async ({ sender }, kind: unknown): Promise<string> => {
    if (kind !== DESKTOP_SSO_KIND || !backendBase) throw new SsoError("start");
    const base = backendBase;
    const benchmarkMode = app.isPackaged ? undefined : process.env.OCTOP_WECHAT_LOGIN_BENCHMARK;
    if (benchmarkMode === "qr") {
      desktopLog().info("[sso] benchmark path=qr");
      return (await runDesktopSso(base, kind, { qrOnly: true })).code;
    }
    if (benchmarkMode === "bridge") desktopLog().info("[sso] benchmark path=bridge");
    const request = new AbortController();
    const cancel = () => request.abort();
    const onNavigation = ({ isMainFrame, isSameDocument }: Electron.WebContentsDidStartNavigationEventParams) => {
      if (isMainFrame && !isSameDocument) cancel();
    };
    if (sender.isDestroyed()) throw new SsoError("cancelled");
    sender.once("destroyed", cancel);
    sender.once("render-process-gone", cancel);
    sender.on("did-start-navigation", onNavigation);
    app.once("before-quit", cancel);
    try {
      const preloaded = preloadedWebView2Sso;
      preloadedWebView2Sso = undefined;
      const result = preloaded
        ? await preloaded.authorize(request.signal)
        : await runWebView2Sso(base, kind, {
          appPath: app.getAppPath(),
          isPackaged: app.isPackaged,
          signal: request.signal,
        });
      return result.code;
    } catch (err) {
      if (request.signal.aborted) throw new SsoError("cancelled");
      if (benchmarkMode === "bridge" || !isHostUnavailable(err)) throw err;
      const reason = hostUnavailableReason(err) ?? "host-missing";
      desktopLog().warn(`[sso] WebView2 host unavailable (${reason}); switching to QR login`);
      // The cause decides what the user can act on. A checkout that never
      // built the host is a build problem, not a machine problem, and saying
      // otherwise sends the user hunting for their WeChat installation.
      const message = hostUnavailableMessage(reason);
      const options = {
        type: "info" as const,
        message: app.getLocale().toLowerCase().startsWith("zh") ? message.zh : message.en,
        signal: request.signal,
      };
      const parent = BrowserWindow.fromWebContents(sender);
      try {
        if (parent) await dialog.showMessageBox(parent, options);
        else await dialog.showMessageBox(options);
      } catch {
        desktopLog().warn("[sso] fallback notice failed; continuing to QR login");
      }
      if (request.signal.aborted) throw new SsoError("cancelled");
      const result = await runDesktopSso(base, kind);
      return result.code;
    } finally {
      sender.removeListener("destroyed", cancel);
      sender.removeListener("render-process-gone", cancel);
      sender.removeListener("did-start-navigation", onNavigation);
      app.removeListener("before-quit", cancel);
    }
  });

  ipcMain.handle(IPC_CHANNELS.devSsoRequest, (event, kind: unknown): Promise<string> =>
    requestDesktopSso(event, kind, {
      backendBase: () => backendBase,
      dashboardOrigin: () => dashboardOrigin,
    }),
  );

  // The page reports its theme so the native controls follow it; window buttons
  // themselves are native and never cross this bridge. The preference is also
  // the device setting the next Early Window paints from — the splash cannot
  // read the Dashboard's localStorage.
  ipcMain.on(IPC_CHANNELS.windowChromeTheme, (event, theme: unknown) => {
    const parsed = parseWindowChromeTheme(theme);
    if (!parsed) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) applyWindowChromeTheme(win, parsed);
    if (parsed.scheme && settingsStore.load().themeBackground !== parsed.scheme) {
      settingsStore.save({ themeBackground: parsed.scheme });
    }
  });
}

/** Append the desktop log path so a packaged failure says where to look. */
function errorDetail(detail?: string): string | undefined {
  const path = desktopLog().path;
  const text = [detail, path ? `日志: ${path}` : ""].filter((line) => line).join("\n");
  return text || undefined;
}

function openExternal(url: string): void {
  if (isExternalLink(url)) void shell.openExternal(url);
}

/** Close-to-tray and the "backend ready" signal. Shared by the first window and a later one. */
function watchDashboardLifetime(win: BrowserWindow): void {
  win.on("close", (event) => {
    if (
      !shouldKeepWindowOnClose({
        platform: process.platform,
        closeBehavior,
        quitting,
        trayReady: tray !== null,
      })
    ) {
      return;
    }
    // Hide instead of destroy. macOS comes back from the Dock; Windows and
    // Linux come back from the tray icon. The next click shows this same
    // window rather than a fresh load.
    event.preventDefault();
    win.hide();
    // Hiding the last window makes Windows drop a bitmap tray icon. Put the
    // same image back so the notification area still has a way to reopen.
    if (tray && trayIcon && !tray.isDestroyed()) tray.setImage(trayIcon);
  });
  win.webContents.on("did-finish-load", () => {
    if (win.isDestroyed()) return;
    win.webContents.send(IPC_CHANNELS.onBackendReady, { ok: true });
  });
}

/** Linux page-drawn caption buttons. Other platforms keep the native ones. */
function linuxCaptionWindow(sender: WebContents): BrowserWindow | null {
  if (process.platform !== "linux") return null;
  const win = BrowserWindow.fromWebContents(sender);
  if (!win || win.isDestroyed()) return null;
  return win;
}

/** Tell the page when maximize flips, so the glyph can switch to restore. */
function watchLinuxCaptionState(win: BrowserWindow): void {
  if (process.platform !== "linux") return;
  const publish = () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send(IPC_CHANNELS.windowMaximized, win.isMaximized());
  };
  win.on("maximize", publish);
  win.on("unmaximize", publish);
}

function openDashboardWindow(appOrigin: string): BrowserWindow {
  dashboardOrigin = appOrigin;
  const chromeTheme = resolveWindowChromeTheme(settingsStore.load().themeBackground);
  const win = createMainWindow({
    preload: PRELOAD_PATH,
    theme: chromeTheme,
    backgroundColor: windowBackground(chromeTheme.mode),
    entryUrl: dashboardEntryUrl(chromeTheme.scheme ?? chromeTheme.mode, appOrigin),
    appOrigin,
    onNavigate: openExternal,
  });
  watchDashboardLifetime(win);
  watchLinuxCaptionState(win);
  return win;
}

/**
 * Remote thin shell: load a full remote Dashboard with no local backend and no
 * `octop://` scheme. It gets a narrow preload that exposes only the video
 * environment bridge, so local component downloads remain available while the
 * page cannot reach the local shell bridge.
 */
function openRemoteDashboardWindow(remoteUrl: string): BrowserWindow {
  const appOrigin = remoteAppOrigin(remoteUrl);
  dashboardOrigin = remoteUrl;
  const chromeTheme = resolveWindowChromeTheme(settingsStore.load().themeBackground);
  const win = new BrowserWindow({
    title: "Octop",
    width: DEFAULT_WINDOW_SIZE.width,
    height: DEFAULT_WINDOW_SIZE.height,
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    show: false,
    // Native title bar + caption buttons: the remote page is the web build and
    // does not draw the shell's in-page menu/caption row.
    backgroundColor: windowBackground(chromeTheme.mode),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      // Video-only preload: no octopDesktop, no local file/shell surface.
      preload: VIDEO_PRELOAD_PATH,
    },
  });
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // The remote Web build logs in with window.open("about:blank", "octop-sso",
    // "...noopener=no"), assigns the OAuth URL, then waits for the callback
    // page to postMessage the token back through window.opener. Denying this
    // popup breaks WeChat SSO ("请允许弹出窗口以继续单点登录"). Allow only the
    // SSO popup in-app with its opener intact; every other popup still goes
    // to the OS browser.
    if (frameName === "octop-sso" || url === "about:blank") {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          title: "Octop 登录",
          width: 520,
          height: 720,
          autoHideMenuBar: true,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
          },
        },
      };
    }
    openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAppNavigation(url, remoteUrl) && !isAppNavigation(url, appOrigin)) {
      event.preventDefault();
      openExternal(url);
    }
  });
  win.once("ready-to-show", () => {
    concealWindowsMenuBar(win);
    win.show();
    win.focus();
  });
  watchDashboardLifetime(win);
  const theme = chromeTheme.scheme ?? chromeTheme.mode;
  void win.loadURL(`${remoteUrl}/?${DASHBOARD_THEME_QUERY}=${theme}`);
  return win;
}

/** Keep the splash window and load the Dashboard into it. */
function continueInEarlyWindow(early: EarlyWindow, appOrigin: string): void {
  dashboardOrigin = appOrigin;
  const win = early.browserWindow;
  if (win.isDestroyed()) {
    openDashboardWindow(appOrigin);
    return;
  }
  installDashboardGuards(win, { appOrigin, onNavigate: openExternal });
  watchDashboardLifetime(win);
  const chromeTheme = resolveWindowChromeTheme(settingsStore.load().themeBackground);
  void win.loadURL(dashboardEntryUrl(chromeTheme.scheme ?? chromeTheme.mode, appOrigin));
}

/**
 * Windows will not raise a window that was hidden while another app was
 * active. Briefly pinning it forces the foreground, then releases it.
 */
function raiseHiddenWindows(windows: readonly BrowserWindow[]): void {
  if (process.platform !== "win32") return;
  for (const win of windows) {
    if (win.isDestroyed()) continue;
    win.setAlwaysOnTop(true);
    win.show();
    win.focus();
    win.setAlwaysOnTop(false);
  }
}

/** Dock click, tray click, and a second launch. Show what is already open, or open it. */
function revealAppWindow(): void {
  if (quitting) return;
  const windows = BrowserWindow.getAllWindows();
  if (presentWindows(windows) > 0) {
    // The click is the user asking for this app. Steal so a hidden window
    // comes forward even when another app was active.
    app.focus({ steal: true });
    raiseHiddenWindows(windows);
    const areas = screen.getAllDisplays().map((display) => display.workArea);
    if (areas.length === 0) return;
    for (const win of windows) {
      if (win.isDestroyed()) continue;
      if (!isWindowOnScreen(win.getBounds(), areas)) win.center();
    }
    return;
  }
  if (dashboardOrigin) openDashboardWindow(dashboardOrigin);
}

function showAboutDialog(version: string): void {
  const locale = app.getLocale();
  const stamp = resolveGitStamp(readGitStamp, {
    commit: process.env.OCTOP_GIT_COMMIT,
    date: process.env.OCTOP_GIT_DATE,
  });
  void dialog.showMessageBox({
    type: "info",
    title: locale.toLowerCase().startsWith("zh") ? "关于 Octop" : "About Octop",
    message: "Octop",
    detail: formatAboutDetail({
      version,
      setup: windowsInstallScope(process.execPath),
      commit: stamp.commit,
      date: stamp.date,
      electron: process.versions.electron ?? "",
      chromium: process.versions.chrome ?? "",
      node: process.versions.node ?? "",
      v8: process.versions.v8 ?? "",
      os: formatAboutOs(osType(), process.arch, osRelease()),
    }),
  });
}

/** Run one caption-menu command. Roles stay on the native menu for accelerators. */
function runWindowsMenuCommand(win: BrowserWindow, command: WindowsMenuCommandId): void {
  const contents = win.webContents;
  switch (command) {
    case "close":
      win.close();
      return;
    case "quit":
      app.quit();
      return;
    case "undo":
      contents.undo();
      return;
    case "redo":
      contents.redo();
      return;
    case "cut":
      contents.cut();
      return;
    case "copy":
      contents.copy();
      return;
    case "paste":
      contents.paste();
      return;
    case "delete":
      contents.delete();
      return;
    case "selectAll":
      contents.selectAll();
      return;
    case "reload":
      contents.reload();
      return;
    case "forceReload":
      contents.reloadIgnoringCache();
      return;
    case "toggleDevTools":
      contents.toggleDevTools();
      return;
    case "resetZoom":
      contents.setZoomLevel(0);
      return;
    case "zoomIn":
      contents.setZoomLevel(contents.getZoomLevel() + 1);
      return;
    case "zoomOut":
      contents.setZoomLevel(contents.getZoomLevel() - 1);
      return;
    case "togglefullscreen":
      win.setFullScreen(!win.isFullScreen());
      return;
    case "about":
      showAboutDialog(appVersion);
      return;
  }
}

/** Caption menu on Windows and Linux. macOS keeps the system menu bar. */
function installWindowsAppMenu(version: string): void {
  if (!usesCaptionOverlay()) return;
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(windowsApplicationMenu(app.getLocale(), () => showAboutDialog(version))),
  );
}

function readGitStamp(args: readonly string[]): string | null {
  const root = repoRootWithGit(app.getAppPath());
  if (!root) return null;
  try {
    const out = execFileSync("git", [...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 2000,
      windowsHide: true,
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function repoRootWithGit(start: string): string | null {
  let dir = start;
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/** Notification-area icon. Left click and "show" open the window; "quit" exits. */
async function installSystemTray(): Promise<void> {
  if (tray || !shouldInstallSystemTray(process.platform)) return;
  const candidates = trayIconCandidates({
    platform: process.platform,
    isPackaged: app.isPackaged,
    resourcesDir: resourcesRoot(),
    execPath: process.execPath,
  });
  const icon = await loadTrayIcon(candidates);
  if (!icon) {
    desktopLog().warn(`tray icon missing: ${candidates.join(", ")}`);
    return;
  }
  // Pass the Windows ico through unchanged. Resizing it to one 32px bitmap is
  // what Windows removes from the notification area when the window is hidden.
  // The Linux panel wants a small PNG; a full app icon is dropped or drawn huge.
  trayIcon = process.platform === "linux" ? icon.resize({ width: 24, height: 24 }) : icon;
  const created = new Tray(trayIcon);
  created.setToolTip("Octop");
  const labels = trayMenuLabels(app.getLocale());
  const menu = Menu.buildFromTemplate([
    { label: labels.show, click: () => revealAppWindow() },
    { type: "separator" },
    { label: labels.quit, click: () => app.quit() },
  ]);
  // Left click opens the window. The menu stays on right click so a left
  // click is not swallowed by the context menu on Windows. Linux panels open
  // the menu from the icon, so the same menu has to be the context menu.
  created.on("click", () => revealAppWindow());
  created.on("double-click", () => revealAppWindow());
  if (process.platform === "linux") created.setContextMenu(menu);
  else created.on("right-click", () => created.popUpContextMenu(menu));
  tray = created;
  desktopLog().info("tray icon ready");
}

/**
 * The bundled ico first. `createFromPath` cannot read an icon out of an exe,
 * so a packaged build with no loose ico uses the Shell icon instead.
 */
async function loadTrayIcon(candidates: readonly string[]): Promise<NativeImage | null> {
  const imagePath = trayIconImagePath(candidates, existsSync);
  if (imagePath) {
    const loaded = nativeImage.createFromPath(imagePath);
    if (!loaded.isEmpty()) return loaded;
    desktopLog().warn(`tray icon unreadable: ${imagePath}`);
  }
  const executable = trayExecutableFallback(candidates);
  if (!executable) return null;
  try {
    const icon = await app.getFileIcon(executable, { size: "small" });
    return icon.isEmpty() ? null : icon;
  } catch (err) {
    desktopLog().warn(
      `tray icon from executable failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

function destroySystemTray(): void {
  tray?.destroy();
  tray = null;
  trayIcon = null;
}

let devRestartWatcher: { stop: () => void } | null = null;
/** True only when the launcher asked for a restart; a user close stays exit 0. */
let devRestartRequested = false;
let devParentWatcher: { stop: () => void } | null = null;

/**
 * Dev-only: quit with {@link DEV_RELAUNCH_EXIT_CODE} once the launcher leaves
 * its marker file, so the launcher can rebuild and start a fresh process.
 *
 * `app.quit()` runs the normal close path (tray destroyed, single-instance
 * lock released) instead of `app.exit(0)`, which would tear the process down
 * with the lock still held. The exit code is pinned in `before-quit` because
 * `app.quit()` exits 0 on its own.
 */
function armDevRestartHandshake(): void {
  if (app.isPackaged) return;
  const markerPath = (process.env[DEV_RESTART_MARKER_ENV] ?? "").trim();
  if (!markerPath) return;
  devRestartWatcher = watchDevRestart({
    markerPath,
    markerExists: existsSync,
    quit: () => {
      desktopLog().info(`[dev] restart requested by ${markerPath}`);
      devRestartRequested = true;
      app.quit();
    },
  });
  if (!devRestartWatcher) return;
  desktopLog().info(`[dev] watching ${markerPath} for a rebuild restart`);
}

/**
 * Dev-only: quit when the launcher that spawned us is gone.
 *
 * Without this, killing the launcher (closed console, Ctrl+C, Task Manager)
 * leaves an orphan shell holding port 5173 and the single-instance lock with no
 * watcher behind it — the UI looks fine while main stays on an old bundle
 * forever. Polling `process.kill(pid, 0)` is enough; no job object needed.
 */
function armParentWatch(): void {
  if (app.isPackaged) return;
  const parentPid = (process.env[DEV_PARENT_PID_ENV] ?? "").trim();
  if (!parentPid) return;
  devParentWatcher = watchParentProcess({
    parentPid,
    isAlive: isProcessAlive,
    quit: () => {
      desktopLog().info(`[dev] launcher pid ${parentPid} is gone, quitting`);
      app.quit();
    },
  });
  if (!devParentWatcher) return;
  desktopLog().info(`[dev] watching launcher pid ${parentPid}`);
}

async function boot(): Promise<void> {
  if (strictGreenStartupFailure) return;
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    // Another shell owns the lock. In development that is almost always a
    // leftover process from an earlier session: it holds the lock, the disk
    // cache and port 5173, so this instance would quit immediately and the
    // launcher would read that as "the user closed the app" and end the
    // session. The dedicated exit code tells the launcher to clear the
    // stale process and start again.
    if (!app.isPackaged) {
      desktopLog().warn(
        `[dev] another instance owns the single-instance lock; exiting with ${DEV_LOCK_BUSY_EXIT_CODE}`,
      );
      // Exit code 4 is the contract with the development launcher: it tells the
      // launcher that this instance never started, so it should clear the
      // leftovers and try again instead of treating the exit as "the user
      // closed the app" and ending the session.
      app.exit(DEV_LOCK_BUSY_EXIT_CODE);
    } else {
      app.quit();
    }
    return;
  }

  // Let the development launcher wait for this process to release its
  // single-instance lock before it starts the successor.
  armDevRestartHandshake();
  // Same launcher contract, opposite direction: if it dies, we follow it down
  // rather than lingering as a watcher-less orphan.
  armParentWatch();

  if (process.platform === "win32") {
    app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
  }

  appVersion = await resolveProductVersion();
  installWindowsAppMenu(appVersion);

  // Everything the shell writes lives in the application data directory, so
  // the whole folder can be copied to another machine and keep working. The
  // per-user location is only the fallback for a read-only install.
  appDataDir = strictGreen
    ? strictGreen.data
    : resolveAppDataDir({
      override: process.env.OCTOP_DESKTOP_DATA_DIR,
      executableDir: dirname(process.execPath),
      userDataDir: legacyUserDataDir,
    });
  desktopLog().info(`desktop ${appVersion} data=${appDataDir}`);

  settingsStore = new ClientSettingsStore(
    defaultClientSettingsPath(appDataDir),
    strictWindowsGreen ? [] : [defaultClientSettingsPath(legacyUserDataDir)],
  );
  // Adopt the settings from the old location once, so an existing install
  // keeps its theme and startup behaviour.
  settingsStore.migrate();
  const settings = settingsStore.load();
  closeBehavior = settings.closeBehavior;
  // The output directory of the video tools lives next to the other shell
  // settings, so a green build keeps the choice with the application.
  outputDirectoryStore = new OutputDirectoryStore(
    defaultOutputDirectoryPath(appDataDir),
  );
  // Apply the source before resolving, so a stored "system" reads the OS
  // preference rather than whatever an earlier explicit source left behind.
  applyNativeTheme({
    mode: settings.themeBackground === "dark" ? "dark" : "light",
    scheme: settings.themeBackground,
  });
  const chromeTheme = resolveWindowChromeTheme(settings.themeBackground);

  const remoteUrl = resolveRemoteDashboardUrl(process.env, app.isPackaged);
  // Resolve OCTOP_HOME before either shell path: the video component cache and
  // log must live in the same per-user root for remote and local builds. It
  // points at the application data directory, so the runtime state travels
  // with the application.
  const loginShellEnv =
    process.platform === "win32" ? {} : await readLoginShellEnv(process.env.SHELL);
  const octopHome = strictWindowsGreen
    ? appDataDir
    : resolveOctopHome(process.env, loginShellEnv, undefined, appDataDir);
  if (!strictWindowsGreen) installDesktopLog(octopHome);
  desktopLog().info(`desktop ${appVersion} home=${octopHome}`);

  // Bind optional runtime installs to this boot's resolved home. In
  // particular, a packaged Windows build must never fall back to
  // %USERPROFILE% when the renderer requests a shard.
  runtimeInstallManager = new RuntimeManager({
    root: runtimeInstallRoot(octopHome),
    cacheDir: runtimeCacheDir(octopHome),
    manifestURL: firstNonEmpty(process.env.OCTOP_DESKTOP_RUNTIME_MANIFEST_URL, RUNTIME_MANIFEST_URL),
    // Fallback for a shell that has no server answer; the live value comes
    // from the server right before an install.
    token: firstNonEmpty(process.env.OCTOP_DESKTOP_VIDEO_COMPONENTS_TOKEN, readCnbToken()),
    logger: (line) => desktopLog().info(line),
  });
  setRuntimeManager(runtimeInstallManager);

  // S7: the shell hosts no backend. The green build talks to this external
  // service; it is read once here so every bridge below closes over the same
  // value. The remote branch returns before the bridges are wired.
  backendBase = resolveBackendUrl(process.env, app.isPackaged);
  // OCTOP-APP-1 billing lives entirely in the main process: it owns the app
  // ticket, quote bindings, pending tuples and the task-scoped loopback
  // adaptors that local tools receive instead of an upstream credential.
  const billing = new BillingService({
    baseUrl: () => backendBase,
    clientVersion: () => appVersion || "0.0.0",
    installationId: () => loadOrCreateInstallationId(join(appDataDir, "billing", "installation-id")),
    pendingFilePath: join(appDataDir, "billing", "pending-calls.json"),
    logger: {
      info: (line) => desktopLog().info(line),
      warn: (line) => desktopLog().warn(line),
    },
    resolveUserId: async (token) => {
      try {
        return await verifiedLibraryOwner(token, backendBase);
      } catch {
        return null;
      }
    },
    onSessionCleared: () => {
      void billingAdaptors?.closeAll();
    },
  });
  billingService = billing;
  billingAdaptors = new LoopbackAdaptorManager({
    service: billing,
    logger: {
      info: (line) => desktopLog().info(line),
      warn: (line) => desktopLog().warn(line),
    },
  });
  void billing.init().catch((err) => {
    desktopLog().warn(
      `[billing] pending store restore failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  });
  if (backendBase && !remoteUrl && (app.isPackaged || process.env.OCTOP_WECHAT_LOGIN_BENCHMARK !== "qr")) {
    preloadedWebView2Sso = preloadWebView2Sso(backendBase, {
      appPath: app.getAppPath(),
      isPackaged: app.isPackaged,
    });
  }

  // The API path talks to the backend through a dedicated direct session and
  // falls back to the system proxy when that path is broken. Warming it here
  // pays the TLS handshake while the user is still on the login screen, so
  // the first post-login request does not start with a cold connection.
  backendTransport = await createBackendTransport((line) => desktopLog().info(`[desktop] ${line}`)).catch(
    (err) => {
      // The transport is an optimization: without it the API path falls back
      // to the default session. A failure here must not block the boot.
      desktopLog().warn(`[desktop] backend transport unavailable: ${String(err).slice(0, 120)}`);
      return null;
    },
  );
  const warmBase = backendBase;
  if (backendTransport && warmBase) {
    void backendTransport.warm(warmBase).catch(() => {
      desktopLog().warn("[desktop] backend warm-up failed");
    });
  }

  // Configured external applications live in the application data directory,
  // next to the other client settings. The manager owns the list and is the
  // only place that starts an external process.
  const externalAppStore = new ExternalAppStore(
    defaultExternalAppsPath(appDataDir),
    strictWindowsGreen ? [] : [defaultExternalAppsPath(legacyUserDataDir)],
  );
  // Adopt the list from the old location once, so an existing install keeps
  // the applications the user configured.
  const migratedApps = externalAppStore.migrate();
  if (migratedApps.length > 0) {
    desktopLog().info(
      `desktop ${appVersion} migrated ${migratedApps.length} external app(s)`,
    );
  }
  externalApps = new ExternalAppManager({
    store: externalAppStore,
    logger: desktopLog(),
    // Presets are looked up in the application directory first: a green build
    // keeps its components inside the application folder, so it must not fall
    // back to a machine-wide path to find them.
    applicationDirectory: strictGreen?.root ?? dirname(process.execPath),
    // Manifest resolution uses the same appDataDir as the portable component
    // layout; this does not rewrite or migrate user-managed external-app entries.
    managedComponentRegistry: new ManagedComponentRegistry(appDataDir, [
      REA_VIDEO_COMPONENT_MANIFEST,
      CAPSULE_CINEMA_COMPONENT_MANIFEST,
    ], readManagedComponentDeveloperOverrides(process.env, app.isPackaged)),
    strictGreenRoot: strictGreen?.root,
    // A closed MCP session revokes the task-scoped loopback adaptor that was
    // opened for it, so the tool cannot keep calling the relay afterwards.
    onSessionClosed: (entryId) => {
      void billingAdaptors?.closeByOwner(entryId);
    },
    // The studio and rea-video read their model coordinates from a
    // task-scoped loopback adaptor. No upstream provider key ever enters the
    // child environment: the name it reads carries the adaptor's random
    // per-task ticket, and only for the lifetime of the session.
    envForEntry: async (entry, token, taskBudget) => {
      const isStudio = isCapsuleCinemaEntry(entry);
      const isReaVideo = !isStudio && isReaVideoEntry(entry);
      if (!isStudio && !isReaVideo) return undefined;
      const service = billingService;
      const adaptors = billingAdaptors;
      if (!service || !adaptors) {
        desktopLog().warn(
          `desktop ${appVersion} billing service unavailable for ${entry.id}; model calls disabled`,
        );
        return undefined;
      }
      const taskTag = taskBudget ? ` task=${safeLogId(taskBudget.taskId)}` : "";
      if (!isUsableAccessToken(token)) {
        desktopLog().warn(`desktop ${appVersion} no user session for ${entry.id}; model calls disabled`);
        return undefined;
      }
      // V-R2: without an explicit user-confirmed cumulative task budget the
      // paid tool is closed (no loopback token, no model calls).
      if (!taskBudget) {
        desktopLog().warn(
          `desktop ${appVersion} no confirmed task budget for ${entry.id}; model calls disabled`,
        );
        return undefined;
      }
      const configResult = await service.getConfig(token);
      if (!configResult.ok) {
        desktopLog().warn(
          `desktop ${appVersion} llm config unavailable for ${entry.id}${taskTag}: ${configResult.code}`,
        );
        return undefined;
      }
      // `reserveCapable` currently describes the existing per-call reserve
      // path; it is not evidence of a task-level cumulative reservation
      // contract. Until the backend exposes that contract and the dashboard
      // sends its confirmation, never activate a paid loopback adaptor in a
      // packaged shell. Direct, ordinary quote flows remain available through
      // BillingService.
      if (app.isPackaged) {
        desktopLog().warn(
          `desktop ${appVersion} ${entry.id}${taskTag} task-level billing contract unavailable; paid tool adaptor disabled in packaged shell`,
        );
        return undefined;
      }
      const purpose = isReaVideo ? ("rea-video" as const) : ("capsule" as const);
      const plan = planToolModel(purpose, configResult.config);
      if (!plan) {
        desktopLog().warn(
          `desktop ${appVersion} ${purpose} model unavailable for ${entry.id}${taskTag}; paid calls disabled config_model=${configResult.config.model || "-"}`,
        );
        return undefined;
      }
      try {
        // Media model coordinates come from the server; no upstream key is
        // ever read or stored by the shell.
        const mediaResult = isStudio ? await service.getMediaConfig(token) : null;
        const media = mediaResult?.ok ? mediaResult : null;
        if (isStudio && !media) {
          desktopLog().warn(
            `desktop ${appVersion} media config unavailable for ${entry.id}${taskTag}: ${mediaResult && !mediaResult.ok ? mediaResult.code : "-"}; image/video relay disabled`,
          );
        }
        const adaptor = await adaptors.openForEntry(entry.id, {
          token,
          model: plan.model,
          maxTokens: plan.maxTokens,
          purpose,
          taskId: taskBudget.taskId,
          budget: taskBudget,
          media,
          maxRequests: isStudio ? 256 : undefined,
        });
        desktopLog().info(
          `desktop ${appVersion} loopback adaptor ready for ${entry.id} purpose=${purpose} task=${safeLogId(taskBudget.taskId)} model=${plan.model} max_tokens=${plan.maxTokens ?? "-"} media_image=${media?.imageModel ?? "-"} media_video=${media?.videoModel ?? "-"}`,
        );
        return adaptor.env;
      } catch (err) {
        desktopLog().warn(
          `desktop ${appVersion} loopback adaptor unavailable for ${entry.id} purpose=${purpose}${taskTag}: ${err instanceof Error ? err.message : String(err)}`,
        );
        return undefined;
      }
    },
  });
  // Report the managed components at boot. Their state decides whether the
  // video tools can be started at all, and it used to be invisible: a
  // component that was never installed produced only a generic failure much
  // later, with nothing in the log to explain why.
  for (const component of externalApps.listManagedComponents()) {
    desktopLog().info(
      `[external-apps] managed ${component.id} state=${component.state} ${component.message}`,
    );
  }
  reaVideoClient = new ReaVideoClient(externalApps);

  // The video components are fetched on demand rather than shipped: the two
  // Python trees together are around 1.7GB, which would break the green
  // package budget (ADR-004 §3.3). The distribution repository holds the
  // component archives and a catalog; the installer puts each component
  // under <appData>/components/<id>/<version>, where the managed registry
  // already looks for it.
  componentInstaller = new ComponentInstaller({
    appDataDirectory: appDataDir,
    manifestURL: firstNonEmpty(
      process.env.OCTOP_DESKTOP_VIDEO_COMPONENTS_URL,
      VIDEO_COMPONENTS_URL,
    ),
    requireHttps: app.isPackaged,
    cacheDirectory: join(appDataDir, "cache", "components"),
    // A private distribution repository rejects anonymous requests before it
    // looks at the path, so the token has to travel with every request.
    token: firstNonEmpty(
      process.env.OCTOP_DESKTOP_VIDEO_COMPONENTS_TOKEN,
      readCnbToken(),
    ),
    logger: (line) => desktopLog().info(line),
  });

  // Restore the video-environment bridge. The old Go shell injected it into
  // the page; the Electron shell must expose the same contract through IPC.
  const runtimeDir = resolveVideoRuntimeDir({
    env: strictWindowsGreen ? undefined : process.env.OCTOP_DESKTOP_VIDEO_RUNTIME,
    executableDir: dirname(process.execPath),
    appDataDir,
    userDataDir: app.getPath("userData"),
    strictGreen: strictWindowsGreen,
  });
  videoRuntimeDir = runtimeDir;
  // The render jobs live next to the component cache, so both survive a
  // restart of the shell.
  const jobManager = new VideoJobManager({
    baseURL: () => backendBase,
    octopHome,
    runtimeDir,
    greenTemp: strictGreen?.temp,
    serverScope: backendBase ?? "unconfigured",
    logger: (line) => desktopLog().info(line),
    exporter: { save: saveVideoToDisk },
  });
  videoJobs = jobManager;
  await jobManager.loadRuntimeManifest();
  videoEnvironment = new VideoEnvironmentManager({
    // The Remotion renderer catalog. It is a different schema from the MCP
    // component catalog, so it gets its own baked-in value; the server's
    // remotion_manifest_url overrides it at install time.
    manifestURL: firstNonEmpty(
      process.env.OCTOP_DESKTOP_REMOTION_COMPONENTS_URL,
      REMOTION_COMPONENTS_URL,
    ),
    octopHome,
    runtimeDir,
    greenTemp: strictGreen?.temp,
    authBaseURL: () => backendBase,
    requireHttps: app.isPackaged,
    // Show the full sidebar (including Chat) by default in packaged builds.
    // Set OCTOP_DESKTOP_MINIMAL=1 to opt back into the compact video-only shell.
    minimalMode: process.env.OCTOP_DESKTOP_MINIMAL === "1",
    logger: (line) => desktopLog().info(line),
    jobs: jobManager,
  });
  registerVideoBridgeIpc(ipcMain, videoEnvironment);

  // The local-first product library. Material bytes and their classification
  // live on this machine; the server is only used for the stateless vision
  // call. The owner is resolved from the page's bearer token, so two accounts
  // on one machine never share a library directory.
  // Resolve the owner from the token, never from the page's claim.
  const libraryOwner = (token: string): Promise<string> =>
    verifiedLibraryOwner(token, backendBase);
  ipcMain.handle("octop:capsule-create:v2", async (event, token: unknown, request: unknown) => {
    const log = desktopLog();
    const startedAt = Date.now();
    const elapsed = (): number => Date.now() - startedAt;
    const input = request && typeof request === "object" && !Array.isArray(request) ? (request as Record<string, unknown>) : null;
    const op =
      input && typeof input.op === "string" && ["list", "read", "quote", "confirm", "produce", "export", "reconcile"].includes(input.op)
        ? input.op
        : "other";
    const projectRef = input && typeof input.projectId === "string" ? input.projectId.slice(0, 8) : "-";
    const base = backendBase;
    const trusted = isTrustedIpcSender(event);
    const usableToken = isUsableAccessToken(token);
    if (!base || !trusted || !usableToken) {
      log.warn(
        `[capsule-create] ipc rejected op=${op} project=${projectRef} code=AUTH_REQUIRED reason=${!base ? "base_missing" : !trusted ? "untrusted_sender" : "token_invalid"} ms=${elapsed()}`,
      );
      return { ok: false, code: "AUTH_REQUIRED" };
    }
    const owner = await libraryOwner(token).catch((error: unknown) => {
      const detail =
        error instanceof Error ? `${error.name}: ${error.message}`.replace(/\s+/g, " ").slice(0, 160) : "unknown";
      log.warn(
        `[capsule-create] ipc owner lookup failed op=${op} project=${projectRef} error=${detail} ms=${elapsed()}`,
      );
      return null;
    });
    if (!owner || base !== backendBase) {
      log.warn(
        `[capsule-create] ipc rejected op=${op} project=${projectRef} code=AUTH_REQUIRED reason=${!owner ? "owner_unresolved" : "base_changed"} ms=${elapsed()}`,
      );
      return { ok: false, code: "AUTH_REQUIRED" };
    }
    const root = join(userVideoJobsRoot(octopHome, owner, base), "capsule-create");
    const store = new LocalLibraryStore(base, owner, octopHome);
    try {
      const result = await creationRequest({
        root,
        logger: desktopLog(),
        library: async selection => {
          await store.init();
          const resolved = await resolveCreationLibrary(store, selection);
          if (!resolved.ok) {
            desktopLog().warn(
              `[capsule-create] library selection unavailable project=${projectRef} code=${resolved.code} product=${String(selection.productId ?? "-").slice(0, 8)}`,
            );
          }
          return resolved.ok ? resolved.context : null;
        },
        prepare: (messages, billing) =>
          preparePlannerBilling({
            token,
            messages,
            billing,
            maxTokens: 4096,
            scope: "capsule-create",
          }),
        videoSpec: async () => {
          const result = billingService
            ? await billingService.getMediaConfig(token).catch(() => null)
            : null;
          return videoDurationSpec(result?.ok ? result.video : null);
        },
        produce: creationProducer({
          root, token, store, studio: externalApps, packaged: app.isPackaged,
          mediaConfig: async () => {
            if (!billingService) return null;
            const result = await billingService.getMediaConfig(token);
            return result.ok ? result : null;
          },
          output: () => capsuleOutputRoot("managed-capsule-cinema"),
          imageRelay: async (path, body) => {
            const service = billingService;
            if (!service) return { ok: false, code: "BILLING_UNAVAILABLE", status: 503 };
            return service.forwardMedia(token, "POST", path, body);
          },
          logger: desktopLog(),
        }),
        reconcile: async job =>
          reconcileProduction(await capsuleOutputRoot("managed-capsule-cinema"), job),
        exposeImage: path => issueCreationImagePlayback(path),
        exportImage: async (job, index) => {
          const source = job.images?.[index];
          const jobRef = job.id.slice(0, 8);
          if (!source) return false;
          const real = await fs.realpath(source).catch(() => "");
          if (!real || !isPathInside(root, real)) {
            desktopLog().warn(`[capsule-create] export rejected job=${jobRef} revision=${job.revision} reason=image_path_invalid`);
            return false;
          }
          const ext = real.toLowerCase().endsWith(".png") ? "png" : real.toLowerCase().endsWith(".webp") ? "webp" : "jpg";
          const dest = await dialog.showSaveDialog({
            defaultPath: `creation-${job.revision}-${index + 1}.${ext}`,
            filters: [{ name: "图片", extensions: [ext] }],
          });
          if (dest.canceled || !dest.filePath) {
            desktopLog().info(`[capsule-create] export cancelled job=${jobRef} revision=${job.revision} index=${index}`);
            return false;
          }
          await fs.copyFile(real, dest.filePath);
          desktopLog().info(`[capsule-create] export saved job=${jobRef} revision=${job.revision} index=${index}`);
          return true;
        },
        exportVideo: async job => {
          const output = await capsuleOutputRoot("managed-capsule-cinema");
          const jobRef = job.id.slice(0, 8);
          if (!output || !job.workspace || !job.video) {
            desktopLog().warn(`[capsule-create] export rejected job=${jobRef} revision=${job.revision} reason=video_missing`);
            return false;
          }
          const source = await fs.realpath(job.video);
          const workspace = await fs.realpath(job.workspace);
          if (!isPathInside(output, workspace) || !isPathInside(workspace, source) ||
              !source.toLowerCase().endsWith(".mp4")) {
            desktopLog().warn(`[capsule-create] export rejected job=${jobRef} revision=${job.revision} reason=path_invalid`);
            return false;
          }
          const dest = await dialog.showSaveDialog({
            defaultPath: "creation-" + job.revision + ".mp4",
            filters: [{ name: "MP4", extensions: ["mp4"] }],
          });
          if (dest.canceled || !dest.filePath || !dest.filePath.toLowerCase().endsWith(".mp4")) {
            desktopLog().info(`[capsule-create] export cancelled job=${jobRef} revision=${job.revision}`);
            return false;
          }
          await fs.copyFile(source, dest.filePath);
          desktopLog().info(`[capsule-create] export saved job=${jobRef} revision=${job.revision}`);
          return true;
        },
      }, request);
      const response = result as unknown as Record<string, unknown> | null;
      const project =
        response && typeof response.project === "object" && response.project !== null
          ? (response.project as Record<string, unknown>)
          : null;
      const jobs = project && Array.isArray(project.jobs) ? (project.jobs as Array<Record<string, unknown>>) : [];
      const lastJob = jobs.at(-1);
      const jobExtra = lastJob
        ? ` job=${String(lastJob.id ?? "").slice(0, 8)} job_status=${String(lastJob.status ?? "-")} job_code=${String(lastJob.code ?? "-")}`
        : "";
      const summary = `[capsule-create] request op=${op} project=${projectRef} ok=${response?.ok === true} code=${String(response?.code ?? "-")}${jobExtra} ms=${elapsed()}`;
      if (response?.ok === true) log.info(summary);
      else log.warn(summary);
      return result;
    } catch (error) {
      const detail =
        error instanceof Error ? `${error.name}: ${error.message}`.replace(/\s+/g, " ").slice(0, 160) : "unknown";
      log.warn(
        `[capsule-create] request exception op=${op} project=${projectRef} error=${detail} ms=${elapsed()}`,
      );
      throw error;
    }
  });
  registerLibraryBridgeIpc(ipcMain, {
    owner: libraryOwner,
    onStore: (owner, store) => {
      localLibraryStores.set(owner, store);
    },
    apiBaseURL: () => backendBase,
    octopHome,
    runtimeDir,
    logger: (line) => desktopLog().info(line),
    pickFiles: async () => {
      const win = BrowserWindow.getAllWindows()[0] ?? null;
      const options = {
        title: "选择素材文件",
        properties: ["openFile", "multiSelections"] as ("openFile" | "multiSelections")[],
      };
      const result = win
        ? await dialog.showOpenDialog(win, { ...options })
        : await dialog.showOpenDialog({ ...options });
      return result.canceled ? null : result.filePaths;
    },
    pickDirectory: async () => {
      const win = BrowserWindow.getAllWindows()[0] ?? null;
      const options = {
        title: "选择素材目录",
        properties: ["openDirectory"] as ("openDirectory")[],
      };
      const result = win
        ? await dialog.showOpenDialog(win, { ...options })
        : await dialog.showOpenDialog({ ...options });
      const picked = result.filePaths[0];
      return result.canceled || !picked ? null : picked;
    },
    save: async (fileName, sourcePath) => {
      const win = BrowserWindow.getAllWindows()[0] ?? null;
      const options: Electron.SaveDialogOptions = {
        title: "保存视频",
        defaultPath: fileName,
        filters:
          fileName.toLowerCase().endsWith(".zip")
            ? [{ name: "ZIP 压缩包", extensions: ["zip"] }]
            : [{ name: "MP4 视频", extensions: ["mp4"] }],
      };
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return false;
      await fs.copyFile(sourcePath, result.filePath);
      return true;
    },
    render: {
      renderLocal: async (store, body) =>
        libraryRenderLocal(
          {
            store,
            jobs: jobManager,
            runtimeDir,
            greenTemp: strictGreen?.temp,
            logger: (line) => desktopLog().info(line),
            exporter: { save: saveVideoToDisk },
          },
          body,
        ),
      saveLocal: async (store, id, batch) =>
        librarySaveLocal(
          {
            store,
            jobs: jobManager,
            runtimeDir,
            logger: (line) => desktopLog().info(line),
            exporter: { save: saveVideoToDisk },
          },
          id,
          batch,
        ),
      jobStatus: async (store, id) =>
        libraryJobStatus(
          {
            store,
            jobs: jobManager,
            runtimeDir,
            logger: (line) => desktopLog().info(line),
          },
          id,
        ),
    },
  });

  // T-008 政务微短剧 dramaV1 bridge (B group / R2). Portable data lives under
  // the application data directory; each account is isolated by a hash of the
  // id resolved from the registered device session (never from the page — the
  // dramaV1 methods carry no token). No supplier credentials, endpoint or
  // authorized relay is configured in this client: mode stays `mock` so no
  // paid call can happen accidentally. Delivery writes under the configured
  // output root when set, otherwise the portable data directory.
  const dramaOutputDir = (): string => outputDirectoryStore.load().outputRoot || appDataDir;
  const dramaDeliverySpec = (): DeliverySpec => ({
    width: 1080,
    height: 1920,
    fps: 25,
    minBitrateKbps: 4000,
  });
  const dramaBridge = new DramaBridge({
    store: new DramaStore({ root: appDataDir }),
    billing: new BillingLedger(appDataDir),
    account: async () => dramaAccountId,
    accountScope: async () => dramaAccountId === "local-offline"
      ? ""
      : createHash("sha256").update(dramaAccountId, "utf8").digest("hex").slice(0, 16),
    outputDir: dramaOutputDir,
    deliverySpec: dramaDeliverySpec,
    licenseRegistry: defaultLicenseRegistry,
    runtimeVersion: () => appVersion,
    mode: () => "mock",
    onUpdated: (job) => desktopLog().info(
      `drama job ${job.job_id} -> ${job.status} ${job.progress} failed_scenes=${job.failed_scene_ids.join(",") || "none"}`,
    ),
  });
  registerDramaBridgeIpc(ipcMain, dramaBridge);
  desktopLog().info(
    `[micro-drama] dramaV1 bridge registered dataDir=${appDataDir} providers=simulated`,
  );
  void dramaBridge.recover().then(
    (count) => {
      if (count > 0) desktopLog().info(`drama recovery: ${count} job(s) reconciled from persisted state`);
    },
    (error) => desktopLog().warn(`drama recovery failed: ${String(error)}`),
  );

  // Remote thin shell: full remote Dashboard, no local backend and no
  // octop:// protocol. API/WS traffic stays same-origin on the remote service;
  // only the narrow video bridge is injected so components can still install.
  //
  // FROZEN in the MVP (PRD §4.1.1): the remote shell is no longer shipped and
  // its capability gaps (no local library bridge, no local render artifacts)
  // are accepted rather than fixed. The code stays for reference only.
  if (remoteUrl) {
    await installSystemTray();
    desktopLog().info(`desktop ${appVersion} remote shell -> ${remoteUrl}`);
    openRemoteDashboardWindow(remoteUrl);
    return;
  }

  const early = createEarlyWindow({
    splashFile: SPLASH_PATH,
    errorFile: ERROR_PATH,
    version: appVersion,
    // Same preload as the Dashboard: this window loads that page next, and a
    // BrowserWindow cannot swap its preload.
    preload: PRELOAD_PATH,
    theme: chromeTheme,
  });
  watchLinuxCaptionState(early.browserWindow);
  await installSystemTray();

  // S7: the shell hosts no backend of its own. Every API/WS call goes to the
  // external service resolved above. The green build bakes the backend URL in;
  // a developer may point the shell at another one through the environment.
  //
  // The embedded page (octop://app) still needs the octop:// protocol for
  // local artifacts (finished videos) and for the WebSocket relay, but the
  // API traffic behind it is now forwarded to the external backend.
  if (!backendBase) {
    desktopLog().error("no external backend configured — the shell does not host one (S7)");
    early.showError({
      message: "未配置后台地址，桌面客户端不会在本机启动后台服务。",
      detail: errorDetail(
        "请使用随包的绿色版（已内置后台地址），或在开发时设置 OCTOP_DESKTOP_BACKEND_URL。",
      ),
    });
    return;
  }
  desktopLog().info(`desktop ${appVersion} -> external backend ${backendBase}`);

  // The Dashboard bundle ships inside the green package. It is a static
  // frontend only; nothing here starts a Python runtime.
  // The Dashboard bundle lives inside the portable tree
  // (<resources>/portable/packages/octop/dashboard). The helper adds that
  // level from the resources root; passing resourcesRoot() to
  // bundledDashboardDir directly would look one level too high and 404.
  const bundledDashboardDir = resolveBundledDashboardDir(
    resourcesRoot(),
    strictWindowsGreen ? undefined : process.env.OCTOP_DASHBOARD_DIR,
  );
  // Hot-updated front-ends live under <OCTOP_HOME>/dashboard; the resolver
  // picks the activated one and silently falls back to the bundled copy.
  // It is deliberately synchronous and network-free: it gates the first paint.
  let activeDashboard = bundledActive(bundledDashboardDir);
  try {
    activeDashboard = resolveActiveDashboard({
      bundled: bundledDashboardDir,
      root: join(octopHome, "dashboard"),
      contractVersion: SHELL_CONTRACT_VERSION,
    });
  } catch (err) {
    desktopLog().warn(`dashboard resolver failed, using bundled copy: ${String(err)}`);
  }
  const dashboardDir = activeDashboard.dir;
  desktopLog().info(
    `dashboard: ${activeDashboard.source}${activeDashboard.version ? ` ${activeDashboard.version}` : ""} ` +
      `dir=${dashboardDir}${activeDashboard.reason ? ` (fallback: ${activeDashboard.reason})` : ""}`,
  );

  // Hot-update manager (§6.2). Constructing it does no I/O; the check is armed
  // later, after the window is up, so it can never delay the first paint.
  dashboardUpdateRoot = join(octopHome, "dashboard");
  try {
    dashboardUpdater = new DashboardUpdateManager({
      root: join(octopHome, "dashboard"),
      backendBase: backendBase ?? "",
      contractVersion: SHELL_CONTRACT_VERSION,
      fetchImpl: (url, init) =>
        net.fetch(url, {
          cache: init?.cache,
          headers: init?.headers,
          signal: init?.signal,
        }),
      log: (line) => desktopLog().info(line),
      autoUpdate: settingsStore.load().dashboardAutoUpdate !== false,
    });
  } catch (err) {
    desktopLog().warn(`dashboard update manager unavailable: ${String(err)}`);
  }

  // §7 accounts: the device credential lives in the data root, next to the
  // database it unlocks, and only the main process ever sees it.
  const cipher = safeStorageCipher();
  await warnIfKeychainUnavailable(cipher);
  const credentialStore = new DeviceCredentialStore(octopHome, cipher);
  try {
    // v1 could leave a plaintext credential behind; this is the only place that
    // adopts it — re-encrypting when a keychain exists, deleting it otherwise.
    await credentialStore.migrate();
  } catch (err) {
    desktopLog().warn(`[desktop] device credential migration failed: ${String(err)}`);
  }
  // S7: device sessions are a loopback-only contract, so against the external
  // backend `DeviceSessionClient` refuses without a request (403 otherwise).
  // A WeChat SSO user therefore never gets a cold-start auto login — an expired
  // JWT lands on /login and is renewed by signing in again. Keeping the wiring
  // in place leaves the loopback debug backend able to use the old path.
  deviceSession = new DeviceSessionClient({
    store: credentialStore,
    baseUrl: () => (apiAdmissionClosed ? null : backendBase),
    label: `${process.platform}-${process.arch}`,
  });

  registerProtocol(dashboardDir);
  registerIpcHandlers();
  registerExternalAppsIpc();

  // §5.2: the page learns only this relay's ephemeral port, never the
  // backend's address. A bind failure must not abort the launch — the
  // Dashboard then finds no endpoint and falls back to its page-origin URLs,
  // i.e. no live streams.
  const dashboardDev = app.isPackaged ? null : readDashboardDev(process.env);
  const windowOrigin = dashboardDev ? dashboardDevOrigin(dashboardDev.port) : WINDOW_ORIGIN;
  wsRelay = new WsRelay({
    upstream: () => (apiAdmissionClosed ? null : parseWsUpstream(backendBase ?? "")),
    allowedOrigin: windowOrigin,
  });
  try {
    await wsRelay.start();
  } catch (err) {
    desktopLog().warn(`[desktop] websocket relay unavailable: ${errorMessageOf(err)}`);
    wsRelay = null;
  }

  if (dashboardDev) {
    try {
      desktopLog().info(`[dev] dashboard hot reload at ${windowOrigin}`);
      await startDashboardDevServer({
        sourceDir: dashboardDev.sourceDir,
        port: dashboardDev.port,
        apiTarget: backendBase,
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      desktopLog().error(`dashboard dev server failed: ${detail}`);
      early.showError({
        message: "仪表盘开发服务器没有起来，页面无法热更新。",
        detail: errorDetail(detail),
      });
      return;
    }
  }

  // Stay in the splash window. Closing it and opening another one is the
  // flash the user sees when "正在准备本地服务" finishes.
  const appOrigin = dashboardDev ? windowOrigin : PACKAGED_APP_ORIGIN;
  continueInEarlyWindow(early, appOrigin);

  // Dashboard hot update (§10): 30 s after boot, fully async, never awaited.
  // Nothing above can abort a launch — the manager swallows its own errors and
  // the timer is unref'd so a quit is not delayed by a pending check.
  scheduleDashboardUpdate(dashboardUpdater, dashboardDev !== null);
}

/**
 * Arm the automatic Dashboard update check (§10).
 *
 * `OCTOP_DASHBOARD_UPDATE=0` turns the whole thing off, including the timer —
 * an offline or diagnostic run must not send a single request (A12). A dev
 * server already serves the front-end, so the check is pointless there.
 */
function scheduleDashboardUpdate(updater: DashboardUpdateManager | null, devServer: boolean): void {
  if (!updater) return;
  const flag = (process.env.OCTOP_DASHBOARD_UPDATE ?? "").trim();
  if (flag === "0" || flag === "false") {
    desktopLog().info("dashboard update: disabled by OCTOP_DASHBOARD_UPDATE");
    return;
  }
  if (devServer) return;
  try {
    const timer = setTimeout(() => {
      void updater.autoCheck().then((outcome) => {
        desktopLog().info(`dashboard update: ${outcome.status}`);
      });
    }, INITIAL_CHECK_DELAY_MS);
    timer.unref?.();
  } catch (err) {
    desktopLog().warn(`dashboard update: could not arm the check: ${String(err)}`);
  }
}

app.whenReady().then(boot).catch((err) => {
  desktopLog().error(`octop-desktop boot failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  app.quit();
});

app.on("second-instance", () => {
  revealAppWindow();
});

// Dev relaunch: report the restart request to the launcher through the exit
// code, which is the only channel it has. Fires after the normal quit path has
// destroyed the tray and dropped the single-instance lock, so the successor
// starts against a clean slate. A user closing the window exits 0 and is not
// restarted; only a marker-driven quit carries the relaunch code.
app.on("will-quit", () => {
  preloadedWebView2Sso?.dispose();
  devRestartWatcher?.stop();
  devParentWatcher?.stop();
  if (devRestartRequested) app.exit(DEV_RELAUNCH_EXIT_CODE);
});

// macOS emits this for a Dock click. With no listener the process stays in the
// Dock after the window is closed or hidden, and the click does nothing.
app.on("activate", () => {
  revealAppWindow();
});

app.on("before-quit", (event) => {
  if (quitting) return;
  destroySystemTray();
  const relay = wsRelay;
  videoEnvironment?.shutdown();
  // Close the MCP sessions so no server process outlives the shell.
  externalApps?.dispose();
  billingService?.dispose();
  void billingAdaptors?.closeAll();
  // Wait for the development server to release its port before quitting.
  event.preventDefault();
  quitting = true;
  void (async () => {
    await stopDashboardDevServer();
    await relay?.stop();
  })()
    .catch((err) =>
      desktopLog().error(
        `octop-desktop quit failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
      ),
    )
    .finally(() => app.quit());
});

app.on("window-all-closed", () => {
  // A crashed renderer closes its window, which lands here — and quitting now
  // would destroy the evidence of *why* it crashed before anyone can read it.
  // The shell stays up so the crash line is in the log, and the user can
  // restart the window from the tray. A deliberate exit is a different
  // matter: the user asked for it, so it is honoured.
  if (hasRendererCrashed() && !isQuitRequestedByUser()) {
    desktopLog().error("[crash] the last window closed after a renderer crash — staying alive");
    return;
  }
  // darwin + tray keeps the process so the Dock icon can open the window again.
  // Windows and Linux hide the dashboard window instead of closing it, so this
  // does not fire for that button. A real close (the splash, or closeBehavior
  // quit) still exits.
  if (process.platform !== "darwin" || closeBehavior === "quit") app.quit();
});

/**
 * Terminal Ctrl+C, `kill`, an IDE stop button and a service manager all send a
 * signal rather than a quit event, and the default action kills the shell
 * outright — `before-quit` never runs, so the loopback relay would survive as
 * an orphan holding its port open.
 */
let signalReceived = 0;

async function shutdownFromSignal(signal: NodeJS.Signals): Promise<void> {
  signalReceived += 1;
  if (signalReceived > 1) {
    // Second Ctrl+C: the user wants out now, do not wait for the grace window.
    app.exit(0);
    return;
  }
  desktopLog().warn(`[desktop] ${signal} received — shutting down…`);
  // Keep `before-quit` from preventDefault-ing into a second stop attempt; the
  // exit below is deliberate and must not be deferred again.
  quitting = true;
  destroySystemTray();
  try {
    await stopDashboardDevServer();
    videoEnvironment?.shutdown();
    billingService?.dispose();
    await billingAdaptors?.closeAll();
    await wsRelay?.stop();
  } catch (err) {
    desktopLog().error(
      `octop-desktop shutdown failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
    );
  } finally {
    // `app.exit` skips `before-quit`/`will-quit`, so nothing can keep the
    // process alive after Python is gone.
    app.exit(0);
  }
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  // Ctrl+C in a dev terminal is a normal way to stop the app, so exit 0 instead
  // of 130: pnpm prints "ELIFECYCLE Command failed" for non-zero exits.
  process.on(signal, () => void shutdownFromSignal(signal));
}
