import type { Post, ProfileConnectionList, SocialInteraction } from "./community.ts";

export type OddsProfile = { id: string; handle: string; avatarId?: string };
export type AccountState = { profile: OddsProfile | null; posts: Post[]; following: string[]; wallet?: string; walletProvider?: "privy";
  onboarding?: { id: string }; privyWalletPending?: true; interaction?: SocialInteraction };

export const emptyAccount: AccountState = { profile: null, posts: [], following: [] };
export const normalizeHandle = (value: string) => value.trim().replace(/^@/, "").toLowerCase();
export const handleSearchPrefix = (value: string) => {
  const prefix = normalizeHandle(value);
  return /^[a-z][a-z0-9_]{1,19}$/.test(prefix) ? prefix : null;
};
export const validHandle = (value: string) => /^[a-z][a-z0-9_]{2,19}$/.test(value) &&
  !["admin", "odds", "oddsagent", "support", "system", "official", "you"].includes(value);
export const accountProfilePath = (handle: string, connections?: ProfileConnectionList) =>
  "/?" + new URLSearchParams({ view: "profile", user: handle, ...(connections && { connections }) });

export function deskReturnPath(value: string | undefined) {
  const fallback = "/?view=home";
  if (!value?.startsWith("/?") || value.length > 4_096) return fallback;
  const url = URL.parse(value, "https://odds.invalid");
  if (!url || !["view", "market", "story", "post", "publisher"].some((key) => url.searchParams.get(key))) return fallback;
  return "/" + url.search;
}

export function signInPath(returnTo?: string) {
  return returnTo ? "/sign-in?" + new URLSearchParams({ next: deskReturnPath(returnTo) }) : "/sign-in";
}
