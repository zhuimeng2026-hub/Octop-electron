/// <reference types="vite/client" />
/// <reference types="vite-plugin-svgr/client" />

declare module "*.less" {
  const classes: { [key: string]: string };
  export default classes;
}

declare global {
  interface Window {
    /**
     * The shell's video bridge. Every shell since v1.4.0 injects it, so it is
     * the signal that also identifies *older* shells.
     */
    octopDesktopVideo?: {
      version: number;
      minimalMode?: boolean;
      environmentVersion?: number;
      environmentInstallerURL?: string;
    };
    /**
     * The shell's runtime bridge. It installs optional runtime shards (the
     * Tencent Cloud SDK part, for example) when the server reports that a
     * feature misses its optional component.
     */
    octopDesktopRuntime?: {
      version: number;
      request(
        action: string,
        payload?: Record<string, unknown>,
      ): Promise<unknown>;
    };
    /**
     * The shell's local-first library bridge (PRD §3.7). Material bytes stay
     * on the client machine; the remote server is used only for AI recognition.
     * Absent in the browser, so feature detection gates every call.
     */
    octopDesktopLibrary?: {
      version: number;
      renderTargetsVersion?: number;
      request(
        action: string,
        token: string,
        payload?: Record<string, unknown>,
      ): Promise<unknown>;
    };
  }
}

export {};
