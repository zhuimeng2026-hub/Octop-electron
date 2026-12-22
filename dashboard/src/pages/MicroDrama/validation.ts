import type {
  DramaCharacter,
  DramaError,
  DramaErrorCode,
  DramaPolicyFact,
  DramaProject,
} from "../../utils/desktopBridge";

export function makeDramaError(
  code: DramaErrorCode,
  message: string,
  retryable = false,
): { error: DramaError } {
  const trace = `drama-${Date.now().toString(36)}-${Math.floor(
    Math.random() * 1679616,
  ).toString(36)}`;
  return { error: { code, message, retryable, trace_id: trace } };
}

const POLICY_TOKEN_RE =
  /\d+(?:\.\d+)?\s*(?:元|万元|亿元|天|日|个工作日|工作日|个月|年|%|％|小时|分钟)/g;

export function extractPolicyTokens(text: string): string[] {
  return text.match(POLICY_TOKEN_RE) ?? [];
}

function compact(value: string): string {
  return value.replace(/\s+/g, "");
}

/** Validate one policy fact; verified facts must be fully sourced. */
export function validateFact(fact: DramaPolicyFact): DramaError | null {
  if (!fact.assertion.trim()) {
    return makeDramaError("FACT_UNVERIFIED", "Policy assertion is empty").error;
  }
  if (!fact.quote.trim()) {
    return makeDramaError("FACT_UNVERIFIED", "Policy fact needs a source quote")
      .error;
  }
  if (!fact.scope.trim()) {
    return makeDramaError(
      "FACT_UNVERIFIED",
      "Policy fact needs an applicable scope",
    ).error;
  }
  if (!fact.effective_date.trim()) {
    return makeDramaError(
      "FACT_UNVERIFIED",
      "Policy fact needs an effective date",
    ).error;
  }
  if (!fact.source_url?.trim() && !fact.source_fingerprint?.trim()) {
    return makeDramaError(
      "FACT_UNVERIFIED",
      "Policy fact needs a source URL or file fingerprint",
    ).error;
  }
  if (fact.status !== "verified") {
    return makeDramaError("FACT_UNVERIFIED", "Policy fact is not verified")
      .error;
  }
  if (!fact.verified_by?.trim() || !fact.verified_at?.trim()) {
    return makeDramaError(
      "FACT_UNVERIFIED",
      "Verified fact needs verifier and verification time",
    ).error;
  }
  const quote = compact(fact.quote);
  for (const token of extractPolicyTokens(fact.assertion)) {
    if (!quote.includes(compact(token))) {
      return makeDramaError(
        "FACT_UNVERIFIED",
        `Assertion introduces an unsourced amount or deadline: ${token}`,
      ).error;
    }
  }
  return null;
}

export function validatePolicyFacts(project: DramaProject): DramaError | null {
  const facts = project.policy_facts ?? [];
  if (facts.length === 0) {
    return makeDramaError(
      "FACT_UNVERIFIED",
      "At least one verified policy fact is required",
    ).error;
  }
  for (const fact of facts) {
    const issue = validateFact(fact);
    if (issue) return issue;
  }
  return null;
}

export function areFactsVerified(project: DramaProject): boolean {
  return validatePolicyFacts(project) === null;
}

export function validateContract(project: DramaProject): DramaError | null {
  const invalid = (message: string) =>
    makeDramaError("INVALID_CONTRACT", message).error;
  if (!project.project_id.trim()) return invalid("project_id is required");
  if (!project.episode_id.trim()) return invalid("episode_id is required");
  if (!project.title.trim()) return invalid("title is required");
  if (project.kind !== "standalone" && project.kind !== "episode") {
    return invalid("kind must be standalone or episode");
  }
  if (project.kind === "standalone" && project.series_id !== "") {
    return invalid("standalone project must have an empty series_id");
  }
  if (project.kind === "episode" && !project.series_id.trim()) {
    return invalid("episode project requires a series_id");
  }
  if (!["9:16", "16:9", "1:1"].includes(project.aspect_ratio)) {
    return invalid("aspect_ratio is invalid");
  }
  if (
    project.width <= 0 ||
    project.height <= 0 ||
    project.fps <= 0 ||
    project.duration_sec <= 0
  ) {
    return invalid("width, height, fps and duration must be positive");
  }
  if (!Array.isArray(project.characters) || project.characters.length === 0) {
    return invalid("at least one character is required");
  }
  const characterIds = new Set<string>();
  for (const character of project.characters) {
    if (
      !character.id.trim() ||
      !character.name.trim() ||
      !character.voice_id.trim()
    ) {
      return invalid("character id, name and voice_id are required");
    }
    if (characterIds.has(character.id)) {
      return invalid(`duplicate character id: ${character.id}`);
    }
    characterIds.add(character.id);
  }
  if (!Array.isArray(project.scenes) || project.scenes.length === 0) {
    return invalid("at least one scene is required");
  }
  let total = 0;
  const sceneIds = new Set<string>();
  for (const scene of project.scenes) {
    if (!scene.id.trim()) return invalid("scene id is required");
    if (sceneIds.has(scene.id))
      return invalid(`duplicate scene id: ${scene.id}`);
    sceneIds.add(scene.id);
    if (!Number.isFinite(scene.duration_sec) || scene.duration_sec <= 0) {
      return invalid(`scene ${scene.id} duration must be positive`);
    }
    total += scene.duration_sec;
    if (!scene.location.trim()) {
      return invalid(`scene ${scene.id} needs a location`);
    }
    if (!Array.isArray(scene.dialogue) || scene.dialogue.length === 0) {
      return invalid(`scene ${scene.id} needs dialogue`);
    }
    for (const line of scene.dialogue) {
      if (!characterIds.has(line.character_id)) {
        return invalid(`scene ${scene.id} references unknown character`);
      }
      if (!line.text.trim()) {
        return invalid(`scene ${scene.id} has empty dialogue`);
      }
    }
  }
  if (Math.abs(total - project.duration_sec) > 1e-6) {
    return invalid(
      `scene durations sum to ${total}, expected ${project.duration_sec}`,
    );
  }
  if (!project.render?.provider?.trim()) {
    return invalid("render.provider is required");
  }
  if (!project.cost || !project.cost.currency?.trim()) {
    return invalid("cost.currency is required");
  }
  if (!Number.isFinite(project.revision) || project.revision < 1) {
    return invalid("revision must be >= 1");
  }
  return null;
}

export function unlockedCharacters(project: DramaProject): DramaCharacter[] {
  return project.characters.filter(
    (character) =>
      !character.reference_image?.trim() ||
      !character.costume?.trim() ||
      !character.voice_id.trim() ||
      !character.locked?.reference_image ||
      !character.locked?.costume ||
      !character.locked?.voice_id,
  );
}

export function storyboardMissingFields(project: DramaProject): string[] {
  const missing: string[] = [];
  for (const scene of project.scenes) {
    if (!scene.action?.trim()) missing.push(`${scene.id}:action`);
    if (!scene.camera?.trim()) missing.push(`${scene.id}:camera`);
    if (!scene.subtitle?.trim()) missing.push(`${scene.id}:subtitle`);
  }
  return missing;
}
