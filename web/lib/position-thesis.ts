export const thesisLimit = 280;
export const hasThesisPlaceholder = (text: string) => /\bTBD\b|\{\{[^{}\n]+\}\}|\[[^\]\n]*\b(?:name|date|time|player|team|price|threshold|source|insert)\b[^\]\n]*\]/i.test(text);

export type ThesisAlert = {
  url: string;
  title: string;
  source: string;
  publishedAt: string;
  quote: string;
  rule: string;
  reason: string;
};
export type ThesisState = "awaiting-open" | "waiting" | "watching" | "no-reports" | "unavailable" | "ended";
export type ThesisWatch = {
  thesis: string;
  revision: string;
  startedAt: number;
  checkedAt: number | null;
  alert: ThesisAlert | null;
  review?: ThesisAlert;
  state: ThesisState;
};

export type ThesisExitTerms = { thesis: string; revision: string; token: string; rent: string };

async function digest(parts: unknown[]) {
  const sha = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(sha), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function thesisExitCommitment(tokenId: string, revision: string, thesis: string) {
  return digest(["odds:thesis-exit:v1", tokenId, revision, thesis]);
}

export async function thesisTokenId(token: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function thesisEvidenceDigest(alert: ThesisAlert) {
  return digest(["odds:thesis-evidence:v1", alert.url, alert.publishedAt, alert.source, alert.title, alert.quote, alert.rule, alert.reason]);
}
