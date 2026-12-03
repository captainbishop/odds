import type { Post } from "./community.ts";

export type OddsProfile = { id: string; handle: string };
export type AccountState = { profile: OddsProfile | null; posts: Post[]; following: string[] };

export const emptyAccount: AccountState = { profile: null, posts: [], following: [] };
export const validHandle = (value: string) => /^[a-z][a-z0-9_]{2,19}$/.test(value) &&
  !["admin", "odds", "oddsagent", "support", "system", "official", "you"].includes(value);
export const accountProfilePath = (handle: string) => "/?view=profile&user=" + encodeURIComponent(handle);
