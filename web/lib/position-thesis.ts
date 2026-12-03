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
