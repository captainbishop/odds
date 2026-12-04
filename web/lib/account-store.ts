import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { WebAuthnCredential } from "@simplewebauthn/server";
import type { Draft, Engagement, Post, SocialInteraction } from "./community.ts";
import type { AgentReply } from "./odds-agent.ts";
import { emptyAccount } from "./account-model.ts";
import type { AccountState, OddsProfile } from "./account-model.ts";

type Method = "solana" | "passkey" | "privy";
export type Challenge = { method: Exclude<Method, "privy"> | "register"; value: string; account: string | null; registration?: string; address?: string };
type Login = { account: string; data: string | null };
type PostRow = { id: string; draft: string; created: string; author: string; answer: string | null; likes: number; liked: number; replies: number };
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
export const accountToken = () => randomBytes(32).toString("base64url");
export const challengeSeconds = 300;
export const sessionSeconds = 30 * 24 * 60 * 60;
const pendingHandlePrefix = "_pending_";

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
      CREATE TABLE IF NOT EXISTS story_likes (
        story TEXT NOT NULL, account TEXT NOT NULL REFERENCES profiles(id), PRIMARY KEY (story, account)
      );
      CREATE TABLE IF NOT EXISTS post_answers (
        post TEXT PRIMARY KEY REFERENCES posts(id), reply TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS follows (
        account TEXT NOT NULL REFERENCES profiles(id), source TEXT NOT NULL, PRIMARY KEY (account, source)
      );
    `);
  }

  close() { this.db.close(); }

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

  startSession(method: Method, key: string, token: string, now: number, options: {
    current: string | null; registration?: string; credential?: WebAuthnCredential; previousCounter?: number; replace?: string; privyWallet?: string;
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

  private posts(where: string, bindings: string[], viewer: string | null, limit = 80): Post[] {
    const rows = this.db.prepare(`SELECT p.id, p.draft, p.created, u.handle as author, a.reply as answer,
      (SELECT count(*) FROM post_likes WHERE post = p.id) AS likes,
      EXISTS(SELECT 1 FROM post_likes WHERE post = p.id AND account = ?) AS liked,
      (SELECT count(*) FROM posts r WHERE json_extract(r.draft, '$.replyTo') = p.id) AS replies
      FROM posts p JOIN profiles u ON u.id = p.account LEFT JOIN post_answers a ON a.post = p.id
      WHERE ${where} ORDER BY p.created DESC, p.id DESC LIMIT ?`).all(viewer, ...bindings, limit) as PostRow[];
    return rows.map(({ id, draft, created, author, answer, likes, liked, replies }) => ({
      ...JSON.parse(draft) as Draft, id, createdAt: created, author, likes, liked: Boolean(liked), replies,
      ...(answer ? { agent: JSON.parse(answer) as AgentReply } : {}),
    }));
  }

  timeline(viewer: string | null, thread?: string, story?: string) {
    if (thread) {
      const root = this.posts("p.id = ?", [thread], viewer, 1)[0];
      const replies = this.posts("json_extract(p.draft, '$.replyTo') = ?", [thread], viewer);
      return root ? [root, ...replies] : [];
    }
    if (story) return this.posts("json_extract(p.draft, '$.story.url') = ? AND json_extract(p.draft, '$.replyTo') IS NULL", [story], viewer);
    return this.posts("json_extract(p.draft, '$.replyTo') IS NULL AND json_extract(p.draft, '$.story') IS NULL", [], viewer);
  }

  ownPost(id: string, account: string) {
    return this.posts("p.id = ? AND p.account = ?", [id, account], account, 1)[0];
  }

  findPost(id: string) { return this.posts("p.id = ?", [id], null, 1)[0]; }

  hasPost(id: string) { return Boolean(this.db.prepare("SELECT 1 FROM posts WHERE id = ?").get(id)); }

  like(id: string, account: string, wanted: boolean) {
    if (wanted) this.db.prepare("INSERT OR IGNORE INTO post_likes VALUES (?, ?)").run(id, account);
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
      (SELECT count(*) FROM posts WHERE json_extract(draft, '$.story.url') = ? AND json_extract(draft, '$.replyTo') IS NULL) AS replies`);
    return stories.map((key) => {
      const row = read.get(key, key, viewer, key)!;
      return { key, likes: Number(row.likes), replies: Number(row.replies), liked: Boolean(row.liked) };
    });
  }

  postInteraction(id: string, viewer: string): SocialInteraction | undefined {
    const post = this.posts("p.id = ?", [id], viewer, 1)[0];
    return post && { kind: "post", key: id, likes: post.likes ?? 0, replies: post.replies ?? 0, liked: Boolean(post.liked) };
  }

  answer(id: string, reply: AgentReply) {
    this.db.prepare("INSERT INTO post_answers VALUES (?, ?) ON CONFLICT(post) DO UPDATE SET reply = excluded.reply").run(id, JSON.stringify(reply));
  }

  publicProfile(handle: string, viewer: string | null = null) {
    const profile = this.db.prepare("SELECT id, handle FROM profiles WHERE handle = ?").get(handle) as OddsProfile | undefined;
    return profile && !profile.handle.startsWith(pendingHandlePrefix) ? { handle: profile.handle,
      posts: this.posts("p.account = ? AND json_extract(p.draft, '$.replyTo') IS NULL AND json_extract(p.draft, '$.story') IS NULL", [profile.id], viewer) } : null;
  }

  searchHandles(prefix: string) {
    return this.db.prepare("SELECT handle FROM profiles WHERE handle LIKE ? ESCAPE '!' ORDER BY handle LIMIT 8")
      .all(prefix.replaceAll("_", "!_") + "%").map(({ handle }) => String(handle));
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

  state(account: string | null, token?: string): AccountState {
    const profile = account && this.db.prepare("SELECT id, handle FROM profiles WHERE id = ?").get(account) as OddsProfile | undefined;
    if (!profile) return emptyAccount;
    if (profile.handle.startsWith(pendingHandlePrefix)) return { ...emptyAccount, onboarding: { id: profile.id } };
    const rows = this.db.prepare("SELECT source FROM follows WHERE account = ? ORDER BY source").all(profile.id);
    const wallet = this.sessionWallet(profile.id, token);
    return { profile, posts: this.posts("p.account = ?", [profile.id], profile.id, 200), following: rows.map(({ source }) => String(source)),
      ...(wallet ? { wallet: wallet.address, ...(wallet.privy ? { walletProvider: "privy" as const } : {}) } : {}) };
  }

  setHandle(account: string, handle: string, onboarding: boolean) {
    return this.db.prepare(`UPDATE profiles SET handle = ? WHERE id = ?
      AND (? = 0 OR substr(handle, 1, ?) = ? OR handle = ?)
      AND NOT EXISTS (SELECT 1 FROM profiles WHERE handle = ? AND id != ?)`)
      .run(handle, account, Number(onboarding), pendingHandlePrefix.length, pendingHandlePrefix, handle, handle, account).changes > 0;
  }

  publish(account: string, post: Post) {
    const { id, createdAt, ...draft } = post;
    return this.db.prepare("INSERT INTO posts VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING")
      .run(id, account, JSON.stringify(draft), createdAt).changes > 0;
  }

  follow(account: string, source: string, wanted: boolean) {
    if (wanted) this.db.prepare("INSERT OR IGNORE INTO follows VALUES (?, ?)").run(account, source);
    else this.db.prepare("DELETE FROM follows WHERE account = ? AND source = ?").run(account, source);
  }
}
