import { request } from "../request";

export interface RuntimeAppConfig {
  app_id: string;
  enabled: boolean;
  provider_name: string;
  model: string;
  max_tokens: number;
  timeout_ms: number;
  allowed_user_ids: number[];
}

export interface RuntimeAppConfigList {
  apps: RuntimeAppConfig[];
}

export const runtimeAppsApi = {
  get: () => request<RuntimeAppConfigList>("/admin/providers/runtime-apps"),
  save: (apps: RuntimeAppConfig[]) =>
    request<RuntimeAppConfigList>("/admin/providers/runtime-apps", {
      method: "PUT",
      body: JSON.stringify({ apps }),
    }),
};
