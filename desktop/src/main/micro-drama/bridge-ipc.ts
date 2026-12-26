/**
 * IPC wiring for the `dramaV1` desktop bridge.
 *
 * The page calls `window.octopDesktop.dramaV1.<method>(...)`. The preload maps
 * each method to `IPC_CHANNELS.dramaV1Request` with a method name and a single
 * argument. The shell dispatches to the matching method, resolves the account
 * internally, and returns the `DramaResponse<T>` envelope directly — it never
 * throws, so the page's `isDramaError()` check works unchanged.
 */

import { IPC_CHANNELS } from "../../shared/ipc-contract";
import { DramaBridge, type DramaV1Methods } from "./bridge";
import { DramaError, type DramaResponse } from "./contract";
import { logDrama } from "./drama-log";

/** The slice of Electron's `ipcMain` this module needs. */
export interface DramaIpcMain {
  handle(channel: string, listener: (...args: unknown[]) => unknown): void;
}

/** Method names reachable from the page (legacy five + R2 six). */
export type DramaIpcMethod = keyof DramaV1Methods;

const METHODS: readonly DramaIpcMethod[] = [
  "capabilities",
  "generateStory",
  "save",
  "load",
  "submit",
  "getJob",
  "cancel",
  "pause",
  "resume",
  "preview",
  "deliver",
];

/** Register the dramaV1 request channel. */
export function registerDramaBridgeIpc(ipc: DramaIpcMain, bridge: DramaBridge): void {
  ipc.handle(
    IPC_CHANNELS.dramaV1Request,
    async (_event: unknown, method: unknown, arg: unknown): Promise<DramaResponse<unknown>> => {
      const fail = (code: DramaError["code"], message: string): DramaResponse<unknown> => ({
        error: new DramaError(code, message, false).toBody(),
      });
      if (typeof method !== "string" || !METHODS.includes(method as DramaIpcMethod)) {
        const shown =
          typeof method === "string" ? method.slice(0, 60) : typeof method;
        logDrama("error", "ipc.unknown_method", `unknown dramaV1 method ${shown}`);
        return fail("INVALID_CONTRACT", `unknown dramaV1 method ${String(method)}`);
      }
      const m = bridge.methods;
      const payload = arg && typeof arg === "object" ? (arg as Record<string, unknown>) : {};
      try {
        switch (method as DramaIpcMethod) {
          case "capabilities":
            return await m.capabilities();
          case "generateStory":
            return await m.generateStory(payload as never);
          case "save":
            return await m.save(payload as never);
          case "load":
            return await m.load(payload as never);
          case "submit":
            return await m.submit(payload as never);
          case "getJob":
            return await m.getJob(payload as never);
          case "cancel":
            return await m.cancel(payload as never);
          case "pause":
            return await m.pause(payload as never);
          case "resume":
            return await m.resume(payload as never);
          case "preview":
            return await m.preview(payload as never);
          case "deliver":
            return await m.deliver(payload as never);
        }
      } catch (error) {
        // The bridge methods themselves never reject; this is a last-resort
        // guard so a wiring bug can never freeze the renderer's invoke().
        const drama = error instanceof DramaError
          ? error
          : new DramaError("RENDER_FAILED", "internal drama error", true);
        logDrama("error", "ipc.dispatch_failed", error, {
          method: String(method),
          code: drama.code,
          trace_id: drama.trace_id,
        });
        return { error: drama.toBody() };
      }
      return fail("INVALID_CONTRACT", "unreachable");
    },
  );
}
