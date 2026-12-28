import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const INSTALLATION_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Read or create a random, non-identifying installation id.
 *
 * It is used only for diagnostics at app-session issuance; it is never an
 * authorization factor and must not be derived from hardware or the user.
 */
export async function loadOrCreateInstallationId(filePath: string): Promise<string> {
  try {
    const existing = (await readFile(filePath, "utf8")).trim();
    if (INSTALLATION_ID_PATTERN.test(existing)) return existing;
  } catch {
    // Not created yet.
  }
  const created = randomUUID();
  try {
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, created + "\n", "utf8");
  } catch {
    // Persisting is best effort; a per-run id is still random and harmless.
  }
  return created;
}
