/**
 * What the studio can do on this machine.
 *
 * The studio is an agent-driven video system: it owns a catalog of recipes
 * ("capsules"), a registry of providers, and a planner that calls a model.
 * The re-render screen used to show none of that — it offered a folder picker
 * and a render button, so the agent's capabilities were invisible until
 * something failed.
 *
 * This module asks the studio about itself through the read-only tools it
 * already exposes (`check_environment`, `list_providers`, `list_capsules`).
 * None of them generates media or calls a paid provider, so the screen can
 * show the studio's real state without spending anything.
 */

/** One recipe the studio can run. */
export interface CapsuleRecipe {
  /** The recipe's directory name, as the studio knows it. */
  name: string;
  /** The human-readable name. */
  displayName?: string;
  /** One line describing what the recipe makes. */
  summary?: string;
  /** The category the recipe belongs to. */
  category?: string;
  /** When the recipe is the right choice. */
  whenToUse?: string;
  /** When the recipe is the wrong choice. */
  whenNotToUse?: string;
  /** The inputs the recipe requires. */
  requiredInputs?: string[];
}

/** One provider capability the studio can unlock. */
export interface CapsuleProviderCapability {
  /** The kind of media the capability produces. */
  category: string;
  /** The providers that already work. */
  ready: string[];
  /** The providers that could work with more configuration. */
  unlock: string[];
}

/** The studio's own report about itself. */
export interface CapsuleStudioProfile {
  /** Whether the studio answered at all. */
  ok: boolean;
  /** True when the studio's planner has a model to call. */
  planningModelConfigured: boolean;
  /** Whether the machine can render at all. */
  ffmpegOk: boolean;
  /** How many recipes the studio ships. */
  recipeCount: number;
  /** The recipes, ready to render. */
  recipes: CapsuleRecipe[];
  /** The provider capabilities, ready and unlockable. */
  capabilities: CapsuleProviderCapability[];
  /** Why the report is missing, when it is. */
  error?: string;
}

/** The studio tools this report is built from. */
const ENVIRONMENT_TOOL = "check_environment";
const PROVIDERS_TOOL = "list_providers";
const CAPSULES_TOOL = "list_capsules";

/** How long the studio may take to describe itself. */
const PROFILE_TIMEOUT_MS = 180_000;

interface McpEnvelope {
  ok?: boolean;
  status?: string;
  data?: unknown;
  error?: string;
  issues?: Array<{ message?: string } | string>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item !== "");
}

/**
 * Read the payload of one studio tool call.
 *
 * The studio wraps every answer in an envelope whose `data` holds the tool's
 * own payload. A failed call keeps `ok: false` and explains itself in
 * `error` or `issues`.
 */
function readEnvelope(result: unknown): { data: Record<string, unknown>; error: string } {
  const envelope = asRecord(result);
  const data = asRecord(envelope.data);
  const issues = Array.isArray(envelope.issues) ? envelope.issues : [];
  const issueText = issues
    .map((issue) => (typeof issue === "string" ? issue : asText(asRecord(issue).message)))
    .filter(Boolean)
    .join("；");
  const error = asText(envelope.error) || issueText;
  if (envelope.ok === false && !error) return { data, error: "unknown" };
  return { data, error };
}

/** Read the recipes from the catalog tool's answer. */
function readRecipes(payload: Record<string, unknown>): CapsuleRecipe[] {
  const capsules = asRecord(payload).capsules;
  if (!Array.isArray(capsules)) return [];
  const recipes: CapsuleRecipe[] = [];
  for (const item of capsules) {
    const capsule = asRecord(item);
    const name = asText(capsule.name);
    if (!name) continue;
    recipes.push({
      name,
      displayName: asText(capsule.display_name) || undefined,
      summary: asText(capsule.summary) || undefined,
      category: asText(capsule.category) || undefined,
      whenToUse: asText(capsule.when_to_use) || undefined,
      whenNotToUse: asText(capsule.when_not_to_use) || undefined,
      requiredInputs: asStringList(capsule.required_inputs),
    });
  }
  return recipes;
}

/** Read the provider capabilities from the provider menu's answer. */
function readCapabilities(payload: Record<string, unknown>): CapsuleProviderCapability[] {
  const groups = asRecord(payload).capabilities;
  if (!Array.isArray(groups)) return [];
  const capabilities: CapsuleProviderCapability[] = [];
  for (const item of groups) {
    const group = asRecord(item);
    const category = asText(group.category);
    if (!category) continue;
    const ready = asStringList(group.providers);
    const unlock = Array.isArray(group.unlock)
      ? group.unlock
          .map((entry) => asText(asRecord(entry).provider))
          .filter(Boolean)
      : [];
    capabilities.push({ category, ready, unlock });
  }
  return capabilities;
}

/**
 * Ask the studio about itself.
 *
 * Every tool is optional: a studio too old to expose one of them still gets
 * a report with the parts it does have. The report is what the re-render
 * screen shows, so a partial answer is more useful than an error.
 */
export async function readCapsuleStudioProfile(
  invoke: (
    id: string,
    options: { tool: string; payload?: Record<string, unknown>; timeoutMs?: number },
  ) => Promise<{ ok: boolean; code?: string; message?: string; data?: unknown }>,
  appId: string,
): Promise<CapsuleStudioProfile> {
  const call = async (
    tool: string,
  ): Promise<{ data: Record<string, unknown>; error: string }> => {
    try {
      const result = await invoke(appId, { tool, payload: {}, timeoutMs: PROFILE_TIMEOUT_MS });
      if (!result.ok) {
        return { data: {}, error: result.message || result.code || tool };
      }
      return readEnvelope(result.data);
    } catch (error) {
      return { data: {}, error: error instanceof Error ? error.message : String(error) };
    }
  };

  const [environment, providers, capsules] = await Promise.all([
    call(ENVIRONMENT_TOOL),
    call(PROVIDERS_TOOL),
    call(CAPSULES_TOOL),
  ]);

  const runtime = asRecord(environment.data.runtime);
  const recipes = readRecipes(capsules.data);
  const capabilities = readCapabilities(providers.data);
  const errors = [environment.error, providers.error, capsules.error].filter(Boolean);

  return {
    ok: errors.length === 0,
    planningModelConfigured: runtime.planning_model_configured === true,
    ffmpegOk: runtime.ffmpeg_ok === true,
    recipeCount:
      typeof runtime.capsule_count === "number" ? runtime.capsule_count : recipes.length,
    recipes,
    capabilities,
    error: errors.length ? errors.join("；") : undefined,
  };
}
