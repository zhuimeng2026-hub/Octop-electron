/**
 * Image mode for the conversational creation bridge (T-009).
 *
 * One `/images/generations` call per planned prompt, forwarded through the
 * server-backed media relay with the task-scoped loopback ticket. Never calls
 * the video studio and never produces an MP4.
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MediaRelayConfig } from "../../shared/billing-contract";
import type { CreationMode, Draft } from "../../shared/capsule-conversation";
import type { CreateLogger, Production } from "./capsule-create";

export type ImageRelayReply =
  | { ok: true; status: number; contentType: string; body: Buffer }
  | { ok: false; code: string; status: number };

export type ImageProductionEnv = {
  root: string;
  logger?: CreateLogger;
  /** Forward one `/images/generations` request through the server media relay. */
  imageRelay?: (path: string, body: Record<string, unknown>) => Promise<ImageRelayReply>;
};

export type ImageTurn = {
  draft: Draft;
  sceneId?: string;
};

const hash = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

export function creationMode(draft: Draft | undefined): CreationMode {
  return draft?.mode === "image" ? "image" : "video";
}

const IMAGE_SIGNATURES: Array<{ mediaType: string; check: (bytes: Buffer) => boolean }> = [
  {
    mediaType: "image/png",
    check: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  },
  { mediaType: "image/jpeg", check: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    mediaType: "image/webp",
    check: (b) =>
      b.length > 12 &&
      b.subarray(0, 4).toString("ascii") === "RIFF" &&
      b.subarray(8, 12).toString("ascii") === "WEBP",
  },
];

export function imageMediaType(bytes: Buffer): string | null {
  return IMAGE_SIGNATURES.find((item) => item.check(bytes))?.mediaType ?? null;
}

/** Extract the first image from either the OpenAI or the MiniMax response shape. */
export function decodeImagePayload(
  payload: unknown,
): { ok: true; bytes: Buffer; mediaType: string } | { ok: false; reason: string } {
  if (!payload || typeof payload !== "object") return { ok: false, reason: "empty_payload" };
  const record = payload as Record<string, unknown>;
  if (record.error) return { ok: false, reason: "provider_error" };
  const data = record.data;
  const encoded: string[] = [];
  if (Array.isArray(data)) {
    for (const item of data) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      const value = entry.b64_json ?? entry.base64;
      if (typeof value === "string" && value) encoded.push(value);
    }
  } else if (data && typeof data === "object") {
    const entry = data as Record<string, unknown>;
    for (const key of ["image_base64", "b64_json"]) {
      const list = entry[key];
      if (Array.isArray(list)) {
        for (const value of list) if (typeof value === "string" && value) encoded.push(value);
      } else if (typeof list === "string" && list) {
        encoded.push(list);
      }
    }
  }
  for (const value of encoded) {
    let bytes: Buffer;
    try {
      bytes = Buffer.from(value, "base64");
    } catch {
      continue;
    }
    const mediaType = imageMediaType(bytes);
    if (mediaType) return { ok: true, bytes, mediaType };
  }
  return { ok: false, reason: encoded.length ? "invalid_image" : "no_image" };
}

/** Map a relay HTTP error body to a dashboard-known code. */
export function relayErrorCode(body: Buffer): string {
  try {
    const parsed = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    const error = parsed.error;
    if (error && typeof error === "object" && !Array.isArray(error)) {
      const code = (error as Record<string, unknown>).code;
      if (typeof code === "string" && /^[A-Z][A-Z0-9_]{2,63}$/.test(code)) return code;
    }
  } catch {
    // Fall through to the generic code.
  }
  return "IMAGE_GENERATION_FAILED";
}

/**
 * Short, path-free summary of a rejected relay response for the log.
 * FastAPI 422 bodies carry `detail[].loc/messages`; only those structural
 * fields are kept so a prompt can never leak into the log.
 */
export function relayErrorDetail(body: Buffer): string {
  try {
    const parsed = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    const error = parsed.error;
    if (error && typeof error === "object" && !Array.isArray(error)) {
      const message = (error as Record<string, unknown>).message;
      if (typeof message === "string" && message.trim()) return message.replace(/\s+/g, " ").trim().slice(0, 160);
    }
    const detail = parsed.detail;
    if (Array.isArray(detail)) {
      return detail
        .slice(0, 3)
        .map((item) => {
          if (!item || typeof item !== "object") return "?";
          const entry = item as Record<string, unknown>;
          const loc = Array.isArray(entry.loc) ? entry.loc.map(String).join(".") : "?";
          const msg = typeof entry.msg === "string" ? entry.msg.replace(/\s+/g, " ").trim().slice(0, 80) : "?";
          return `${loc}:${msg}`;
        })
        .join("; ");
    }
    if (typeof detail === "string") return detail.replace(/\s+/g, " ").trim().slice(0, 160);
  } catch {
    // Fall through to a generic marker.
  }
  return "-";
}

export async function produceImages(
  env: ImageProductionEnv,
  job: Production,
  turn: ImageTurn,
  mediaConfig: MediaRelayConfig,
  blocked: (code: string, reason: string, extra?: string) => Production,
  unknown: (reason: string, extra?: string) => Production,
): Promise<Production> {
  const log = env.logger;
  const ref = job.id.slice(0, 8);
  if (!env.imageRelay) {
    log?.warn(
      `[capsule-create] production blocked job=${ref} revision=${job.revision} code=STUDIO_MEDIA_GATEWAY_MISSING reason=image_relay_unavailable`,
    );
    return blocked("STUDIO_MEDIA_GATEWAY_MISSING", "image_relay_unavailable");
  }
  const model = mediaConfig.imageModel ?? "";
  if (!model) return blocked("STUDIO_MEDIA_GATEWAY_MISSING", "image_model_missing");
  const draft = turn.draft;
  const dir = join(env.root, "runs", job.id);
  const imagesDir = join(dir, "images");
  await mkdir(imagesDir, { recursive: true, mode: 0o700 });
  const files: string[] = [];
  const records: Array<Record<string, unknown>> = [];
  for (const [index, shot] of draft.shots.entries()) {
    // The server media relay requires the OCTOP-APP-1 call meta on every image
    // request (MediaCallMeta: extra="forbid", both fields required).
    const body = {
      model,
      prompt: shot.description,
      n: 1,
      response_format: "b64_json",
      aspect_ratio: draft.aspectRatio,
      task_id: job.id,
      call_id: randomUUID(),
    };
    const reply = await env.imageRelay("/images/generations", body);
    if (!reply.ok) {
      return unknown("image_relay_failed", ` shot=${shot.id} code=${reply.code} status=${reply.status}`);
    }
    if (reply.status >= 500) {
      return unknown("image_relay_status", ` shot=${shot.id} status=${reply.status}`);
    }
    if (reply.status >= 400) {
      const code = relayErrorCode(reply.body);
      log?.warn(
        `[capsule-create] production blocked job=${ref} revision=${job.revision} code=${code} reason=image_relay_rejected shot=${shot.id} status=${reply.status} detail=${relayErrorDetail(reply.body)}`,
      );
      return { ...job, status: "blocked", code };
    }
    let payload: unknown;
    try {
      payload = JSON.parse(reply.body.toString("utf8"));
    } catch {
      return unknown("image_relay_invalid_json", ` shot=${shot.id}`);
    }
    const decoded = decodeImagePayload(payload);
    if (!decoded.ok) {
      return unknown(`image_relay_${decoded.reason}`, ` shot=${shot.id}`);
    }
    const ext = decoded.mediaType === "image/png" ? "png" : decoded.mediaType === "image/jpeg" ? "jpg" : "webp";
    const path = join(imagesDir, `${shot.id}.${ext}`);
    await writeFile(path, decoded.bytes, { flag: "wx", mode: 0o600 });
    files.push(path);
    records.push({
      id: shot.id,
      file: `images/${shot.id}.${ext}`,
      sha256: hash(decoded.bytes),
      mediaType: decoded.mediaType,
      prompt: shot.description,
    });
    log?.info(
      `[capsule-create] image ready job=${ref} revision=${job.revision} shot=${shot.id} index=${index} bytes=${decoded.bytes.length}`,
    );
  }
  await writeFile(
    join(dir, "images.json"),
    JSON.stringify({
      octop_creation_id: job.id,
      revision: job.revision,
      model,
      aspectRatio: draft.aspectRatio,
      shots: records,
    }),
    { mode: 0o600, flag: "wx" },
  );
  log?.info(
    `[capsule-create] production completed job=${ref} revision=${job.revision} mode=image shots=${files.length}`,
  );
  return { ...job, status: "completed" as const, workspace: dir, images: files };
}
