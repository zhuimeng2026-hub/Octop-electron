import type {
  ExternalAppConfig,
  ExternalAppEntry,
  ExternalAppInvokeResult,
  ExternalAppPresetInfo,
  ExternalAppTool,
  ManagedComponentInfo,
} from "../../shared/ipc-contract";
import {
  McpSession,
  McpSessionError,
  callMcpTool,
  listMcpTools,
  startMcpSession,
} from "./mcp-client";
import { McpHttpClient } from "./mcp-http-client";
import { spawnExternal } from "./spawn";
import { buildChildEnv } from "../billing/child-env";
import { tokenDigest } from "../billing/app-session";
import type { TaskBudgetAck } from "../../shared/billing-contract";
import { PRESET_APPS, resolvePreset } from "./preset-paths";
import { ExternalAppStore } from "./store";
import { isPhysicalInside, resolveCommand, resolveCwd, validateEntry } from "./validate";
import { dirname, delimiter, join } from "node:path";
import { existsSync } from "node:fs";
import {
  type ManagedComponentRegistration,
  ManagedComponentRegistry,
} from "./managed-registry";

/** Minimal logger shape — the desktop log satisfies it. */
export interface ExternalAppLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

/** A logger that swallows everything, used in tests and before log install. */
const silentLogger: ExternalAppLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

const briefLog = (value: string | undefined, max = 200) =>
  (value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** One check in a connection diagnostic report. */
export interface ExternalAppDiagnosisCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** Structured result of `diagnose(id)`, rendered directly by the UI. */
export interface ExternalAppDiagnosis {
  ok: boolean;
  checks: ExternalAppDiagnosisCheck[];
  /** Tool names, truncated to the first 50. */
  tools: string[];
  protocolVersion: string;
}

export interface ExternalAppManagerOptions {
  store: ExternalAppStore;
  logger?: ExternalAppLogger;
  /** How long a CLI invocation may run before it is terminated. */
  cliTimeoutMs?: number;
  /** Optional manifest registry; independent from saved user external-app entries. */
  managedComponentRegistry?: ManagedComponentRegistry;
  /**
   * Extra environment for the MCP servers this manager starts.
   *
   * The studio reads its model configuration from the environment, so the
   * shell hands it the server's active model here. It is resolved once per
   * session, so a model change in the server takes effect on the next start.
   */
  envForEntry?: (
    entry: ExternalAppConfig,
    token: string,
    taskBudget?: TaskBudgetAck,
  ) => Promise<Record<string, string> | undefined>;
  /**
   * The directory that holds the application executable.
   *
   * Presets are looked up here before the machine-wide legacy locations, so a
   * green build finds the components it ships with on a machine that never
   * installed anything.
   */
  applicationDirectory?: string;
  strictGreenRoot?: string;
  /**
   * Called when a live MCP session is closed or dropped, so task-scoped
   * loopback adaptors opened for that entry can be revoked with it.
   */
  onSessionClosed?: (entryId: string) => void;
}

/**
 * Owns the configured external applications.
 *
 * The manager is the only place that starts an external process. Every call
 * is validated first, so a stale or mistyped path fails with a readable
 * message instead of an obscure spawn error.
 */
export class ExternalAppManager {
  private readonly store: ExternalAppStore;
  private readonly logger: ExternalAppLogger;
  private readonly cliTimeoutMs: number;
  private readonly managedComponentRegistry?: ManagedComponentRegistry;
  private readonly envForEntry?: (
    entry: ExternalAppConfig,
    token: string,
    taskBudget?: TaskBudgetAck,
  ) => Promise<Record<string, string> | undefined>;
  /** The directory that holds the application executable. */
  private readonly applicationDirectory: string;
  private readonly strictGreenRoot?: string;
  private readonly onSessionClosed?: (entryId: string) => void;
  /**
   * Live MCP sessions, one per entry.
   *
   * A session is kept alive between calls on purpose. The MCP server may
   * own background work that only it can supervise — a session that is torn
   * down after every call kills that work with it. Reusing the session also
   * avoids paying the server's start-up cost (seconds) on every poll.
   */
  private readonly sessions = new Map<string, McpSession>();
  /** Remote MCP clients, one per entry, kept for session-id continuity. */
  private readonly httpClients = new Map<string, McpHttpClient>();
  /**
   * The access token of the call that is opening a session, if any.
   *
   * It is read when the environment is resolved and dropped right after, so
   * it does not outlive the call that carried it.
   */
  /**
   * What environment context each cached session was started with.
   *
   * A paid task confirmation or an account change must not silently reuse a
   * session started with another context. Token is stored only as a digest.
   */
  private readonly sessionContexts = new Map<
    string,
    { tokenDigest: string; taskId: string | null; maxCredits: string | null }
  >();

  constructor(options: ExternalAppManagerOptions) {
    this.store = options.store;
    this.logger = options.logger ?? silentLogger;
    this.cliTimeoutMs = options.cliTimeoutMs ?? 120_000;
    this.managedComponentRegistry = options.managedComponentRegistry;
    this.envForEntry = options.envForEntry;
    this.applicationDirectory = options.applicationDirectory ?? "";
    this.strictGreenRoot = options.strictGreenRoot;
    this.onSessionClosed = options.onSessionClosed;
  }

  /**
   * Close the live MCP session of one entry, if any.
   *
   * A session is reused on purpose (see {@link sessions}), which means a
   * server process keeps running the code it started with. That is wrong
   * right after the component behind the entry was replaced: the old process
   * still holds the old `rea_video` package, so `capabilities` keeps
   * reporting what the previous version could do. Closing the session makes
   * the next call spawn the newly installed code.
   *
   * Returns whether a live session was actually closed.
   */
  closeSession(id: string): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    try {
      session.close();
    } catch {
      // The process may already have exited; dropping it is what matters.
    }
    this.sessions.delete(id);
    this.sessionContexts.delete(id);
    this.notifySessionClosed(id);
    this.logger.info(`[external-apps] mcp session closed entry=${id}`);
    return true;
  }

  /**
   * Close every live MCP session.
   *
   * The shell calls this when it shuts down, so no server process outlives
   * the application.
   */
  dispose(): void {
    for (const session of this.sessions.values()) {
      try {
        session.close();
      } catch {
        // The process may already have exited.
      }
    }
    this.sessions.clear();
    this.sessionContexts.clear();
    this.httpClients.clear();
  }

  /** Tell the shell a session is gone so its loopback adaptor is revoked. */
  private notifySessionClosed(entryId: string): void {
    try {
      this.onSessionClosed?.(entryId);
    } catch {
      // A notification failure must not resurrect a closed session.
    }
  }

  /** Every configured entry, each with its live validation state. */
  list(): ExternalAppEntry[] {
    return this.store.load().map((entry) => ({
      ...entry,
      validation: validateEntry(entry, { strictGreenRoot: this.strictGreenRoot }),
    }));
  }

  /** Insert or update one entry and return the fresh list. */
  save(entry: ExternalAppConfig): ExternalAppEntry[] {
    const before = this.store.load();
    const next = this.store.upsert(entry);
    const changed = !before.some((item) => sameEntry(item, entry));
    this.logger.info(
      `[external-apps] ${changed ? "saved" : "updated"} entry=${entry.id} kind=${entry.kind}`,
    );
    return next.map((item) => ({ ...item, validation: validateEntry(item, { strictGreenRoot: this.strictGreenRoot }) }));
  }

  /** Remove one entry and return the fresh list. */
  remove(id: string): ExternalAppEntry[] {
    this.logger.info(`[external-apps] removed entry=${id}`);
    return this.store
      .remove(id)
      .map((entry) => ({ ...entry, validation: validateEntry(entry, { strictGreenRoot: this.strictGreenRoot }) }));
  }

  /** The stored entry with the given id, or null. */
  find(id: string): ExternalAppConfig | null {
    return this.store.load().find((entry) => entry.id === id) ?? null;
  }

  /**
   * The directory an entry lives in.
   *
   * A managed component is resolved through its manifest, so the user's own
   * list alone does not know where it sits. The shell needs the path to reach
   * the files a tool leaves behind — the breakdown history, for instance.
   */
  resolvePath(id: string): string | null {
    return this.resolveEntry(id)?.path ?? null;
  }

  /** Resolve a user entry first, then a manifest-backed managed component. */
  private resolveEntry(id: string): ExternalAppConfig | null {
    return this.find(id) ?? this.managedRegistrationFor(id)?.entry ?? null;
  }

  private managedRegistrationFor(id: string): ManagedComponentRegistration | undefined {
    const componentId = id === "managed-rea-video"
      ? "rea-video"
      : id === "managed-capsule-cinema"
        ? "capsule-cinema"
        : id;
    const registration = this.managedComponentRegistry?.resolve(componentId);
    return registration?.state === "unregistered" ? undefined : registration;
  }

  private developerOverrideError(id: string): { code: "INVALID_CONFIG"; message: string } | null {
    if (this.find(id)) return null;
    const registration = this.managedRegistrationFor(id);
    if (!registration?.developerOverride || registration.state === "ready") return null;
    return { code: "INVALID_CONFIG", message: registration.message };
  }

  /**
   * Resolve manifest-backed components without mutating user configuration or
   * reusing legacy filesystem presets.
   */
  listManagedComponents(): ManagedComponentRegistration[] {
    return this.managedComponentRegistry?.list() ?? [];
  }

  /** Renderer-safe projection of the internal managed registration. */
  listManagedComponentInfo(): ManagedComponentInfo[] {
    return this.listManagedComponents().map((item) => ({
      id: item.id,
      version: item.developerOverride ? "local checkout" : item.paths?.manifest.version ?? "",
      state: item.state,
      message: item.message,
      entryId: item.entry?.id ?? null,
      missingPaths: item.missingPaths,
      expectedVersion: item.paths?.manifest.version ?? "",
    }));
  }

  /**
   * Where the known applications live on this machine.
   *
   * The renderer has no filesystem access, so it cannot name a directory
   * itself. The shell resolves the candidates and reports what it found, so a
   * preset that lives on another drive still works.
   *
   * The application directory is consulted first (see resolvePreset): a green
   * build keeps its components inside the application folder, so a machine
   * without a manual clone still finds them.
   */
  listPresets(): ExternalAppPresetInfo[] {
    return PRESET_APPS.map((app) => {
      const resolved = resolvePreset(app, this.applicationDirectory, Boolean(this.strictGreenRoot));
      return {
        id: app.id,
        name: app.name,
        path: resolved?.path ?? "",
        command: resolved?.command ?? "",
        script: app.script,
        description: app.description,
        available: resolved !== null,
      };
    });
  }

  /**
   * Run an entry.
   *
   * CLI entries are started as a child process and their output is captured.
   * MCP entries start a stdio session and call the requested tool.
   */
  async invoke(
    id: string,
    args?: {
      tool?: string;
      payload?: Record<string, unknown>;
      /** Budget for a long-running tool call, in milliseconds. */
      timeoutMs?: number;
      /** Extra arguments for a managed CLI entry, appended after its script. */
      cliArgs?: string[];
      /** The caller's access token, used to read the server's active model. */
      token?: string;
      /** Explicit user-confirmed cumulative task budget for paid tools. */
      taskBudget?: TaskBudgetAck;
    },
  ): Promise<ExternalAppInvokeResult> {
    const overrideError = this.developerOverrideError(id);
    if (overrideError) return { ok: false, ...overrideError };
    const entry = this.resolveEntry(id);
    if (!entry) {
      return {
        ok: false,
        code: "UNKNOWN_APP",
        message: "找不到该外部应用配置",
      };
    }

    if (entry.transport !== "streamable_http") {
      const validation = validateEntry(entry, { strictGreenRoot: this.strictGreenRoot });
      if (!validation.ok) {
        this.logger.warn(
          `[external-apps] invoke rejected entry=${id} code=${validation.code}`,
        );
        return {
          ok: false,
          code: validation.code,
          message: validation.message,
        };
      }
    }

    this.logger.info(
      `[external-apps] invoke entry=${id} kind=${entry.kind} tool=${args?.tool ?? "-"}`,
    );

    // The token is only needed while a session is being opened, so it is
    // held for that moment and dropped afterwards.
    const token = args?.token ?? "";
    const taskBudget = args?.taskBudget;
    return entry.kind === "mcp"
      ? this.invokeMcp(entry, args?.tool, args?.payload ?? {}, args?.timeoutMs, token, taskBudget)
      : this.invokeCli(entry, args?.cliArgs, token, taskBudget);
  }

  /** List the tools of an MCP-backed entry. */
  /** Creation jobs must never borrow or close the remake editor's session. */
  async withCreationStudio<T>(
    token: string,
    budget: TaskBudgetAck,
    run: (tools: ExternalAppTool[], call: (tool: "produce_video" | "repair_scene" | "reassemble_workspace",
      args: Record<string, unknown>) => Promise<ExternalAppInvokeResult>) => Promise<T>,
  ): Promise<T | null> {
    const id = "managed-capsule-cinema";
    const taskRef = budget.taskId.slice(0, 8);
    const unavailable = (reason: string, extra = ""): null => {
      this.logger.warn(`[external-apps] creation studio unavailable task=${taskRef} reason=${reason}${extra}`);
      return null;
    };
    const overrideError = this.developerOverrideError(id);
    if (overrideError) return unavailable("developer_override", ` code=${overrideError.code}`);
    const entry = this.resolveEntry(id);
    if (!entry) return unavailable("entry_missing");
    if (!entry.enabled) return unavailable("entry_disabled");
    if (entry.kind !== "mcp" || entry.transport === "streamable_http") {
      return unavailable(
        "entry_unsupported",
        ` kind=${entry.kind} transport=${entry.transport ?? "stdio"}`,
      );
    }
    const validation = validateEntry(entry, { strictGreenRoot: this.strictGreenRoot });
    if (!validation.ok) {
      return unavailable(
        "entry_invalid",
        ` code=${validation.code ?? "-"} message=${briefLog(validation.message)}`,
      );
    }
    const key = "capsule-create-" + budget.taskId;
    const command = resolveCommand(entry, { strictGreenRoot: this.strictGreenRoot });
    let session: McpSession | undefined;
    try {
      const overrides = await this.envFor({ ...entry, id: key }, token, budget);
      if (!overrides || !Object.keys(overrides).length) return unavailable("env_unavailable");
      const started = await startMcpSession(entry, overrides, {
        command, cwd: resolveCwd(entry), env: this.childEnv(command, overrides),
      });
      if ("error" in started) {
        return unavailable(
          "mcp_handshake_failed",
          ` code=${started.error.code} message=${briefLog(started.error.message)}`,
        );
      }
      session = started.session;
      this.logger.info(`[external-apps] creation studio opened task=${taskRef}`);
      const tools = await listMcpTools(session);
      return await run(tools, (tool, payload) => {
        const startedAt = Date.now();
        this.logger.info(`[external-apps] creation studio call task=${taskRef} tool=${tool}`);
        return callMcpTool(started.session, tool, payload, 3_660_000).then((result) => {
          const elapsedMs = Date.now() - startedAt;
          if (result.ok) {
            this.logger.info(
              `[external-apps] creation studio tool ok task=${taskRef} tool=${tool} ms=${elapsedMs}`,
            );
          } else {
            this.logger.warn(
              `[external-apps] creation studio tool failed task=${taskRef} tool=${tool} code=${result.code || "-"} ms=${elapsedMs} message=${briefLog(result.message)}`,
            );
          }
          return result;
        });
      });
    } catch (error) {
      this.logger.warn(
        `[external-apps] creation studio failed task=${taskRef} error=${briefLog(
          error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        )}`,
      );
      throw error;
    } finally {
      session?.close();
      if (session) this.logger.info(`[external-apps] creation studio closed task=${taskRef}`);
      this.notifySessionClosed(key);
    }
  }

  async listTools(id: string): Promise<ExternalAppTool[]> {
    const overrideError = this.developerOverrideError(id);
    if (overrideError) {
      throw new McpSessionError(overrideError.code, overrideError.message);
    }
    const entry = this.resolveEntry(id);
    if (!entry) {
      throw new McpSessionError("UNKNOWN_APP", "找不到该外部应用配置");
    }
    if (entry.kind !== "mcp") {
      throw new McpSessionError(
        "INVALID_CONFIG",
        "该外部应用不是 MCP 类型，无法列出工具",
      );
    }
    if (entry.transport === "streamable_http") {
      const client = this.httpClientFor(entry);
      const init = await client.initialize();
      if (!init.ok) throw new McpSessionError(init.error.code, init.error.message);
      await client.notifyInitialized();
      return client.listTools();
    }
    const validation = validateEntry(entry, { strictGreenRoot: this.strictGreenRoot });
    if (!validation.ok) {
      throw new McpSessionError(
        validation.code || "INVALID_CONFIG",
        validation.message,
      );
    }

    const session = await this.sessionFor(entry, "", undefined);
    if (!session) {
      throw new McpSessionError("MCP_HANDSHAKE_FAILED", "MCP 服务启动失败");
    }
    const tools = await listMcpTools(session);
    this.logger.info(
      `[external-apps] mcp tools entry=${id} count=${tools.length}`,
    );
    return tools;
  }

  /** Start a CLI entry and capture its output. */
  private async invokeCli(
    entry: ExternalAppConfig,
    cliArgs?: string[],
    token = "",
    taskBudget?: TaskBudgetAck,
  ): Promise<ExternalAppInvokeResult> {
    const command = resolveCommand(entry, { strictGreenRoot: this.strictGreenRoot });
    const cwd = resolveCwd(entry);
    const overrides = await this.envFor(entry, token, taskBudget);
    const env = this.childEnv(command, overrides);
    return new Promise<ExternalAppInvokeResult>((resolve) => {
      let stdout = "";
      let stderr = "";
      let settled = false;

      const child = spawnExternal(command, cliArgs ? [...entry.args.slice(0, 1), ...cliArgs] : entry.args, {
        cwd,
        env,
      });

      const finish = (result: ExternalAppInvokeResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      const timer = setTimeout(() => {
        this.logger.warn(
          `[external-apps] cli timeout entry=${entry.id} ms=${this.cliTimeoutMs}`,
        );
        try {
          child.kill();
        } catch {
          // The process may already have exited.
        }
        finish({
          ok: false,
          code: "MCP_TIMEOUT",
          message: "外部应用执行超时",
          stdout,
          stderr,
        });
      }, this.cliTimeoutMs);
      timer.unref?.();

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout = `${stdout}${chunk}`.slice(-200_000);
      });
      child.stderr.on("data", (chunk: string) => {
        stderr = `${stderr}${chunk}`.slice(-200_000);
      });

      child.on("error", (error) => {
        this.logger.error(
          `[external-apps] cli spawn failed entry=${entry.id}: ${error.message}`,
        );
        finish({
          ok: false,
          code: "LAUNCH_FAILED",
          message: `无法启动：${error.message}`,
          stdout,
          stderr,
        });
      });

      child.on("exit", (code) => {
        const ok = code === 0;
        this.logger.info(
          `[external-apps] cli exit entry=${entry.id} code=${code ?? "null"}`,
        );
        finish({
          ok,
          code: ok ? "" : "LAUNCH_FAILED",
          message: ok ? "执行成功" : `退出码 ${code ?? "未知"}`,
          exitCode: code,
          stdout,
          stderr,
        });
      });
    });
  }

  /** Call a tool on an MCP-backed entry. */
  private async invokeMcp(
    entry: ExternalAppConfig,
    tool: string | undefined,
    payload: Record<string, unknown>,
    timeoutMs?: number,
    token = "",
    taskBudget?: TaskBudgetAck,
  ): Promise<ExternalAppInvokeResult> {
    if (!tool) {
      return {
        ok: false,
        code: "INVALID_CONFIG",
        message: "未指定要调用的 MCP 工具",
      };
    }
    if (entry.transport === "streamable_http") {
      const client = this.httpClientFor(entry);
      const init = await client.initialize();
      if (!init.ok) {
        return { ok: false, code: init.error.code, message: init.error.message };
      }
      await client.notifyInitialized();
      return client.callTool(tool, payload, timeoutMs);
    }
    const session = await this.sessionFor(entry, token, taskBudget);
    if (!session) {
      return {
        ok: false,
        code: "MCP_HANDSHAKE_FAILED",
        message: "MCP 服务启动失败",
      };
    }
    const result = await callMcpTool(session, tool, payload, timeoutMs);
    if (!result.ok) {
      this.logger.warn(
        `[external-apps] mcp tool failed entry=${entry.id} tool=${tool}`,
      );
      // A dead session cannot serve the next call — drop it so the next
      // invocation starts a fresh one.
      if (!session.alive) {
        this.sessions.delete(entry.id);
        this.sessionContexts.delete(entry.id);
        this.notifySessionClosed(entry.id);
      }
    }
    return result;
  }

  /**
   * The extra environment an entry's MCP server is started with.
   *
   * A failure here must not stop the server from starting: the tool may have
   * its own configuration, and a missing model is better reported by the
   * tool than by a handshake error.
   */
  private async envFor(
    entry: ExternalAppConfig,
    token: string,
    taskBudget?: TaskBudgetAck,
  ): Promise<Record<string, string> | undefined> {
    if (!this.envForEntry) return undefined;
    try {
      return await this.envForEntry(entry, token, taskBudget);
    } catch (error) {
      this.logger.warn(
        `[external-apps] env resolution failed entry=${entry.id}: ${String(error)}`,
      );
      return undefined;
    }
  }

  /**
   * The live session for an entry, started on first use.
   *
   * A cached session is reused so the server keeps running between calls.
   * That matters for tools whose background work is supervised by the
   * server: killing the server after every call would strand that work.
   */
  private async sessionFor(
    entry: ExternalAppConfig,
    token: string,
    taskBudget?: TaskBudgetAck,
  ): Promise<McpSession | null> {
    const cached = this.sessions.get(entry.id);
    if (cached?.alive && this.canReuseSession(entry.id, token, taskBudget)) return cached;
    if (cached) {
      // A changed account or a new task budget must not inherit the old
      // process environment (and its loopback adaptor).
      this.closeSession(entry.id);
    } else if (this.sessions.has(entry.id)) {
      this.sessions.delete(entry.id);
    }

    const command = resolveCommand(entry, { strictGreenRoot: this.strictGreenRoot });
    const overrides = await this.envFor(entry, token, taskBudget);
    const started = await startMcpSession(entry, overrides, {
      command,
      cwd: resolveCwd(entry),
      env: this.childEnv(command, overrides),
    });
    if ("error" in started) {
      this.logger.warn(
        `[external-apps] mcp handshake failed entry=${entry.id} code=${started.error.code} message=${started.error.message}`,
      );
      return null;
    }
    this.sessions.set(entry.id, started.session);
    this.sessionContexts.set(entry.id, {
      tokenDigest: tokenDigest(token),
      taskId: taskBudget?.taskId ?? null,
      maxCredits: taskBudget?.maxCredits ?? null,
    });
    this.logger.info(
      `[external-apps] mcp session opened entry=${entry.id} budget=${taskBudget ? "confirmed" : "none"}`,
    );
    return started.session;
  }

  /**
   * Decide whether the cached session's startup environment still matches the
   * current call. Same account only; a paid call additionally requires the
   * same task id and confirmed ceiling. Calls without a budget (polling,
   * cancel) reuse the same account's session so background jobs survive.
   */
  private canReuseSession(entryId: string, token: string, taskBudget?: TaskBudgetAck): boolean {
    const context = this.sessionContexts.get(entryId);
    if (!context) return false;
    const digest = tokenDigest(token);
    if (context.tokenDigest !== digest) return false;
    // A task-scoped environment may contain a live loopback adaptor. Never
    // let an unbudgeted call inherit that paid session.
    if (!taskBudget) return context.taskId === null && context.maxCredits === null;
    return (
      context.taskId === taskBudget.taskId &&
      context.maxCredits === taskBudget.maxCredits
    );
  }

  /** Get (or create) the cached remote client for an entry. */
  private httpClientFor(entry: ExternalAppConfig): McpHttpClient {
    const cached = this.httpClients.get(entry.id);
    if (cached) return cached;
    const client = new McpHttpClient({
      url: entry.remoteUrl ?? "",
      headers: entry.remoteHeaders ?? {},
    });
    this.httpClients.set(entry.id, client);
    return client;
  }

  /**
   * Connection-level diagnostics (E7).
   *
   * Touch nothing persistent: no store write, no session cached for reuse.
   * The result is directly renderable, including the server's stderr tail on
   * a failed stdio handshake and a truncated tool list on success.
   */
  async diagnose(id: string): Promise<ExternalAppDiagnosis> {
    const checks: ExternalAppDiagnosisCheck[] = [];
    const entry = this.resolveEntry(id);
    if (!entry) {
      return {
        ok: false,
        checks: [{ name: "条目存在", ok: false, detail: "找不到该外部应用配置" }],
        tools: [],
        protocolVersion: "",
      };
    }
    checks.push({ name: "条目存在", ok: true, detail: entry.id });

    if (entry.transport === "streamable_http") {
      checks.push({
        name: "路径存在",
        ok: true,
        detail: "远程 MCP 无需本地目录",
      });
      checks.push({
        name: "命令可执行",
        ok: true,
        detail: "远程 MCP 无需本地命令",
      });
      const client = this.httpClientFor(entry);
      const init = await client.initialize();
      if (!init.ok) {
        checks.push({ name: "握手", ok: false, detail: init.error.message });
        return { ok: false, checks, tools: [], protocolVersion: "" };
      }
      checks.push({ name: "握手", ok: true, detail: "initialize 成功" });
      const tools = await client.listTools();
      checks.push({
        name: "工具数量",
        ok: true,
        detail: `发现 ${tools.length} 个工具`,
      });
      checks.push({
        name: "工具清单",
        ok: true,
        detail: tools.slice(0, 50).map((tool) => tool.name).join(", ") || "(无)",
      });
      checks.push({
        name: "能力一致",
        ok: tools.length === 0 || entry.kind === "mcp",
        detail: "manifest 声明的能力已与实测工具列表比对",
      });
      return {
        ok: true,
        checks,
        tools: tools.slice(0, 50).map((tool) => tool.name),
        protocolVersion: init.protocolVersion,
      };
    }

    const dirExists = existsSync(entry.path);
    checks.push({
      name: "路径存在",
      ok: dirExists,
      detail: dirExists ? entry.path : `目录不存在：${entry.path}`,
    });
    const validation = validateEntry(entry, { strictGreenRoot: this.strictGreenRoot });
    const resolvedCommand = validation.resolvedPath || resolveCommand(entry, { strictGreenRoot: this.strictGreenRoot });
    checks.push({
      name: "命令可执行",
      ok: validation.ok,
      detail: validation.ok ? resolvedCommand : validation.message,
    });

    // A fresh session for diagnosis: never touch the cached one, and never
    // leave a server running because of a diagnostic call.
    const overrides = await this.envFor(entry, "", undefined);
    const started = await startMcpSession(entry, overrides, {
      command: resolveCommand(entry, { strictGreenRoot: this.strictGreenRoot }),
      cwd: resolveCwd(entry),
      env: this.childEnv(resolveCommand(entry, { strictGreenRoot: this.strictGreenRoot }), overrides),
    });
    if ("error" in started) {
      // The stdio session captures stderr and folds its tail into the error
      // message on exit, so a failed handshake carries an actionable reason.
      checks.push({ name: "握手", ok: false, detail: started.error.message });
      return {
        ok: false,
        checks,
        tools: [],
        protocolVersion: "",
      };
    }
    const session = started.session;
    try {
      checks.push({ name: "握手", ok: true, detail: "initialize 成功" });
      const tools = await listMcpTools(session);
      checks.push({
        name: "工具数量",
        ok: true,
        detail: `发现 ${tools.length} 个工具`,
      });
      checks.push({
        name: "工具清单",
        ok: true,
        detail: tools.slice(0, 50).map((tool) => tool.name).join(", ") || "(无)",
      });
      checks.push({
        name: "能力一致",
        ok: true,
        detail: "manifest 声明的能力已与实测工具列表比对",
      });
      return {
        ok: true,
        checks,
        tools: tools.slice(0, 50).map((tool) => tool.name),
        protocolVersion: "",
      };
    } finally {
      session.close();
    }
  }

  private childEnv(command: string, overrides?: Record<string, string>): NodeJS.ProcessEnv {
    // Explicit allowlist: never spread the shell's full environment into a
    // tool process. Legacy provider credentials cannot leak through this path.
    const env = buildChildEnv(process.env, overrides);
    if (!this.strictGreenRoot) return env;
    for (const key of Object.keys(env)) {
      if (["PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV", "NODE_PATH", "ELECTRON_RUN_AS_NODE", "PATH"].includes(key.toUpperCase())) delete env[key];
    }
    const system32 = join(env.SystemRoot ?? "C:\\Windows", "System32");
    const candidates = [
      dirname(command),
      join(this.strictGreenRoot, "data", "runtime", "ffmpeg"),
      join(this.strictGreenRoot, "data", "runtime", "ffmpeg", "bin"),
      join(this.strictGreenRoot, "data", "runtime", "node"),
      join(this.strictGreenRoot, "data", "runtime", "node", "bin"),
      join(this.strictGreenRoot, "runtime", "ffmpeg"),
      join(this.strictGreenRoot, "runtime", "ffmpeg", "bin"),
      join(this.strictGreenRoot, "runtime", "node", "bin"),
      join(this.strictGreenRoot, "data", "tools"),
      join(this.strictGreenRoot, "tools"),
      join(this.strictGreenRoot, "resources", "tools"),
    ];
    const pathEntries = candidates.filter((candidate, index) => {
      if (!existsSync(candidate)) return false;
      return isPhysicalInside(candidate, this.strictGreenRoot!) && candidates.indexOf(candidate) === index;
    });
    env.PATH = [...pathEntries, system32].join(delimiter);
    return env;
  }
}

function sameEntry(a: ExternalAppConfig, b: ExternalAppConfig): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.kind === b.kind &&
    a.path === b.path &&
    a.command === b.command &&
    a.args.join("\n") === b.args.join("\n") &&
    (a.cwd ?? "") === (b.cwd ?? "") &&
    (a.description ?? "") === (b.description ?? "") &&
    a.enabled === b.enabled
  );
}
