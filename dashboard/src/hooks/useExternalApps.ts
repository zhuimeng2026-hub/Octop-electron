import { useCallback, useEffect, useState } from "react";
import {
  externalAppsSupported,
  invokeExternalApp,
  listExternalAppTools,
  listExternalApps,
  removeExternalApp,
  saveExternalApp,
} from "../api/externalApps";
import type {
  ExternalAppConfig,
  ExternalAppEntry,
  ExternalAppInvokeResult,
  ExternalAppTool,
} from "../utils/desktopBridge";

/**
 * State for the external-application sidebar group.
 *
 * The list lives in the Electron shell, so it is loaded from there and every
 * mutation returns the fresh list. Outside the desktop app the surface does
 * not exist and the hook stays empty.
 */
export interface UseExternalApps {
  entries: ExternalAppEntry[];
  loading: boolean;
  /** True when the shell exposes the external-application surface. */
  supported: boolean;
  /** Reload the list from the shell. */
  refresh: () => Promise<void>;
  /** Insert or update one entry; returns the fresh list. */
  save: (entry: ExternalAppConfig) => Promise<ExternalAppEntry[]>;
  /** Remove one entry; returns the fresh list. */
  remove: (id: string) => Promise<ExternalAppEntry[]>;
  /** Adopt a list that was loaded elsewhere (e.g. by the drawer). */
  setEntries: (entries: ExternalAppEntry[]) => void;
  /** Run an entry. */
  invoke: (
    id: string,
    options?: { tool?: string; payload?: Record<string, unknown> },
  ) => Promise<ExternalAppInvokeResult | null>;
  /** Tools of an MCP-backed entry. */
  tools: (id: string) => Promise<ExternalAppTool[]>;
}

export interface UseExternalAppsOptions {
  /**
   * When false the hook does not load the list on its own.
   *
   * A component that receives the list from a parent (the drawer below the
   * sidebar) uses this so the list is fetched once, not once per component.
   */
  enabled?: boolean;
}

export function useExternalApps(
  options: UseExternalAppsOptions = {},
): UseExternalApps {
  const supported = externalAppsSupported();
  const enabled = options.enabled !== false;
  const [entries, setEntries] = useState<ExternalAppEntry[]>([]);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!supported || !enabled) return;
    setLoading(true);
    try {
      setEntries(await listExternalApps());
    } catch {
      // A failed load must not break the sidebar; the group stays empty.
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, [supported, enabled]);

  useEffect(() => {
    if (!supported || !enabled) {
      if (!enabled) setEntries([]);
      return;
    }
    void refresh();
  }, [supported, enabled, refresh]);

  const save = useCallback(async (entry: ExternalAppConfig) => {
    const next = await saveExternalApp(entry);
    setEntries(next);
    return next;
  }, []);

  const remove = useCallback(async (id: string) => {
    const next = await removeExternalApp(id);
    setEntries(next);
    return next;
  }, []);

  const invoke = useCallback(
    async (
      id: string,
      options?: { tool?: string; payload?: Record<string, unknown> },
    ) => {
      const result = await invokeExternalApp(id, options);
      // A run can change nothing in the config, but the validation state is
      // re-read so a path that appeared meanwhile stops looking broken.
      void refresh();
      return result;
    },
    [refresh],
  );

  const tools = useCallback(async (id: string) => {
    return listExternalAppTools(id);
  }, []);

  const setEntriesRef = useCallback((next: ExternalAppEntry[]) => {
    setEntries(next);
  }, []);

  return {
    entries,
    loading,
    supported,
    refresh,
    save,
    remove,
    setEntries: setEntriesRef,
    invoke,
    tools,
  };
}
