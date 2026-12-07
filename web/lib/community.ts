import type { Market, Story } from "./types.ts";
import type { AgentReply } from "./odds-agent.ts";

export type PostType = "Post" | "Forecast" | "Bet";
export type MarketRef = Pick<Market, "venue" | "id" | "title" | "outcome">;
export type TradeShare = { fill: string; market: MarketRef };
export type Engagement = { key: string; likes: number; replies: number; liked: boolean };
export type SocialInteraction = Engagement & { kind: "post" | "story" };
export const profileActivities = ["posts", "replies", "theses", "bets"] as const;
export type ProfileActivity = typeof profileActivities[number];
export const readProfileActivity = (value: string | null) => profileActivities.find((activity) => activity === value);
export type TraderProfile = { handle: string; avatarId?: string; followers: number; following: number; posts: Post[] };
export const profileConnectionLists = ["followers", "following"] as const;
export type ProfileConnectionList = typeof profileConnectionLists[number];
export const readProfileConnectionList = (value: string | null) => profileConnectionLists.find((list) => list === value);
export type ProfileConnection = { source: string; avatarId?: string };
export type ProfileConnections = { items: ProfileConnection[]; next: string | null };
export type SocialNotification = { id: number; kind: "follow" | "like" | "reply"; actor: string; post: string | null;
  actorAvatarId?: string; excerpt?: string; createdAt: string | null; read: boolean };
export type NotificationInbox = { viewer: string; unread: number; items: SocialNotification[] };
export type PostContext = { story?: Story; replyTo?: string; market?: MarketRef };
export type Attachment = {
  market: MarketRef;
  rulesVersion?: string;
  probability?: number;
  side?: "yes" | "no";
  entry?: number;
};
export type Draft = PostContext & { body: string; type: PostType; attachment?: Attachment; fill?: string };
export type Post = Draft & { id: string; createdAt: string; agent?: AgentReply;
  author?: string; authorAvatarId?: string; imageId?: string; videoId?: string; liked?: boolean; likes?: number; replies?: number;
  deleted?: true; deletedFromStory?: string };

export const marketRef = ({ venue, id, title, outcome }: MarketRef): MarketRef => ({ venue, id, title, outcome });

export function validateDraft(draft: Draft, hasMedia = false) {
  if (draft.body.trim().length > 500) return "Keep the post within 500 characters.";
  if (draft.type === "Post") return draft.body.trim() || draft.fill || hasMedia ? null : "Write something or add media.";
  const attachment = draft.attachment;
  if (!attachment?.market || !attachment.rulesVersion) return "Select a market with available resolution rules.";
  if (draft.type === "Forecast") {
    const value = attachment.probability;
    return Number.isInteger(value) && value! >= 0 && value! <= 100 ? null : "Enter a whole probability from 0 to 100.";
  }
  const entry = attachment.entry;
  return (attachment.side === "yes" || attachment.side === "no") &&
    Number.isFinite(entry) && entry! >= 0 && entry! <= 100 ? null : "Enter an entry price from 0¢ to 100¢.";
}
