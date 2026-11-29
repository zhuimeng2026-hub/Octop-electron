/** URL hygiene for the baked-in component manifest list. */
export function sanitizeComponentURL(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  if (url.username || url.password || url.hash) return "";
  return url.toString();
}

/** Keep order, drop invalid/duplicate entries. */
export function sanitizeComponentURLs(raw: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw.split(",")) {
    const clean = sanitizeComponentURL(entry);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

export function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = (value ?? "").trim();
    if (trimmed) return trimmed;
  }
  return "";
}

export function hostPortOf(url: URL): { port: string; key: string } {
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return { port, key: `${url.hostname.toLowerCase()}|${port}` };
}
