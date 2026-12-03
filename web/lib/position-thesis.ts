export const thesisLimit = 280;

export type ThesisAlert = {
  url: string;
  title: string;
  source: string;
  publishedAt: string;
  quote: string;
  rule: string;
  reason: string;
};
export type ThesisState = "waiting" | "watching" | "unavailable" | "ended";
export type ThesisWatch = {
  thesis: string;
  revision: string;
  startedAt: number;
  checkedAt: number | null;
  alert: ThesisAlert | null;
  state: ThesisState;
};


export type ThesisCloseAlert = { revision: string; alert: ThesisAlert };
export type ThesisCloseReference = { revision: string; digest: string };

export async function thesisCloseReference({ revision, alert }: ThesisCloseAlert): Promise<ThesisCloseReference> {
  const { url, title, source, publishedAt, quote, rule, reason } = alert;
  const bytes = new TextEncoder().encode(JSON.stringify([url, title, source, publishedAt, quote, rule, reason]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return { revision, digest: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("") };
}
