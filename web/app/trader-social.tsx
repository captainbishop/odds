"use client";

import { Camera, Heart, MessageCircle, UserPlus } from "lucide-react";
import { useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { accountProfilePath } from "../lib/account-model";
import { profileActivities } from "../lib/community";
import type { NotificationInbox, ProfileActivity, SocialNotification, TraderProfile } from "../lib/community";
import { Avatar } from "./community";
import { count, clock, relativeTime } from "./display";
import { LoadingMark } from "./loading-mark";
import { MediaPicker } from "./social-photo";

const labels: Record<ProfileActivity, string> = { posts: "Posts", replies: "Replies", theses: "Theses", bets: "Bets" };

export function TraderActivity({ profile, activity, select, own, followed, toggleFollow, following, openProfile, openPortfolio, openAccounts, saveAvatar, children }: {
  profile: Pick<TraderProfile, "handle" | "avatarId" | "followers" | "following">;
  activity: ProfileActivity; select: (activity: ProfileActivity) => void;
  own: boolean; followed: boolean; toggleFollow: () => void; following: string[]; openProfile: (source: string) => void;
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
        <span><strong>{count.format(profile.following)}</strong> Following</span>
        <span><strong>{count.format(profile.followers)}</strong> {profile.followers === 1 ? "Follower" : "Followers"}</span>
      </div>
      {own && <div className="profile-own-tools">
        {following.length > 0 && <details className="profile-following">
          <summary>Followed accounts and publishers</summary>
          <div>{following.map((source) => <button type="button" className="text-button" key={source} onClick={() => openProfile(source)}>{source}</button>)}</div>
        </details>}
        <button className="text-button" type="button" onClick={openAccounts}>Connected accounts</button>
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

const notificationDetails = {
  follow: { Icon: UserPlus, action: "followed you" },
  like: { Icon: Heart, action: "liked your post" },
  reply: { Icon: MessageCircle, action: "replied to you" },
} as const;

export function SocialInbox({ inbox, error, now, opening, markAll, retry }: {
  inbox: NotificationInbox | null; error: string | null; now: number;
  opening: (item: SocialNotification) => void; markAll: (id: number) => void; retry: () => void;
}) {
  function open(event: MouseEvent<HTMLAnchorElement>, item: SocialNotification) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    opening(item);
  }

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
            return <li key={item.id} data-unread={!item.read || undefined}>
              <a href={href} className="notification-row" data-kind={item.kind} onClick={event => open(event, item)}>
                <Icon size={20} aria-hidden="true"/>
                <div>
                  <div className="notification-meta"><Avatar name={item.actor}/>{item.createdAt && <time
                    dateTime={item.createdAt} title={clock(item.createdAt)}>{relativeTime(item.createdAt, now)}</time>}</div>
                  <p><strong>@{item.actor}</strong> {action}{!item.read && <span className="loading-announcement"> · Unread</span>}</p>
                  {item.excerpt && <p className="notification-preview">{item.excerpt}</p>}
                </div>
              </a>
            </li>;
          })}
        </ul>}
    </>}
  </>;
}
