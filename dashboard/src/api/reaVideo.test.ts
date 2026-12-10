import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { buildExtraArgs } from "../components/VideoBreakdownModal";
import {
  cancelReaVideoJob,
  closeReaVideoSessions,
  deriveReaVideoStage,
  findReaVideoEntry,
  findReaVideoManagedComponent,
  installReaVideoExtrasWithUpgrade,
  resolveReaVideoEntryState,
  getReaVideoBreakdown,
  getReaVideoCapabilities,
  getReaVideoJob,
  getReaVideoPackFile,
  installReaVideoExtras,
  isLowConfidenceShot,
  isStaleComponentError,
  isShellErrorCode,
  isStudioStoryboardPath,
  listReaVideoJobs,
  listReaVideoPack,
  loadReaVideoEntry,
  probeReaVideo,
  refreshReaVideoCapabilities,
  startReaVideoBreakdown,
  unwrapReaVideoResult,
} from "./reaVideo";
import type {
  ExternalAppEntry,
  ManagedComponentInfo,
} from "../utils/desktopBridge";

/** A bridge that stands in for the Electron preload surface. */
function fakeBridge(externalApps: unknown) {
  return {
    externalApps,
  } as unknown as NonNullable<Window["octopDesktop"]>;
}

function mcpEntry(overrides: Partial<ExternalAppEntry> = {}): ExternalAppEntry {
  return {
    id: "app-1",
    name: "rea-video",
    kind: "mcp",
    path: "C:\\rea-video",
    enabled: true,
    validation: { id: "app-1", ok: true, code: "", message: "" },
    ...overrides,
  } as ExternalAppEntry;
}

describe("rea-video api", () => {
  beforeEach(() => {
    delete window.octopDesktop;
  });

  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("finds the entry by its project directory", () => {
    const found = findReaVideoEntry([
      mcpEntry({ id: "a", name: "胶囊影棚", path: "C:\\capsule-cinema" }),
      mcpEntry({ id: "b", name: "studio", path: "C:\\rea-video" }),
    ]);
    expect(found?.id).toBe("b");
  });

  it("finds the entry by its display name", () => {
    const found = findReaVideoEntry([
      mcpEntry({ id: "a", name: "胶囊影棚", path: "C:\\capsule-cinema" }),
      mcpEntry({ id: "c", name: "rea-video 拆解", path: "C:\\somewhere" }),
    ]);
    expect(found?.id).toBe("c");
  });

  it("ignores disabled entries and CLI entries", () => {
    expect(
      findReaVideoEntry([mcpEntry({ id: "a", enabled: false })]),
    ).toBeNull();
    expect(
      findReaVideoEntry([
        mcpEntry({ id: "a", kind: "cli" as ExternalAppEntry["kind"] }),
      ]),
    ).toBeNull();
  });

  it("returns null when no entry is configured", async () => {
    window.octopDesktop = fakeBridge({
      list: vi.fn().mockResolvedValue([]),
      invoke: vi.fn(),
    });
    await expect(loadReaVideoEntry()).resolves.toBeNull();
  });

  it("finds the shell-managed component when the user configured none", async () => {
    // The shell registers and versions the component itself, so it is not in
    // the user's entry list. A loader that only reads that list reports
    // "not installed" for a component the shell reports as ready.
    window.octopDesktop = fakeBridge({
      list: vi.fn().mockResolvedValue([]),
      managed: vi.fn().mockResolvedValue([
        {
          id: "rea-video",
          version: "abc",
          state: "ready",
          message: "",
          entryId: "managed-rea-video",
          missingPaths: [],
        },
      ]),
      invoke: vi.fn(),
    });
    const found = await loadReaVideoEntry();
    expect(found?.id).toBe("managed-rea-video");
  });

  it("does not use a managed component that is not ready", async () => {
    window.octopDesktop = fakeBridge({
      list: vi.fn().mockResolvedValue([]),
      managed: vi.fn().mockResolvedValue([
        {
          id: "rea-video",
          version: "abc",
          state: "missing",
          message: "缺少依赖",
          entryId: null,
          missingPaths: ["x"],
        },
      ]),
      invoke: vi.fn(),
    });
    await expect(loadReaVideoEntry()).resolves.toBeNull();
  });

  it("prefers the user's own entry over the managed one", async () => {
    window.octopDesktop = fakeBridge({
      list: vi.fn().mockResolvedValue([mcpEntry({ id: "mine" })]),
      managed: vi.fn().mockResolvedValue([
        {
          id: "rea-video",
          version: "abc",
          state: "ready",
          message: "",
          entryId: "managed-rea-video",
          missingPaths: [],
        },
      ]),
      invoke: vi.fn(),
    });
    const found = await loadReaVideoEntry();
    expect(found?.id).toBe("mine");
  });

  it("skips a manual entry whose application directory is gone", () => {
    // The legacy preset still points at `D:\rea-video`, which does not exist
    // on this machine. It matched the path rules and was returned, so the
    // loader never reached the managed component the shell had ready and
    // every call failed with "目录不存在：D:\rea-video".
    const found = findReaVideoEntry([
      mcpEntry({
        id: "preset-rea-video",
        path: "D:\\rea-video",
        validation: {
          id: "preset-rea-video",
          ok: false,
          code: "NOT_FOUND",
          message: "目录不存在：D:\\rea-video",
        },
      }),
      mcpEntry({ id: "working", path: "C:\\rea-video" }),
    ]);
    expect(found?.id).toBe("working");
  });

  it("falls back to the managed component when the only manual entry is broken", async () => {
    window.octopDesktop = fakeBridge({
      list: vi.fn().mockResolvedValue([
        mcpEntry({
          id: "preset-rea-video",
          path: "D:\\rea-video",
          validation: {
            id: "preset-rea-video",
            ok: false,
            code: "NOT_FOUND",
            message: "目录不存在：D:\\rea-video",
          },
        }),
      ]),
      managed: vi.fn().mockResolvedValue([
        {
          id: "rea-video",
          version: "abc",
          state: "ready",
          message: "",
          entryId: "managed-rea-video",
          missingPaths: [],
        },
      ]),
      invoke: vi.fn(),
    });
    const found = await loadReaVideoEntry();
    expect(found?.id).toBe("managed-rea-video");
  });

  it("keeps a manual entry that still validates", () => {
    // A working manual entry must keep its precedence over the managed
    // component: the user pointed the shell at that checkout on purpose.
    const found = findReaVideoEntry([
      mcpEntry({ id: "mine", path: "C:\\rea-video" }),
    ]);
    expect(found?.id).toBe("mine");
  });

  it("unwraps a successful envelope", () => {
    const result = unwrapReaVideoResult({
      ok: true,
      code: "",
      message: "ok",
      stdout: "",
      data: { ok: true, op: "get_job", data: { status: "running" } },
    });
    expect(result?.ok).toBe(true);
    expect(result?.op).toBe("get_job");
    expect(result?.data).toEqual({ status: "running" });
  });

  it("unwraps a failed envelope", () => {
    const result = unwrapReaVideoResult({
      ok: true,
      code: "",
      message: "ok",
      stdout: "",
      data: {
        ok: false,
        op: "start_breakdown",
        error: { code: "not_found", message: "文件不存在" },
      },
    });
    expect(result?.ok).toBe(false);
    expect(result?.code).toBe("not_found");
    expect(result?.error).toBe("文件不存在");
  });

  it("reports a transport failure", () => {
    const result = unwrapReaVideoResult({
      ok: false,
      code: "MCP_TOOL_FAILED",
      message: "调用失败：boom",
      stdout: "",
      data: undefined,
    });
    expect(result?.ok).toBe(false);
    expect(result?.error).toContain("boom");
  });

  it("keeps the shell's error code so the caller can tell the two apart", () => {
    // The shell reports a missing *application directory* before the call
    // ever reaches the tool. Without the code the caller cannot tell that
    // from the tool's own `not_found` (a missing *video file*), and reports
    // a broken application as a broken video.
    const result = unwrapReaVideoResult({
      ok: false,
      code: "NOT_FOUND",
      message: "目录不存在：D:\\rea-video",
      stdout: "",
      data: undefined,
    });
    expect(result?.ok).toBe(false);
    expect(result?.code).toBe("NOT_FOUND");
    expect(isShellErrorCode(result?.code ?? "")).toBe(true);
  });

  it("tells the shell's codes apart from the tool's own", () => {
    expect(isShellErrorCode("NOT_FOUND")).toBe(true);
    expect(isShellErrorCode("MCP_HANDSHAKE_FAILED")).toBe(true);
    expect(isShellErrorCode("not_found")).toBe(false);
    expect(isShellErrorCode("unsupported")).toBe(false);
  });

  it("starts a breakdown and returns the job id", async () => {
    const invoke = vi.fn().mockResolvedValue({
      ok: true,
      code: "",
      message: "ok",
      stdout: "",
      data: {
        ok: true,
        op: "start_breakdown",
        data: { job_id: "abc123", out_dir: "C:\\rea-video\\out\\clip" },
      },
    });
    window.octopDesktop = fakeBridge({ invoke });

    const job = await startReaVideoBreakdown(
      { id: "app-1", name: "rea-video", path: "C:\\rea-video" },
      "C:\\clips\\a.mp4",
    );
    expect(job?.id).toBe("abc123");
    expect(job?.outDir).toBe("C:\\rea-video\\out\\clip");

    const [, options] = invoke.mock.calls[0] as [string, unknown];
    expect(options).toMatchObject({
      tool: "start_breakdown",
      payload: { video_path: "C:\\clips\\a.mp4", lang: "zh", vlm: false },
    });
  });

  it("reads the job status", async () => {
    const invoke = vi.fn().mockResolvedValue({
      ok: true,
      code: "",
      message: "ok",
      stdout: "",
      data: {
        ok: true,
        op: "get_job",
        data: { status: "completed", out_dir: "C:\\rea-video\\out\\clip" },
      },
    });
    window.octopDesktop = fakeBridge({ invoke });

    const job = await getReaVideoJob(
      { id: "app-1", name: "rea-video", path: "C:\\rea-video" },
      "abc123",
    );
    expect(job?.status).toBe("completed");
  });

  it("returns null when the shell cannot reach the tool", async () => {
    window.octopDesktop = fakeBridge({
      invoke: vi.fn().mockResolvedValue(null),
    });
    const job = await getReaVideoJob(
      { id: "app-1", name: "rea-video", path: "C:\\rea-video" },
      "abc123",
    );
    expect(job).toBeNull();
  });

  it("derives a stage from artifacts without presenting a guessed percentage", () => {
    const stage = (artifacts: Record<string, unknown>, logTail = "") =>
      deriveReaVideoStage({ status: "running", artifacts, logTail });

    const steps = [
      stage({}),
      stage({}, "INFO detected 6 shots"),
      stage({ shots: "…" }),
      stage({ shots: "…", stems: "…" }),
      stage({ shots: "…", stems: "…", packaging: "…" }),
      stage({ shots: "…", stems: "…", packaging: "…", "report.html": "…" }),
    ];

    expect(steps[0].stage).toBe("probing");
    expect(steps[1].stage).toBe("scanning");
    expect(steps[2].stage).toBe("shots");
    expect(steps.at(-1)?.stage).toBe("report");
    // Full only when the job says so, not when the report merely exists.
    expect(steps.at(-1)?.progress).toBeLessThan(100);
    expect(
      deriveReaVideoStage({ status: "completed", artifacts: {}, logTail: "" }),
    ).toEqual({ stage: "done", progress: 100 });
  });

  it("prefers the progress the tool reports over the artifact listing", async () => {
    // The output directory is shared per video: when a video is broken down
    // again it still holds the previous run's report, so counting artifacts
    // would claim the new job is nearly done. The tool filters them by mtime
    // and its number is the one to trust.
    window.octopDesktop = fakeBridge({
      invoke: vi.fn().mockResolvedValue({
        ok: true,
        code: "",
        message: "ok",
        data: {
          ok: true,
          op: "get_job",
          data: {
            status: "running",
            out: "D:\\rea-video\\out\\clip",
            started: 1_796_135_096.1,
            progress: 68,
            artifacts: { "report.html": "…", stems: "…" },
          },
        },
      }),
    });

    const job = await getReaVideoJob(
      { id: "app-1", name: "rea-video", path: "D:\\rea-video" },
      "abc123",
    );
    expect(job?.progress).toBe(68);
    expect(job?.stage).toBe("stems");
    expect(job?.startedAt).toBe(1_796_135_096_100);
  });

  it("keeps the stage for older jobs without inventing a percentage", async () => {
    window.octopDesktop = fakeBridge({
      invoke: vi.fn().mockResolvedValue({
        ok: true,
        code: "",
        message: "ok",
        data: {
          ok: true,
          op: "get_job",
          data: {
            status: "running",
            out: "C:\\videos\\out\\clip",
            started: 1_796_135_096.1,
            artifacts: { shots: "…" },
          },
        },
      }),
    });
    const job = await getReaVideoJob(
      { id: "app-1", name: "rea-video", path: "C:\\rea-video" },
      "abc123",
    );
    expect(job?.stage).toBe("shots");
    expect(job?.progress).toBeUndefined();
  });

  it("reports the stage of a job started from start_breakdown", async () => {
    window.octopDesktop = fakeBridge({
      invoke: vi.fn().mockResolvedValue({
        ok: true,
        code: "",
        message: "ok",
        data: {
          ok: true,
          op: "start_breakdown",
          data: {
            job_id: "abc123",
            out_dir: "C:\\out",
            started: 1_796_135_096.1,
          },
        },
      }),
    });

    const job = await startReaVideoBreakdown(
      { id: "app-1", name: "rea-video", path: "C:\\rea-video" },
      "C:\\clips\\a.mp4",
    );
    expect(job?.stage).toBe("probing");
    expect(job?.progress).toBeUndefined();
    expect(job?.startedAt).toBe(1_796_135_096_100);
  });
});

/** A shell whose `invoke` always answers with one fixed envelope. */
function stubInvoke(envelope: unknown) {
  const invoke = vi.fn().mockResolvedValue({
    ok: true,
    code: "",
    message: "ok",
    stdout: "",
    data: envelope,
  });
  window.octopDesktop = fakeBridge({ invoke });
  return invoke;
}

const ENTRY = { id: "app-1", name: "rea-video", path: "D:\\rea-video" };

describe("rea-video breakdown verdict", () => {
  beforeEach(() => {
    delete window.octopDesktop;
  });

  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("parses the verdict and the per-shot table", async () => {
    const invoke = stubInvoke({
      ok: true,
      op: "get_breakdown",
      data: {
        out_dir: "D:\\rea-video\\out\\clip",
        summary: {
          verdict: "混合制作：实拍还是 AI 待确认 81% + 3D 渲染 19%",
          confidence: 0.371,
          shots: 2,
          duration: 15.067,
          vlm: "未开 VLM；区分只靠像素统计",
        },
        shots: [
          {
            id: "shot_001",
            index: 1,
            start: 0,
            end: 2.4,
            duration: 2.4,
            label: "ai_video",
            label_zh: "AI 生成",
            confidence: 0.69,
            overlays: ["subtitle", "huazi"],
          },
          {
            id: "shot_004",
            index: 4,
            start: 6.2,
            end: 8.1,
            label: "cg_3d",
            label_zh: "",
            confidence: 0.42,
            uncertain: true,
          },
        ],
        low_confidence_shots: ["shot_004"],
        artifacts: { "report.html": "D:\\out\\report.html" },
      },
    });

    const result = await getReaVideoBreakdown(
      ENTRY,
      "D:\\rea-video\\out\\clip",
    );
    expect(result?.ok).toBe(true);
    expect(result?.data?.verdict).toContain("混合制作");
    expect(result?.data?.shots).toHaveLength(2);
    expect(result?.data?.shots[0].labelZh).toBe("AI 生成");
    expect(result?.data?.shots[0].overlays).toEqual(["subtitle", "huazi"]);
    // label_zh may be empty — the caller falls back to the enum.
    expect(result?.data?.shots[1].labelZh).toBeUndefined();
    expect(result?.data?.shots[1].label).toBe("cg_3d");
    expect(result?.data?.lowConfidence).toEqual(["shot_004"]);
    expect(result?.data?.artifacts["report.html"]).toBe("D:\\out\\report.html");
    // A low-confidence shot is highlighted from either signal.
    expect(isLowConfidenceShot(result!.data!.shots[1], ["shot_004"])).toBe(
      true,
    );
    expect(isLowConfidenceShot(result!.data!.shots[0], ["shot_004"])).toBe(
      false,
    );

    const [, options] = invoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(options).toMatchObject({
      tool: "get_breakdown",
      payload: { out_dir: "D:\\rea-video\\out\\clip" },
    });
  });

  it("returns a coded failure instead of throwing when there is no breakdown.json", async () => {
    stubInvoke({
      ok: false,
      op: "get_breakdown",
      error: { code: "not_found", message: "breakdown.json not found" },
    });
    const result = await getReaVideoBreakdown(ENTRY, "D:\\out\\empty");
    expect(result?.ok).toBe(false);
    expect(result?.code).toBe("not_found");
    expect(result?.data).toBeUndefined();
  });

  it("treats an unreachable shell as an empty result", async () => {
    window.octopDesktop = fakeBridge({
      invoke: vi.fn().mockResolvedValue(null),
    });
    await expect(getReaVideoBreakdown(ENTRY, "D:\\out")).resolves.toBeNull();
  });
});

describe("rea-video probe", () => {
  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("maps the probe payload", async () => {
    const invoke = stubInvoke({
      ok: true,
      op: "probe_video",
      data: {
        width: 1080,
        height: 1920,
        fps: 30,
        duration: 15.067,
        vcodec: "h264",
        aspect_ratio: "9:16",
      },
    });
    const result = await probeReaVideo(ENTRY, "D:\\clips\\a.mp4");
    expect(result?.ok).toBe(true);
    expect(result?.data).toMatchObject({ width: 1080, height: 1920, fps: 30 });
    const [, options] = invoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(options).toMatchObject({
      tool: "probe_video",
      payload: { video_path: "D:\\clips\\a.mp4" },
    });
  });

  it("recognises a missing file by its code, not its message", async () => {
    // The message is localized by the tool (English under --lang en), so only
    // the code may drive the branch.
    stubInvoke({
      ok: false,
      op: "probe_video",
      error: { code: "not_found", message: "no such file" },
    });
    const result = await probeReaVideo(ENTRY, "D:\\clips\\missing.mp4");
    expect(result?.ok).toBe(false);
    expect(result?.code).toBe("not_found");
  });
});

describe("rea-video job management", () => {
  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("maps a cancelled job to its own status", async () => {
    stubInvoke({
      ok: true,
      op: "get_job",
      data: { status: "cancelled", out: "D:\\out\\clip" },
    });
    const job = await getReaVideoJob(ENTRY, "abc123");
    expect(job?.status).toBe("cancelled");
    // A stopped job never claims progress or a completion stage.
    expect(job?.stage).toBe("failed");
  });

  it("cancels a job", async () => {
    const invoke = stubInvoke({
      ok: true,
      op: "cancel_job",
      data: { job_id: "abc123", status: "cancelled" },
    });
    const result = await cancelReaVideoJob(ENTRY, "abc123");
    expect(result?.ok).toBe(true);
    expect(result?.data).toEqual({ jobId: "abc123", status: "cancelled" });
    const [, options] = invoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(options).toMatchObject({
      tool: "cancel_job",
      payload: { job_id: "abc123" },
    });
  });

  it("lists jobs and skips rows without an id", async () => {
    stubInvoke({
      ok: true,
      op: "list_jobs",
      data: {
        jobs: [
          { job_id: "a", status: "running", out_dir: "D:\\out\\a" },
          { job_id: "b", status: "cancelled", out: "D:\\out\\b" },
          { status: "completed" },
        ],
      },
    });
    const jobs = await listReaVideoJobs(ENTRY);
    expect(jobs).toHaveLength(2);
    expect(jobs[1]).toMatchObject({
      id: "b",
      status: "cancelled",
      outDir: "D:\\out\\b",
    });
  });

  it("returns no jobs when the call fails", async () => {
    stubInvoke({
      ok: false,
      op: "list_jobs",
      error: { code: "failed", message: "boom" },
    });
    await expect(listReaVideoJobs(ENTRY)).resolves.toEqual([]);
  });
});

describe("rea-video pack", () => {
  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("lists the pack files with their token counts", async () => {
    stubInvoke({
      ok: true,
      op: "list_pack",
      data: {
        entry: "D:\\out\\clip",
        files: [
          "VIDEO.md",
          { topic: "video/timeline.md", tokens: 1200 },
          { path: "video/sound.md", approx_tokens: 640 },
        ],
      },
    });
    const result = await listReaVideoPack(ENTRY, "D:\\out\\clip");
    expect(result?.ok).toBe(true);
    expect(result?.data).toEqual([
      { topic: "VIDEO.md", tokens: undefined },
      { topic: "video/timeline.md", tokens: 1200 },
      { topic: "video/sound.md", tokens: 640 },
    ]);
  });

  it("reads one topic and defaults to VIDEO.md", async () => {
    const invoke = stubInvoke({
      ok: true,
      op: "get_pack",
      data: {
        path: "D:\\out\\clip\\VIDEO.md",
        content: "# 视频拆片包",
        chars: 7,
      },
    });
    const result = await getReaVideoPackFile(ENTRY, "D:\\out\\clip");
    expect(result?.data?.content).toBe("# 视频拆片包");
    expect(result?.data?.chars).toBe(7);
    const [, options] = invoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(options).toMatchObject({
      tool: "get_pack",
      payload: { out_dir: "D:\\out\\clip", topic: "VIDEO.md" },
    });
  });
});

describe("rea-video capabilities", () => {
  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("reports a machine without the asr extra", async () => {
    stubInvoke({
      ok: true,
      op: "capabilities",
      data: {
        ffmpeg: true,
        ffprobe: true,
        media_tools: true,
        ocr: true,
        asr: false,
        vlm: false,
        vlm_model: null,
        vlm_error: "GEMINI_API_KEY not set",
        python: "3.13.1",
      },
    });
    const caps = await getReaVideoCapabilities(ENTRY);
    expect(caps).toMatchObject({ ocr: true, asr: false, vlm: false });
    expect(caps?.vlmError).toBe("GEMINI_API_KEY not set");
  });

  it("restarts the session before a recheck so a newly configured VLM is seen", async () => {
    const closeSession = vi.fn().mockResolvedValue(true);
    const invoke = vi.fn().mockResolvedValue({
      ok: true,
      code: "",
      message: "ok",
      stdout: "",
      data: {
        ok: true,
        op: "capabilities",
        data: {
          ffmpeg: true,
          ffprobe: true,
          media_tools: true,
          ocr: true,
          asr: true,
          vlm: true,
          vlm_model: "MiniMax-M3.1-Flash-Preview",
          python: "3.12.14",
        },
      },
    });
    window.octopDesktop = fakeBridge({ closeSession, invoke });

    const caps = await refreshReaVideoCapabilities({
      id: "manual-rea-video",
      name: "rea-video",
      path: "D:\\rea-video",
    });

    // The shell resolves REA_VLM_* only when it starts a session. A cached
    // session from before new-api was configured would otherwise keep
    // answering "no VLM" no matter how often the button is pressed.
    expect(closeSession).toHaveBeenCalledWith("managed-rea-video");
    expect(closeSession).toHaveBeenCalledWith("rea-video");
    expect(closeSession).toHaveBeenCalledWith("manual-rea-video");
    expect(invoke).toHaveBeenCalledWith(
      "manual-rea-video",
      expect.objectContaining({ tool: "capabilities", payload: {} }),
    );
    expect(caps).toMatchObject({
      vlm: true,
      vlmModel: "MiniMax-M3.1-Flash-Preview",
    });
  });

  it("keeps the manual entry's session in the close set", async () => {
    const closeSession = vi.fn().mockResolvedValue(false);
    window.octopDesktop = fakeBridge({ closeSession });

    await closeReaVideoSessions({
      id: "my-video-check",
      name: "视频拆解",
      path: "D:\\tools\\checkout",
    });

    expect(closeSession).toHaveBeenCalledWith("my-video-check");
  });

  it("returns null when the tool cannot be reached", async () => {
    window.octopDesktop = fakeBridge({
      invoke: vi.fn().mockResolvedValue(null),
    });
    await expect(getReaVideoCapabilities(ENTRY)).resolves.toBeNull();
  });
});

describe("rea-video install_extras", () => {
  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("passes the missing extras with a long timeout", async () => {
    const invoke = stubInvoke({
      ok: true,
      op: "install_extras",
      data: { extras: "asr", installed: { asr: true }, steps: ["pip_install"] },
    });
    await expect(installReaVideoExtras(ENTRY, "asr")).resolves.toEqual({
      ok: true,
    });
    expect(invoke).toHaveBeenCalledWith("app-1", {
      tool: "install_extras",
      payload: { extras: "asr" },
      timeoutMs: expect.any(Number),
    });
    expect(invoke.mock.calls[0][1].timeoutMs).toBeGreaterThan(120_000);
  });

  it("surfaces a tool error instead of claiming success", async () => {
    stubInvoke({
      ok: false,
      op: "install_extras",
      error: { code: "failed", message: "install failed (asr)" },
    });
    await expect(installReaVideoExtras(ENTRY, "asr")).resolves.toEqual({
      ok: false,
      kind: "failed",
      error: "install failed (asr)",
    });
  });

  it("classifies the MCP SDK 'Unknown tool' text as a stale component", async () => {
    // The MCP SDK raises ToolError before the tool runs, so there is no
    // structured envelope — the shell reports it as a top-level failure
    // message, which unwrapReaVideoResult copies into `error`. Classifying it
    // is all this function does; the upgrade lives in the *WithUpgrade*
    // wrapper, so there is exactly one recovery path.
    window.octopDesktop = fakeBridge({
      invoke: vi.fn().mockResolvedValue({
        ok: false,
        code: "MCP_ERROR",
        message: "Unknown tool: install_extras",
      }),
    });
    await expect(installReaVideoExtras(ENTRY, "asr")).resolves.toEqual({
      ok: false,
      kind: "stale-component",
      error: "Unknown tool: install_extras",
    });
  });

  it("keeps a genuine pip failure as an ordinary failure", async () => {
    stubInvoke({
      ok: false,
      op: "install_extras",
      error: {
        code: "failed",
        message: "pip install failed: unknown tool named extras",
      },
    });
    const result = await installReaVideoExtras(ENTRY, "asr");
    expect(result.kind).toBe("failed");
    expect(result.error).toContain("pip install failed");
  });
});

describe("isStaleComponentError", () => {
  it("matches case-insensitively when both markers are present", () => {
    expect(isStaleComponentError("UNKNOWN TOOL: install_extras")).toBe(true);
    expect(isStaleComponentError("unknown tool 'install_extras'")).toBe(true);
  });

  it("does not match an unrelated pip error", () => {
    expect(isStaleComponentError("Unknown tool: probe_video")).toBe(false);
    expect(isStaleComponentError("install_extras not found")).toBe(false);
    expect(isStaleComponentError("")).toBe(false);
  });
});

describe("rea-video extra args", () => {
  it("forwards the enabled flags as decompose flags", () => {
    expect(
      buildExtraArgs({
        flags: { noOcr: true, noPackaging: false, noStems: true, noAsr: false },
        ocrLang: "en",
        vlm: false,
      }),
    ).toEqual(["--no-ocr", "--no-stems", "--ocr-lang", "en"]);
  });

  it("sends nothing when no option is touched", () => {
    expect(
      buildExtraArgs({
        flags: {
          noOcr: false,
          noPackaging: false,
          noStems: false,
          noAsr: false,
        },
        ocrLang: "",
        vlm: false,
      }),
    ).toEqual([]);
  });

  it("passes extra_args through start_breakdown and omits empty slots", async () => {
    const invoke = stubInvoke({
      ok: true,
      op: "start_breakdown",
      data: { job_id: "abc123", out_dir: "D:\\out" },
    });
    await startReaVideoBreakdown(ENTRY, "D:\\clips\\a.mp4", {
      extraArgs: ["--no-ocr", "  ", "--ocr-lang", "en"],
    });
    const [, options] = invoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect((options.payload as Record<string, unknown>).extra_args).toEqual([
      "--no-ocr",
      "--ocr-lang",
      "en",
    ]);
  });

  it("leaves extra_args out entirely when none is given", async () => {
    const invoke = stubInvoke({
      ok: true,
      op: "start_breakdown",
      data: { job_id: "abc123", out_dir: "D:\\out" },
    });
    await startReaVideoBreakdown(ENTRY, "D:\\clips\\a.mp4", { extraArgs: [] });
    const [, options] = invoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(options.payload).not.toHaveProperty("extra_args");
  });

  it("sends the output directory the user configured", async () => {
    const invoke = stubInvoke({
      ok: true,
      op: "start_breakdown",
      data: { job_id: "abc123", out_dir: "D:\\OctopOutput\\a" },
    });
    await startReaVideoBreakdown(ENTRY, "D:\\clips\\a.mp4", {
      outDir: "D:\\OctopOutput\\a",
    });
    const [, options] = invoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect((options.payload as Record<string, unknown>).out_dir).toBe(
      "D:\\OctopOutput\\a",
    );
  });

  it("leaves the output directory out when none is configured", async () => {
    const invoke = stubInvoke({
      ok: true,
      op: "start_breakdown",
      data: { job_id: "abc123", out_dir: "D:\\out" },
    });
    await startReaVideoBreakdown(ENTRY, "D:\\clips\\a.mp4");
    const [, options] = invoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    // The tool then picks its own default instead of an empty directory.
    expect(options.payload).not.toHaveProperty("out_dir");
  });
});

describe("isStudioStoryboardPath", () => {
  it("accepts absolute storyboards under a studio output run directory", () => {
    expect(
      isStudioStoryboardPath("D:/capsule-cinema/output/run_01/storyboard.json"),
    ).toBe(true);
    expect(
      isStudioStoryboardPath(
        "/home/me/capsule-cinema/output/run_01/storyboard.json",
      ),
    ).toBe(true);
  });

  it("rejects relative paths, wrong file names, and paths outside output", () => {
    expect(isStudioStoryboardPath("output/run_01/storyboard.json")).toBe(false);
    expect(isStudioStoryboardPath("D:/out/ref/storyboard.json")).toBe(false);
    expect(isStudioStoryboardPath("/studio/output/storyboard.json")).toBe(
      false,
    );
    expect(isStudioStoryboardPath("/studio/output/run_01/other.json")).toBe(
      false,
    );
    expect(isStudioStoryboardPath("")).toBe(false);
  });
});

/**
 * Which copy of rea-video serves the calls.
 *
 * The dispatch behind this code was a real dead end: a hand-installed entry
 * won over the shell-managed component, no install was ever attempted, and
 * the upgrade button was conditioned on an install having *failed* — so it
 * never rendered. These cases pin every branch of that resolution.
 */
describe("resolveReaVideoEntryState", () => {
  const LOCK = "f3665d0bbcc401adfed9c1f4e5b24cc3923a416e";

  function component(overrides: Partial<ManagedComponentInfo> = {}) {
    return {
      id: "managed-rea-video",
      state: "ready",
      version: LOCK,
      message: "",
      entryId: "managed-rea-video",
      missingPaths: [],
      expectedVersion: LOCK,
      ...overrides,
    } as ManagedComponentInfo;
  }

  it("uses the managed component when no manual entry exists", () => {
    const state = resolveReaVideoEntryState({
      configured: [],
      components: [component()],
    });
    expect(state.kind).toBe("managed");
    expect(state.entry?.id).toBe("managed-rea-video");
    expect(state.entry?.source).toBe("managed");
    expect(state.entry?.version).toBe(LOCK);
    expect(state.shadowed).toBe(false);
    expect(state.upgradeAvailable).toBe(false);
    expect(state.removable).toBe(false);
  });

  it("reports a shadowing manual entry and offers it for removal", () => {
    // The dead end: the manual copy wins, so no install ever runs and the
    // upgrade button — keyed on a failed install — never appeared.
    const state = resolveReaVideoEntryState({
      configured: [mcpEntry({ id: "mine" })],
      components: [component()],
    });
    expect(state.kind).toBe("manual");
    expect(state.shadowed).toBe(true);
    expect(state.removable).toBe(true);
    expect(state.manualEntries.map((entry) => entry.id)).toEqual(["mine"]);
    expect(state.entry?.id).toBe("mine");
    expect(state.entry?.source).toBe("manual");
    // The component itself is fine, so there is nothing to upgrade.
    expect(state.upgradeAvailable).toBe(false);
  });

  it("flags an upgrade when the installed revision lags the lock", () => {
    const state = resolveReaVideoEntryState({
      configured: [],
      components: [
        component({ version: "7a623e92cae35b21879423d14092c95eba006317" }),
      ],
    });
    expect(state.kind).toBe("managed");
    expect(state.upgradeAvailable).toBe(true);
    expect(state.managed?.versionMatchesLock).toBe(false);
    expect(state.managedVersion).toBe(
      "7a623e92cae35b21879423d14092c95eba006317",
    );
    expect(state.expectedVersion).toBe(LOCK);
  });

  it("keeps a manual entry removable while the component is missing", () => {
    // `found.id === manual.id` made this false whenever the component was not
    // ready, so the remove button never rendered and the user could not get
    // rid of the manual copy that was breaking the feature.
    const state = resolveReaVideoEntryState({
      configured: [mcpEntry({ id: "mine" })],
      components: [component({ state: "missing", version: "" })],
    });
    expect(state.kind).toBe("manual");
    expect(state.shadowed).toBe(false);
    expect(state.removable).toBe(true);
    expect(state.upgradeAvailable).toBe(true);
  });

  it("skips a manual entry whose directory is gone", () => {
    // Same semantics as the shell's isUsableEntry: a broken entry cannot hide
    // a working component.
    const state = resolveReaVideoEntryState({
      configured: [
        mcpEntry({
          id: "preset-rea-video",
          validation: {
            id: "preset-rea-video",
            ok: false,
            code: "NOT_FOUND",
            message: "",
          },
        }),
      ],
      components: [component()],
    });
    expect(state.kind).toBe("managed");
    expect(state.manual).toBeNull();
    expect(state.removable).toBe(false);
    expect(state.entry?.id).toBe("managed-rea-video");
  });

  it("reports not-installed when neither source can serve", () => {
    const state = resolveReaVideoEntryState({
      configured: [],
      components: [component({ state: "missing" })],
    });
    expect(state.kind).toBe("not-installed");
    expect(state.entry).toBeNull();
    expect(state.upgradeAvailable).toBe(true);
  });

  it("does not call an unnameable version stale", () => {
    // A developer checkout reports no revision; that proves nothing either
    // way, and inventing a mismatch sends the user to re-download for nothing.
    const state = resolveReaVideoEntryState({
      configured: [],
      components: [component({ version: "", expectedVersion: "" })],
    });
    expect(state.kind).toBe("managed");
    expect(state.upgradeAvailable).toBe(false);
  });

  it("does not offer a re-download for a local source checkout", () => {
    // "local checkout" is a label, not a stale revision. Re-downloading the
    // managed copy cannot replace a checkout the shell keeps resolving.
    const state = resolveReaVideoEntryState({
      configured: [],
      components: [
        component({
          version: "local checkout",
          expectedVersion: LOCK,
          developerOverride: true,
        }),
      ],
    });
    expect(state.entry?.source).toBe("managed");
    expect(state.entry?.developerOverride).toBe(true);
    expect(state.managed?.developerOverride).toBe(true);
    expect(state.upgradeAvailable).toBe(false);
  });
});

describe("findReaVideoManagedComponent", () => {
  it("does not call an unreported version a mismatch", () => {
    const managed = findReaVideoManagedComponent([
      { id: "managed-rea-video", state: "ready", version: "" },
    ]);
    expect(managed?.versionMatchesLock).toBe(true);
  });

  it("matches on the short revision the shell may report", () => {
    const managed = findReaVideoManagedComponent([
      { id: "rea-video", state: "ready", version: "f3665d0" },
    ]);
    expect(managed?.versionMatchesLock).toBe(true);
    expect(managed?.entryId).toBe("rea-video");
  });

  it("prefers the lock the shell reports over the one baked into this build", () => {
    const managed = findReaVideoManagedComponent([
      {
        id: "managed-rea-video",
        state: "ready",
        version: "aaaaaaa",
        expectedVersion: "aaaaaaa",
      },
    ]);
    expect(managed?.versionMatchesLock).toBe(true);
    expect(managed?.expectedVersion).toBe("aaaaaaa");
  });

  it("returns null when the shell reports no rea-video component", () => {
    expect(
      findReaVideoManagedComponent([
        { id: "capsule-cinema", state: "ready", version: "x" },
      ]),
    ).toBeNull();
  });
});

/**
 * Recovering from "this component does not know install_extras".
 *
 * The failing case is a copy from before `83011c0`; the version lock
 * (`f3665d0`) *is* after it. So the right recovery is "replace the component",
 * not "print a pip command", and definitely not "claim the pinned component
 * needs upgrading".
 */
describe("installReaVideoExtras recovery", () => {
  const managedReady = {
    id: "rea-video",
    state: "ready",
    progress: 1,
    partId: null,
    errorCode: null,
    message: "",
  };

  /** The shell reporting the upgraded component, as it lands on disk. */
  function managedList(version = "f3665d0") {
    return vi.fn().mockResolvedValue([
      {
        id: "managed-rea-video",
        version,
        state: "ready",
        message: "",
        entryId: "managed-rea-video",
        missingPaths: [],
        expectedVersion: "f3665d0",
      },
    ]);
  }

  afterEach(() => {
    delete window.octopDesktop;
    vi.restoreAllMocks();
  });

  it("upgrades the component and retries when the tool does not exist", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        code: "MCP_ERROR",
        message: "Unknown tool: install_extras",
      })
      .mockResolvedValueOnce({
        ok: true,
        op: "install_extras",
        data: { extras: "ocr,asr" },
      });
    const installManaged = vi.fn().mockResolvedValue(managedReady);
    const closeSession = vi.fn().mockResolvedValue(true);
    window.octopDesktop = fakeBridge({
      invoke,
      installManaged,
      closeSession,
      // The shell only exposes an entry once the component is registered, so
      // the fixture has to report it after the install — the retry re-resolves
      // the entry rather than assuming the old one still answers.
      managed: vi.fn().mockResolvedValue([]),
      list: vi.fn().mockResolvedValue([]),
    });

    const result = await installReaVideoExtrasWithUpgrade(ENTRY, "ocr,asr");

    expect(installManaged).toHaveBeenCalledWith("rea-video", expect.anything());
    expect(result.ok).toBe(true);
    expect(result.upgraded).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(2);
    // The retry must reach the new code: the cached MCP session keeps the old
    // process (and therefore the old package) alive.
    expect(closeSession).toHaveBeenCalled();
  });

  it("retries against the entry the upgrade registered, not the old one", async () => {
    // After the install the shell reports the component as ready, so the retry
    // has to reach the managed registration — the manual entry it answered
    // from may have been removed, and its process is the one just killed.
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        code: "MCP_ERROR",
        message: "Unknown tool: install_extras",
      })
      .mockResolvedValueOnce({
        ok: true,
        op: "install_extras",
        data: { extras: "ocr,asr" },
      });
    window.octopDesktop = fakeBridge({
      invoke,
      installManaged: vi.fn().mockResolvedValue(managedReady),
      closeSession: vi.fn().mockResolvedValue(true),
      managed: managedList(),
      list: vi.fn().mockResolvedValue([]),
    });

    const result = await installReaVideoExtrasWithUpgrade(ENTRY, "ocr,asr");

    expect(result).toMatchObject({ ok: true, upgraded: true });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1][0]).toBe("managed-rea-video");
  });

  it("reports the revision that answered when the retry still lacks the tool", async () => {
    // A version lock that lags the component repository is a component-side
    // problem: saying "outdated" without the number hides that.
    const invoke = vi.fn().mockResolvedValue({
      ok: false,
      code: "MCP_ERROR",
      message: "Unknown tool: install_extras",
    });
    window.octopDesktop = fakeBridge({
      invoke,
      installManaged: vi.fn().mockResolvedValue(managedReady),
      closeSession: vi.fn().mockResolvedValue(true),
      managed: managedList("aaaaaaabbbbbbbcccccccddddddddeeeeeeeeffffffff"),
      list: vi.fn().mockResolvedValue([]),
    });

    const result = await installReaVideoExtrasWithUpgrade(
      {
        id: "managed-rea-video",
        name: "rea-video",
        path: "",
        source: "managed",
        version: "7a623e92cae35b21879423d14092c95eba006317",
      },
      "ocr,asr",
    );

    expect(result.ok).toBe(false);
    expect(result.kind).toBe("stale-component");
    // The number is what makes the message falsifiable; keep it whole and let
    // the dialog decide how much of it to show.
    expect(result.componentVersion).toBe(
      "aaaaaaabbbbbbbcccccccddddddddeeeeeeeeffffffff",
    );
  });

  it("reports a failed upgrade instead of a stale component", async () => {
    window.octopDesktop = fakeBridge({
      invoke: vi.fn().mockResolvedValue({
        ok: false,
        code: "MCP_ERROR",
        message: "Unknown tool: install_extras",
      }),
      installManaged: vi.fn().mockResolvedValue({
        id: "rea-video",
        state: "failed",
        progress: null,
        partId: null,
        errorCode: "DOWNLOAD_FAILED",
        message: "组件清单不可用",
      }),
      closeSession: vi.fn(),
      managed: vi.fn().mockResolvedValue([]),
      list: vi.fn().mockResolvedValue([]),
    });

    const result = await installReaVideoExtrasWithUpgrade(ENTRY, "asr");
    expect(result.kind).toBe("upgrade-failed");
    expect(result.error).toContain("组件清单不可用");
  });

  it("does not upgrade for a genuine pip failure", async () => {
    // A pip error is not a version problem, and re-downloading for it would
    // cost a full component download for nothing.
    const invoke = vi.fn().mockResolvedValue({
      ok: false,
      op: "install_extras",
      error: { code: "failed", message: "pip install failed (asr)" },
    });
    const installManaged = vi.fn();
    window.octopDesktop = fakeBridge({ invoke, installManaged });

    const result = await installReaVideoExtrasWithUpgrade(ENTRY, "asr");

    expect(result.kind).toBe("failed");
    expect(installManaged).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
