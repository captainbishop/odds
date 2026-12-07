"use client";

import { Camera, ChevronRight, Heart, Link2, MessageCircle, UserPlus } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { accountProfilePath } from "../lib/account-model";
import { profileActivities, profileConnectionLists } from "../lib/community";
import type { NotificationInbox, ProfileActivity, ProfileConnection, ProfileConnectionList, ProfileConnections,
  SocialNotification, TraderProfile } from "../lib/community";
import { Avatar, ProfileAvatarLink } from "./community";
import { count, clock, relativeTime } from "./display";
import { LoadingMark } from "./loading-mark";
import { MediaPicker } from "./social-photo";
import { PublisherAvatar } from "./publisher-avatar";
import { useRemote } from "./use-odds";

const labels: Record<ProfileActivity, string> = { posts: "Posts", replies: "Replies", theses: "Theses", bets: "Bets" };
const connectionLabels: Record<ProfileConnectionList, string> = { followers: "Followers", following: "Following" };

function openLink(event: MouseEvent<HTMLAnchorElement>, open: () => void) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  open();
}

export function TraderActivity({ profile, activity, select, own, followed, toggleFollow, openConnections, openPortfolio, openAccounts, saveAvatar, children }: {
  profile: Pick<TraderProfile, "handle" | "avatarId" | "followers" | "following">;
  activity: ProfileActivity; select: (activity: ProfileActivity) => void;
  own: boolean; followed: boolean; toggleFollow: () => void; openConnections: (list: ProfileConnectionList) => void;
  openPortfolio: () => void; openAccounts: () => void; saveAvatar: (image: string | null) => Promise<void>; children: ReactNode;
}) {
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState("");

  return <>
    <section className="profile-intro" aria-label="Trader profile">
      <div className="profile-actions">
        <div className="profile-photo">
          <Avatar name={profile.handle} imageId={profile.avatarId} className="profile-avatar"/>
          {own && <MediaPicker avatar label={profile.avatarId ? "Change profile photo" : "Add profile photo"}
            className="icon-button profile-photo-edit" onPhoto={saveAvatar} onBusy={setPhotoBusy} onError={setPhotoError}
            disabled={photoBusy}><Camera size={16}/></MediaPicker>}
        </div>
        {own ? <button className="follow-profile" type="button" onClick={openPortfolio}>Portfolio</button>
          : <button className="follow-profile" type="button" aria-pressed={followed} onClick={toggleFollow}>{followed ? "Following" : "Follow"}</button>}
      </div>
      <h2>@{profile.handle}</h2>
      <div className="profile-counts">
        {(["following", "followers"] as const).map((list) => <a key={list} href={accountProfilePath(profile.handle, list)}
          onClick={(event) => openLink(event, () => openConnections(list))}>
          <strong>{count.format(profile[list])}</strong> {list === "followers" && profile.followers === 1 ? "Follower" : connectionLabels[list]}
        </a>)}
      </div>
      {own && <div className="profile-own-tools">
        <button className="profile-tool-row" type="button" onClick={openAccounts}>
          <Link2 size={17} aria-hidden="true"/><span>Connected accounts</span><ChevronRight size={16} aria-hidden="true"/>
        </button>
        {profile.avatarId && <button className="text-button" type="button" disabled={photoBusy} onClick={async () => {
          setPhotoBusy(true); setPhotoError("");
          try { await saveAvatar(null); }
          catch (cause) { setPhotoError(cause instanceof Error ? cause.message : "Couldn’t remove the photo."); }
          finally { setPhotoBusy(false); }
        }}>Remove photo</button>}
        {photoError && <p className="compose-error" role="alert">{photoError}</p>}
      </div>}
    </section>
    <nav className="tabs profile-tabs" aria-label="Profile activity">
      {profileActivities.map((tab) => <button key={tab} type="button" aria-pressed={tab === activity}
        onClick={() => select(tab)}><span>{labels[tab]}</span></button>)}
    </nav>
    <section aria-label={labels[activity]}>{children}</section>
  </>;
}

export function TraderConnections({ handle, list, select, viewer, revision, openProfile }: {
  handle: string; list: ProfileConnectionList; select: (list: ProfileConnectionList) => void; viewer?: string;
  revision: number; openProfile: (source: string) => void;
}) {
  return <>
    <nav className="tabs profile-tabs" aria-label="Profile connections">
      {profileConnectionLists.map((tab) => <button key={tab} type="button" aria-pressed={tab === list}
        onClick={() => select(tab)}><span>{connectionLabels[tab]}</span></button>)}
    </nav>
    <ConnectionRows key={`${handle}:${list}:${viewer ?? ""}:${revision}`} handle={handle} list={list} openProfile={openProfile}/>
  </>;
}

function ConnectionRows({ handle, list, openProfile }: {
  handle: string; list: ProfileConnectionList; openProfile: (source: string) => void;
}) {
  const [previous, setPrevious] = useState<ProfileConnection[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [attempt, retry] = useState(0);
  const query = new URLSearchParams({ handle, connections: list, ...(cursor && { after: cursor }) });
  const response = useRemote<ProfileConnections>("/api/account?" + query, null, attempt);
  const page = Array.isArray(response.value?.items) ? response.value : null;
  const items = [...previous, ...(page?.items ?? [])];
  const next = page?.next;
  return <>
    {items.length > 0 && <ul className="profile-connections" aria-label={connectionLabels[list]}>
      {items.map(({ source, avatarId }) => {
        const trader = source.startsWith("@");
        const href = trader ? accountProfilePath(source.slice(1)) : "/?" + new URLSearchParams({ view: "profile", publisher: source });
        return <li key={source}>
          <a href={href} onClick={(event) => openLink(event, () => openProfile(source))}>
            {trader ? <Avatar name={source} imageId={avatarId}/> : <PublisherAvatar source={source}/>}
            <strong>{source}</strong>
          </a>
        </li>;
      })}
    </ul>}
    {response.loading ? <LoadingMark label={`Loading ${list}`} compact/>
      : response.error || !page ? <p className="notice" role="status">This list couldn’t load. <button type="button" className="text-button"
        onClick={() => retry((value) => value + 1)}>Try again</button></p>
        : items.length === 0 ? <p className="empty">{list === "followers" ? "No followers yet." : "No accounts followed yet."}</p> : null}
    {next && <button type="button" className="text-button profile-connections-more" onClick={() => {
      setPrevious(items);
      setCursor(next);
    }}>Load more</button>}
  </>;
}

const notificationDetails = {
  follow: { Icon: UserPlus, action: "followed you" },
  like: { Icon: Heart, action: "liked your post" },
  reply: { Icon: MessageCircle, action: "replied to you" },
} as const;

export function SocialInbox({ inbox, error, now, opening, openActor, markAll, retry }: {
  inbox: NotificationInbox | null; error: string | null; now: number;
  opening: (item: SocialNotification) => void; openActor: (item: SocialNotification) => void; markAll: (id: number) => void; retry: () => void;
}) {
  const opened = useRef(false);
  const readOnOpen = useEffectEvent((through: number) => markAll(through));
  useEffect(() => {
    if (!inbox || opened.current) return;
    opened.current = true;
    if (inbox.unread && inbox.items[0]) readOnOpen(inbox.items[0].id);
  }, [inbox]);

  return <>
    {error && <p className="notice" role="status">Notifications couldn’t refresh. <button className="text-button" type="button" onClick={retry}>Try again</button></p>}
    {!inbox && !error && <LoadingMark label="Loading notifications"/>}
    {inbox && <>
      {inbox.unread > 0 && inbox.items[0] && <div className="inbox-actions">
        <button className="text-button" type="button" onClick={() => markAll(inbox.items[0].id)}>Mark all as read</button>
      </div>}
      {inbox.items.length === 0 ? <p className="empty">When someone follows you, likes your post, or replies, it’ll show up here.</p>
        : <ul className="social-inbox" aria-label="Recent activity">
          {inbox.items.map(item => {
            const { Icon, action } = notificationDetails[item.kind];
            const href = item.post ? "/?view=home&post=" + encodeURIComponent(item.post) : accountProfilePath(item.actor);
            return <li key={item.id} className="notification-row" data-kind={item.kind} data-unread={!item.read || undefined}>
              <Icon size={20} aria-hidden="true"/>
              <div>
                <div className="notification-meta">
                  <ProfileAvatarLink name={item.actor} imageId={item.actorAvatarId} open={() => openActor(item)}/>
                  {item.createdAt && <time dateTime={item.createdAt} title={clock(item.createdAt)}>{relativeTime(item.createdAt, now)}</time>}
                </div>
                <a href={href} className="notification-target" onClick={(event) => openLink(event, () => opening(item))}>
                  <p><strong>@{item.actor}</strong> {action}{!item.read && <span className="loading-announcement"> · Unread</span>}</p>
                  {item.excerpt && <p className="notification-preview">{item.excerpt}</p>}
                </a>
              </div>
            </li>;
          })}
        </ul>}
    </>}
  </>;
}
