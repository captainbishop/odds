import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { WebAuthnCredential } from "@simplewebauthn/server";
import type { Draft, Engagement, NotificationInbox, Post, ProfileActivity, ProfileConnectionList, ProfileConnections,
  SocialInteraction, SocialNotification, TraderProfile } from "./community.ts";
import type { AgentReply } from "./odds-agent.ts";
import { mentionsOdds } from "./odds-agent.ts";
import { emptyAccount } from "./account-model.ts";
import type { AccountState, OddsProfile } from "./account-model.ts";
import type { SocialVideo } from "./social-video-server.ts";

type Method = "solana" | "passkey" | "privy";
export type Challenge = { method: Exclude<Method, "privy"> | "register"; value: string; account: string | null; registration?: string; address?: string };
type Login = { account: string; data: string | null };
type PostRow = { id: string; draft: string; created: string; author: string; answer: string | null; likes: number; liked: number; replies: number;
  avatarId: string | null; imageId: string | null; videoId: string | null };
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
export const accountToken = () => randomBytes(32).toString("base64url");
export const challengeSeconds = 300;
export const sessionSeconds = 30 * 24 * 60 * 60;
const pendingHandlePrefix = "_pending_";
const videoStorageLimit = 128 * 1024 * 1024;
const replyPost = "(json_extract(p.draft, '$.replyTo') IS NOT NULL OR json_extract(p.draft, '$.story.url') IS NOT NULL)";
const sharedFill = "(json_extract(p.draft, '$.fill') IS NOT NULL OR json_extract(p.draft, '$.body') GLOB '*#fill=oddsfill1.[dl].[kp].*')";
const postType = "json_extract(p.draft, '$.type')";
const activePost = (alias: string) => `json_extract(${alias}.draft, '$.deleted') IS NOT 1`;
const threadPost = `(${activePost("p")} OR EXISTS (
  WITH RECURSIVE branches(id, draft) AS (
    SELECT id, draft FROM posts WHERE json_extract(draft, '$.replyTo') = p.id
    UNION ALL
    SELECT c.id, c.draft FROM branches b JOIN posts c ON json_extract(c.draft, '$.replyTo') = b.id
    WHERE NOT (${activePost("b")})
  ) SELECT 1 FROM branches b WHERE ${activePost("b")}
))`;
const profileFilter: Record<ProfileActivity, string> = {
  posts: `NOT ${replyPost} AND ${postType} = 'Post' AND NOT ${sharedFill}`,
  replies: replyPost,
  theses: `NOT ${replyPost} AND ${postType} = 'Forecast'`,
  bets: `NOT ${replyPost} AND (${postType} = 'Bet' OR (${postType} = 'Post' AND ${sharedFill}))`,
};
const followerRows = `FROM follows f JOIN profiles p ON p.id = f.account
  WHERE f.source = '@' || ? AND f.account <> ? AND p.handle NOT GLOB '${pendingHandlePrefix}*'`;
const followingRows = `FROM follows f LEFT JOIN profiles p ON f.source GLOB '@*' AND p.handle = substr(f.source, 2)
    AND p.handle NOT GLOB '${pendingHandlePrefix}*'
  WHERE f.account = ? AND (p.id <> f.account OR (? = 1 AND f.source NOT GLOB '@*'))`;
const profileAvatar = "(SELECT id FROM social_images WHERE owner = p.id AND post IS NULL) AS avatarId";
const connectionsPageSize = 30;

export class AccountStore {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, handle TEXT UNIQUE COLLATE NOCASE NOT NULL);
      CREATE TABLE IF NOT EXISTS credentials (
        method TEXT NOT NULL, key TEXT NOT NULL, account TEXT NOT NULL REFERENCES profiles(id), data TEXT,
        PRIMARY KEY (method, key)
      );
      CREATE INDEX IF NOT EXISTS credentials_privy_wallet ON credentials(data) WHERE method = 'privy' AND data IS NOT NULL;
      CREATE TABLE IF NOT EXISTS account_sessions (
        token TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES profiles(id), expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session_wallets (
        token TEXT PRIMARY KEY REFERENCES account_sessions(token) ON DELETE CASCADE, wallet TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS challenges (token TEXT PRIMARY KEY, payload TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS posts (
        id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES profiles(id), draft TEXT NOT NULL, created TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS posts_by_account ON posts(account, created DESC);
      CREATE INDEX IF NOT EXISTS posts_reply_target ON posts(json_extract(draft, '$.replyTo'));
      CREATE INDEX IF NOT EXISTS posts_story_target ON posts(json_extract(draft, '$.story.url'));
      CREATE TABLE IF NOT EXISTS post_likes (
        post TEXT NOT NULL REFERENCES posts(id), account TEXT NOT NULL REFERENCES profiles(id), PRIMARY KEY (post, account)
      );
      CREATE TABLE IF NOT EXISTS social_images (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES profiles(id),
        post TEXT UNIQUE REFERENCES posts(id), bytes BLOB NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS social_avatar_owner ON social_images(owner) WHERE post IS NULL;
      CREATE TABLE IF NOT EXISTS social_videos (
        post TEXT PRIMARY KEY REFERENCES posts(id), bytes BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS story_likes (
        story TEXT NOT NULL, account TEXT NOT NULL REFERENCES profiles(id), PRIMARY KEY (story, account)
      );
      CREATE TABLE IF NOT EXISTS post_answers (
        post TEXT PRIMARY KEY REFERENCES posts(id), reply TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS follows (
        account TEXT NOT NULL REFERENCES profiles(id), source TEXT NOT NULL, PRIMARY KEY (account, source)
      );
      CREATE INDEX IF NOT EXISTS follows_by_source ON follows(source);
      CREATE TABLE IF NOT EXISTS social_notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        recipient TEXT NOT NULL REFERENCES profiles(id),
        actor TEXT NOT NULL REFERENCES profiles(id),
        kind TEXT NOT NULL CHECK(kind IN ('follow','like','reply')),
        post TEXT NOT NULL DEFAULT '',
        created TEXT,
        read INTEGER NOT NULL DEFAULT 0,
        UNIQUE(recipient, actor, kind, post)
      );
      CREATE INDEX IF NOT EXISTS notifications_by_recipient ON social_notifications(recipient, id DESC);
      CREATE INDEX IF NOT EXISTS unread_by_recipient ON social_notifications(recipient, id) WHERE read = 0;
      CREATE TABLE IF NOT EXISTS account_migrations (name TEXT PRIMARY KEY);

      CREATE TRIGGER IF NOT EXISTS alert_follow AFTER INSERT ON follows BEGIN
        INSERT OR IGNORE INTO social_notifications(recipient, actor, kind, created)
        SELECT p.id, NEW.account, 'follow', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM profiles p
        WHERE '@' || p.handle = NEW.source AND p.id <> NEW.account;
      END;
      CREATE TRIGGER IF NOT EXISTS clear_follow_alert AFTER DELETE ON follows BEGIN
        DELETE FROM social_notifications WHERE actor = OLD.account AND kind = 'follow' AND post = ''
        AND recipient = (SELECT id FROM profiles WHERE '@' || handle = OLD.source);
      END;
      CREATE TRIGGER IF NOT EXISTS alert_like AFTER INSERT ON post_likes BEGIN
        INSERT OR IGNORE INTO social_notifications(recipient, actor, kind, post, created)
        SELECT p.account, NEW.account, 'like', p.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM posts p
        WHERE p.id = NEW.post AND p.account <> NEW.account;
      END;
      CREATE TRIGGER IF NOT EXISTS clear_like_alert AFTER DELETE ON post_likes BEGIN
        DELETE FROM social_notifications WHERE actor = OLD.account AND kind = 'like' AND post = OLD.post
        AND recipient = (SELECT account FROM posts WHERE id = OLD.post);
      END;
      CREATE TRIGGER IF NOT EXISTS alert_reply AFTER INSERT ON posts WHEN json_extract(NEW.draft, '$.replyTo') IS NOT NULL BEGIN
        INSERT OR IGNORE INTO social_notifications(recipient, actor, kind, post, created)
        SELECT p.account, NEW.account, 'reply', NEW.id, NEW.created FROM posts p
        WHERE p.id = json_extract(NEW.draft, '$.replyTo') AND p.account <> NEW.account;
      END;
    `);
    if (!this.db.prepare("SELECT 1 FROM account_migrations WHERE name = 'social-inbox'").get()) this.importNotifications();
  }

  close() { this.db.close(); }

  private importNotifications() {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec(`
        INSERT OR IGNORE INTO social_notifications(recipient, actor, kind, read)
        SELECT p.id, f.account, 'follow', 1 FROM follows f JOIN profiles p ON f.source = '@' || p.handle
        WHERE p.id <> f.account;
        INSERT OR IGNORE INTO social_notifications(recipient, actor, kind, post, read)
        SELECT p.account, l.account, 'like', p.id, 1 FROM post_likes l JOIN posts p ON p.id = l.post
        WHERE p.account <> l.account;
        INSERT OR IGNORE INTO social_notifications(recipient, actor, kind, post, created, read)
        SELECT p.account, r.account, 'reply', r.id, r.created, 1 FROM posts r JOIN posts p ON p.id = json_extract(r.draft, '$.replyTo')
        WHERE p.account <> r.account ORDER BY r.created, r.id;
        INSERT OR IGNORE INTO account_migrations VALUES ('social-inbox');
        COMMIT;
      `);
    } finally {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
    }
  }

  challenge(token: string, challenge: Challenge, now: number) {
    this.db.prepare("DELETE FROM challenges WHERE expires <= ?").run(now);
    this.db.prepare("INSERT INTO challenges VALUES (?, ?, ?)").run(hash(token), JSON.stringify(challenge), now + challengeSeconds * 1000);
  }

  takeChallenge(token: string, now: number): Challenge | null {
    const row = this.db.prepare("DELETE FROM challenges WHERE token = ? AND expires > ? RETURNING payload").get(hash(token), now);
    return row ? JSON.parse(String(row.payload)) as Challenge : null;
  }

  credential(method: Method, key: string) {
    return this.db.prepare("SELECT account, data FROM credentials WHERE method = ? AND key = ?").get(method, key) as Login | undefined;
  }

  passkey(key: string) {
    const login = this.credential("passkey", key);
    if (!login?.data) return null;
    const { publicKey, ...rest } = JSON.parse(login.data) as Omit<WebAuthnCredential, "publicKey"> & { publicKey: string };
    return { account: login.account, credential: { ...rest, publicKey: Buffer.from(publicKey, "base64url") } };
  }

  private walletOwners(addresses: Iterable<string>) {
    const accounts = new Set<string>();
    const read = this.db.prepare(`SELECT account FROM credentials WHERE method = 'solana' AND key = ?
      UNION SELECT account FROM credentials WHERE method = 'privy' AND data = ?`);
    for (const address of addresses) for (const { account } of read.all(address, address)) accounts.add(String(account));
    return accounts;
  }

  startSession(method: Method, key: string, token: string, now: number, options: {
    current: string | null; registration?: string; credential?: WebAuthnCredential; previousCounter?: number; replace?: string; privyWallet?: string;
    privyLinkedWallets?: ReadonlySet<string>;
  }) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (options.current && (!options.replace || this.session(options.replace, Date.now()) !== options.current)) return null;
      const existing = this.credential(method, key);
      if (existing && options.current && existing.account !== options.current) return null;
      const privyWallet = method === "privy" ? options.privyWallet : undefined;
      if (privyWallet && existing?.data && existing.data !== privyWallet) return null;
      if (method === "passkey" && existing && options.previousCounter === undefined) return null;
      let id = existing?.account ?? options.current;
      const pending = existing && !options.current && method !== "passkey" && this.needsHandle(existing.account);
      let addresses: Iterable<string> = [];
      if (method === "solana" && (!existing || pending)) addresses = [key];
      if (method === "privy") {
        if (!id || pending) addresses = options.privyLinkedWallets ?? [];
        else if (privyWallet && !existing?.data) addresses = [privyWallet];
      }
      const owners = this.walletOwners(addresses);
      if (id) owners.delete(id);
      if (owners.size > 1) return null;
      const matched = owners.values().next().value;
      if (id && matched) {
        if (!pending || this.needsHandle(matched) || this.db.prepare("SELECT count(*) AS total FROM credentials WHERE account = ?").get(id)?.total !== 1) return null;
        this.db.prepare("UPDATE credentials SET account = ? WHERE method = ? AND key = ?").run(matched, method, key);
        this.db.prepare("DELETE FROM account_sessions WHERE account = ?").run(id);
      }
      id = matched ?? id;
      if (!id) {
        if (!options.registration) return null;
        id = options.registration;
        this.db.prepare("INSERT INTO profiles VALUES (?, ?)").run(id, pendingHandlePrefix + id);
      }
      if (options.credential) {
        const { publicKey, ...details } = options.credential;
        const data = JSON.stringify({ ...details, publicKey: Buffer.from(publicKey).toString("base64url") });
        if (existing) {
          if (this.passkey(key)?.credential.counter !== options.previousCounter) return null;
          this.db.prepare("UPDATE credentials SET data = ? WHERE method = ? AND key = ?").run(data, method, key);
        } else this.db.prepare("INSERT INTO credentials VALUES (?, ?, ?, ?)").run(method, key, id, data);
      } else if (!existing) this.db.prepare("INSERT INTO credentials VALUES (?, ?, ?, ?)").run(method, key, id, privyWallet ?? null);
      else if (privyWallet && !existing.data) this.db.prepare("UPDATE credentials SET data = ? WHERE method = 'privy' AND key = ?").run(privyWallet, key);
      const wallet = method === "solana" ? key : method === "privy" ? privyWallet ?? existing?.data :
        options.replace && options.current ? this.sessionWallet(options.current, options.replace)?.address : null;
      if (options.replace) this.endSession(options.replace);
      this.db.prepare("DELETE FROM account_sessions WHERE expires <= ?").run(now);
      this.db.prepare("INSERT INTO account_sessions VALUES (?, ?, ?)").run(hash(token), id, now + sessionSeconds * 1000);
      if (wallet) this.db.prepare("INSERT INTO session_wallets VALUES (?, ?)").run(hash(token), wallet);
      this.db.exec("COMMIT");
      return id;
    } finally {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
    }
  }

  session(token: string, now: number) {
    const row = this.db.prepare("SELECT account FROM account_sessions WHERE token = ? AND expires > ?").get(hash(token), now);
    return row ? String(row.account) : null;
  }

  endSession(token: string) { this.db.prepare("DELETE FROM account_sessions WHERE token = ?").run(hash(token)); }

  private posts(where: string, bindings: string[], viewer: string | null, limit = 80, includeDeleted = false): Post[] {
    const rows = this.db.prepare(`SELECT p.id, p.draft, p.created, u.handle as author, a.reply as answer,
      avatar.id AS avatarId, photo.id AS imageId, video.post AS videoId,
      (SELECT count(*) FROM post_likes WHERE post = p.id) AS likes,
      EXISTS(SELECT 1 FROM post_likes WHERE post = p.id AND account = ?) AS liked,
      (SELECT count(*) FROM posts r WHERE json_extract(r.draft, '$.replyTo') = p.id AND ${activePost("r")}) AS replies
      FROM posts p JOIN profiles u ON u.id = p.account LEFT JOIN post_answers a ON a.post = p.id
      LEFT JOIN social_images avatar ON avatar.owner = u.id AND avatar.post IS NULL
      LEFT JOIN social_images photo ON photo.post = p.id
      LEFT JOIN social_videos video ON video.post = p.id
      WHERE (${where}) ${includeDeleted ? "" : `AND ${activePost("p")}`} ORDER BY p.created DESC, p.id DESC LIMIT ?`)
      .all(viewer, ...bindings, limit) as PostRow[];
    return rows.map(({ id, draft, created, author, answer, likes, liked, replies, avatarId, imageId, videoId }) => {
      const content = JSON.parse(draft) as Draft & { deleted?: true };
      if (content.deleted) return { type: "Post", body: "", deleted: true, replyTo: content.replyTo,
        deletedFromStory: content.story?.url, id, createdAt: created, replies };
      return { ...content, id, createdAt: created, author, likes, liked: Boolean(liked), replies,
        ...(avatarId ? { authorAvatarId: avatarId } : {}), ...(videoId ? { videoId } : imageId ? { imageId } : {}),
        ...(answer ? { agent: JSON.parse(answer) as AgentReply } : {}) };
    });
  }

  timeline(viewer: string | null, thread?: string, story?: string) {
    if (thread) {
      const root = this.posts("p.id = ?", [thread], viewer, 1, true)[0];
      const replies = this.posts(`json_extract(p.draft, '$.replyTo') = ? AND ${threadPost}`, [thread], viewer, 80, true);
      return root ? [root, ...replies] : [];
    }
    if (story) return this.posts(`json_extract(p.draft, '$.story.url') = ? AND json_extract(p.draft, '$.replyTo') IS NULL AND ${threadPost}`,
      [story], viewer, 80, true);
    return this.posts("json_extract(p.draft, '$.replyTo') IS NULL AND json_extract(p.draft, '$.story') IS NULL", [], viewer);
  }

  ownPost(id: string, account: string) {
    return this.posts("p.id = ? AND p.account = ?", [id, account], account, 1)[0];
  }

  findPost(id: string) { return this.posts("p.id = ?", [id], null, 1)[0]; }

  hasPost(id: string) { return Boolean(this.db.prepare("SELECT 1 FROM posts WHERE id = ?").get(id)); }

  publicAgentHistory(post: Post, account: string) {
    const scope = post.replyTo ? "p.id = ? OR json_extract(p.draft, '$.replyTo') = ?" : post.story
      ? "json_extract(p.draft, '$.story.url') = ? AND json_extract(p.draft, '$.replyTo') IS NULL" : null;
    if (!scope) return [];
    const keys = post.replyTo ? [post.replyTo, post.replyTo] : [post.story!.url];
    return this.posts(`p.account = ? AND p.rowid < (SELECT rowid FROM posts WHERE id = ?) AND (${scope})
      AND instr(lower(json_extract(p.draft, '$.body')), '@odds') > 0`, [account, post.id, ...keys], account, 12)
      .filter(({ body }) => mentionsOdds(body)).slice(0, 3).reverse();
  }

  deleteOwnedPost(id: string, account: string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const post = this.ownPost(id, account);
      if (!post) return null;
      this.db.prepare("DELETE FROM post_answers WHERE post = ?").run(id);
      this.db.prepare("DELETE FROM post_likes WHERE post = ?").run(id);
      this.db.prepare("DELETE FROM social_images WHERE post = ?").run(id);
      this.db.prepare("DELETE FROM social_videos WHERE post = ?").run(id);
      this.db.prepare("DELETE FROM social_notifications WHERE post = ?").run(id);
      // Reserve the permalink and leave other authors' replies in their conversation.
      const marker = { type: "Post", body: "", deleted: true, replyTo: post.replyTo, story: post.story && { url: post.story.url } };
      this.db.prepare("UPDATE posts SET draft = ? WHERE id = ? AND account = ?").run(JSON.stringify(marker), id, account);
      this.db.exec("COMMIT");
      return { story: post.story?.url, replyTo: post.replyTo };
    } finally {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
    }
  }

  like(id: string, account: string, wanted: boolean) {
    if (wanted) this.db.prepare(`INSERT OR IGNORE INTO post_likes SELECT p.id, ? FROM posts p
      WHERE p.id = ? AND ${activePost("p")}`).run(account, id);
    else this.db.prepare("DELETE FROM post_likes WHERE post = ? AND account = ?").run(id, account);
  }

  likeStory(story: string, account: string, wanted: boolean) {
    if (wanted) this.db.prepare("INSERT OR IGNORE INTO story_likes VALUES (?, ?)").run(story, account);
    else this.db.prepare("DELETE FROM story_likes WHERE story = ? AND account = ?").run(story, account);
  }

  storyEngagement(stories: string[], viewer: string | null): Engagement[] {
    const read = this.db.prepare(`SELECT
      (SELECT count(*) FROM story_likes WHERE story = ?) AS likes,
      EXISTS(SELECT 1 FROM story_likes WHERE story = ? AND account = ?) AS liked,
      (SELECT count(*) FROM posts p WHERE json_extract(draft, '$.story.url') = ? AND json_extract(draft, '$.replyTo') IS NULL
        AND ${activePost("p")}) AS replies`);
    return stories.map((key) => {
      const row = read.get(key, key, viewer, key)!;
      return { key, likes: Number(row.likes), replies: Number(row.replies), liked: Boolean(row.liked) };
    });
  }

  postInteraction(id: string, viewer: string): SocialInteraction | undefined {
    const post = this.posts("p.id = ?", [id], viewer, 1)[0];
    return post && { kind: "post", key: id, likes: post.likes ?? 0, replies: post.replies ?? 0, liked: Boolean(post.liked) };
  }

  answer(id: string, reply: AgentReply, account: string, sources: string[]) {
    return this.db.prepare(`INSERT INTO post_answers SELECT p.id, ? FROM posts p WHERE p.id = ? AND p.account = ? AND ${activePost("p")}
      AND NOT EXISTS (
        SELECT 1 FROM json_each(?) s WHERE NOT EXISTS (SELECT 1 FROM posts original WHERE original.id = s.value AND ${activePost("original")})
      ) ON CONFLICT(post) DO UPDATE SET reply = excluded.reply`).run(JSON.stringify(reply), id, account, JSON.stringify(sources)).changes > 0;
  }

  private findPublicProfile(handle: string) {
    const profile = this.db.prepare("SELECT id, handle FROM profiles WHERE handle = ?").get(handle) as OddsProfile | undefined;
    return profile && !profile.handle.startsWith(pendingHandlePrefix) ? profile : null;
  }

  publicProfile(handle: string, viewer: string | null, activity?: ProfileActivity): TraderProfile | null {
    const profile = this.findPublicProfile(handle);
    if (!profile) return null;
    const totals = this.db.prepare(`SELECT
      (SELECT count(*) ${followerRows}) AS followers,
      (SELECT count(*) ${followingRows}) AS following`)
      .get(profile.handle, profile.id, profile.id, Number(profile.id === viewer))!;
    const avatarId = this.avatar(profile.id);
    return { handle: profile.handle, ...(avatarId ? { avatarId } : {}), followers: Number(totals.followers), following: Number(totals.following),
      posts: this.posts(`p.account = ? AND (${activity ? profileFilter[activity] : "NOT " + replyPost})`, [profile.id], viewer) };
  }

  profileConnections(handle: string, viewer: string | null, list: ProfileConnectionList, after: string): ProfileConnections | null {
    const profile = this.findPublicProfile(handle);
    if (!profile) return null;
    const limit = connectionsPageSize + 1;
    const rows = list === "followers"
      ? this.db.prepare(`SELECT '@' || p.handle AS source, ${profileAvatar} ${followerRows}
          AND p.handle > ? ORDER BY p.handle LIMIT ?`).all(profile.handle, profile.id, after.slice(1), limit)
      : this.db.prepare(`SELECT f.source, ${profileAvatar} ${followingRows}
          AND f.source > ? ORDER BY f.source LIMIT ?`).all(profile.id, Number(profile.id === viewer), after, limit);
    const items = rows.slice(0, connectionsPageSize).map(({ source, avatarId }) => ({ source: String(source),
      ...(typeof avatarId === "string" ? { avatarId } : {}) }));
    return { items, next: rows.length > connectionsPageSize ? items.at(-1)!.source : null };
  }

  notifications(account: string): NotificationInbox {
    const { total } = this.db.prepare("SELECT count(*) AS total FROM social_notifications WHERE recipient = ? AND read = 0").get(account)!;
    const rows = this.db.prepare(`SELECT n.id, n.kind, p.handle AS actor, n.post, n.created, n.read, ${profileAvatar},
      json_extract(t.draft, '$.body') AS body, json_extract(t.draft, '$.market.title') AS market
      FROM social_notifications n JOIN profiles p ON p.id = n.actor LEFT JOIN posts t ON t.id = n.post
      WHERE n.recipient = ? ORDER BY n.id DESC LIMIT 50`).all(account);
    return { viewer: account, unread: Number(total), items: rows.map((row) => {
      const note = typeof row.body === "string" ? row.body.replace(/https?:\/\/[^\s]+#fill=oddsfill1\.[^\s]+/g, "").trim() : "";
      const excerpt = note || (typeof row.market === "string" ? row.market : "");
      return { id: Number(row.id), kind: row.kind as SocialNotification["kind"], actor: String(row.actor),
        ...(typeof row.avatarId === "string" ? { actorAvatarId: row.avatarId } : {}),
        post: row.post ? String(row.post) : null, excerpt: excerpt ? excerpt.slice(0, 165) : undefined,
        createdAt: row.created ? String(row.created) : null, read: Boolean(row.read) };
    }) };
  }

  readNotifications(account: string, id: number, through: boolean) {
    this.db.prepare(`UPDATE social_notifications SET read = 1 WHERE recipient = ? AND read = 0 AND id ${through ? "<=" : "="} ?`)
      .run(account, id);
  }

  searchTraders(prefix: string) {
    const rows = this.db.prepare(`SELECT p.handle, avatar.id AS avatarId FROM profiles p
      LEFT JOIN social_images avatar ON avatar.owner = p.id AND avatar.post IS NULL
      WHERE p.handle LIKE ? ESCAPE '!' ORDER BY p.handle LIMIT 8`).all(prefix.replaceAll("_", "!_") + "%");
    return rows.map(({ handle, avatarId }) => ({ handle: String(handle), ...(typeof avatarId === "string" ? { avatarId } : {}) }));
  }

  private sessionWallet(account: string, token?: string) {
    const row = this.db.prepare(`WITH wallets(address, provider, recent) AS (
      SELECT key, 'external', rowid FROM credentials WHERE account = ? AND method = 'solana'
      UNION ALL
      SELECT data, 'privy', rowid FROM credentials WHERE account = ? AND method = 'privy' AND data IS NOT NULL
    ) SELECT address, provider FROM wallets LEFT JOIN session_wallets w ON w.token = ? AND w.wallet = address
      ORDER BY w.wallet IS NULL, provider = 'privy', recent DESC LIMIT 1`).get(account, account, token ? hash(token) : null);
    return typeof row?.address === "string" ? { address: row.address, privy: row.provider === "privy" } : undefined;
  }

  needsHandle(account: string) {
    const profile = this.db.prepare("SELECT handle FROM profiles WHERE id = ?").get(account);
    return typeof profile?.handle === "string" && profile.handle.startsWith(pendingHandlePrefix);
  }

  bindPrivyWallet(account: string, subject: string, address: string, token: string) {
    return this.db.prepare(`UPDATE credentials SET data = ? WHERE method = 'privy' AND account = ? AND key = ?
      AND (data IS NULL OR data = ?) AND EXISTS
        (SELECT 1 FROM account_sessions WHERE token = ? AND account = ? AND expires > ?)
      AND (data IS NOT NULL OR NOT EXISTS (SELECT 1 FROM credentials c WHERE c.account <> ? AND
        ((c.method = 'solana' AND c.key = ?) OR (c.method = 'privy' AND c.data = ?))))`)
      .run(address, account, subject, address, hash(token), account, Date.now(), account, address, address).changes > 0;
  }

  state(account: string | null, token?: string): AccountState {
    const profile = account && this.db.prepare("SELECT id, handle FROM profiles WHERE id = ?").get(account) as OddsProfile | undefined;
    if (!profile) return emptyAccount;
    const wallet = this.sessionWallet(profile.id, token);
    const walletSetup = !wallet && this.db.prepare("SELECT 1 FROM credentials WHERE account = ? AND method = 'privy'").get(profile.id)
      ? { privyWalletPending: true as const } : {};
    if (profile.handle.startsWith(pendingHandlePrefix)) return { ...emptyAccount, ...walletSetup, onboarding: { id: profile.id } };
    const rows = this.db.prepare("SELECT source FROM follows WHERE account = ? ORDER BY source").all(profile.id);
    const avatarId = this.avatar(profile.id);
    return { profile: { ...profile, ...(avatarId ? { avatarId } : {}) }, posts: this.posts("p.account = ?", [profile.id], profile.id, 200), following: rows.map(({ source }) => String(source)),
      ...walletSetup, ...(wallet ? { wallet: wallet.address, ...(wallet.privy ? { walletProvider: "privy" as const } : {}) } : {}) };
  }

  setHandle(account: string, handle: string, onboarding: boolean) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const previous = this.db.prepare("SELECT handle FROM profiles WHERE id = ?").get(account)?.handle;
      const saved = this.db.prepare(`UPDATE profiles SET handle = ? WHERE id = ?
        AND (? = 0 OR substr(handle, 1, ?) = ? OR handle = ?)
        AND NOT EXISTS (SELECT 1 FROM profiles WHERE handle = ? AND id != ?)`)
        .run(handle, account, Number(onboarding), pendingHandlePrefix.length, pendingHandlePrefix, handle, handle, account).changes > 0;
      if (saved && typeof previous === "string" && previous !== handle && !previous.startsWith(pendingHandlePrefix)) {
        this.db.prepare("UPDATE OR IGNORE follows SET source = ? WHERE source = ?").run("@" + handle, "@" + previous);
        this.db.prepare("DELETE FROM follows WHERE source = ?").run("@" + previous);
      }
      this.db.exec("COMMIT");
      return saved;
    } finally {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
    }
  }

  private avatar(account: string) {
    const photo = this.db.prepare("SELECT id FROM social_images WHERE owner = ? AND post IS NULL").get(account);
    return typeof photo?.id === "string" ? photo.id : undefined;
  }

  saveAvatar(account: string, id: string, bytes: Uint8Array | null) {
    if (bytes === null) this.db.prepare("DELETE FROM social_images WHERE owner = ? AND post IS NULL").run(account);
    else this.db.prepare(`INSERT INTO social_images (id, owner, bytes) VALUES (?, ?, ?)
      ON CONFLICT(owner) WHERE post IS NULL DO UPDATE SET id = excluded.id, bytes = excluded.bytes`).run(id, account, bytes);
  }

  socialImage(id: string) {
    const row = this.db.prepare("SELECT bytes FROM social_images WHERE id = ?").get(id);
    return row?.bytes instanceof Uint8Array ? Uint8Array.from(row.bytes) : null;
  }

  videoSize(id: string) {
    return Number(this.db.prepare("SELECT length(bytes) AS size FROM social_videos WHERE post = ?").get(id)?.size ?? 0);
  }

  videoBytes(id: string, start: number, length: number) {
    return this.db.prepare("SELECT substr(bytes, ?, ?) AS bytes FROM social_videos WHERE post = ?")
      .get(start + 1, length, id)?.bytes as Uint8Array | undefined;
  }

  publish(account: string, post: Post, image?: Uint8Array, video?: SocialVideo) {
    const { id, createdAt, ...draft } = post;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (post.replyTo && !this.db.prepare(`SELECT 1 FROM posts p WHERE p.id = ? AND ${activePost("p")}`).get(post.replyTo)) return "missing-parent";
      const saved = this.db.prepare("INSERT INTO posts VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING")
        .run(id, account, JSON.stringify(draft), createdAt).changes > 0;
      if (!saved) return "duplicate";
      if (video) {
        const { used } = this.db.prepare(`SELECT coalesce(sum(length(v.bytes) + length(i.bytes)), 0) AS used
          FROM social_videos v JOIN social_images i ON i.post = v.post`).get()!;
        if (Number(used) + video.bytes.length + video.poster.length > videoStorageLimit) return "video-storage-full";
        this.db.prepare("INSERT INTO social_videos VALUES (?, ?)").run(id, video.bytes);
      }
      const photo = video?.poster ?? image;
      if (photo) this.db.prepare("INSERT INTO social_images VALUES (?, ?, ?, ?)").run(id, account, id, photo);
      this.db.exec("COMMIT");
      return "saved";
    } finally {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
    }
  }

  follow(account: string, source: string, wanted: boolean) {
    if (source.startsWith("@")) {
      const profile = this.db.prepare("SELECT id, handle FROM profiles WHERE handle = ?").get(source.slice(1));
      if (typeof profile?.handle !== "string" || profile.handle.startsWith(pendingHandlePrefix) || profile.id === account) {
        if (wanted) return false;
      } else source = "@" + profile.handle;
    }
    if (wanted) this.db.prepare("INSERT OR IGNORE INTO follows VALUES (?, ?)").run(account, source);
    else this.db.prepare("DELETE FROM follows WHERE account = ? AND source = ?").run(account, source);
    return true;
  }
}
