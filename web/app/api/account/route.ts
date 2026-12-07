import { createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { isAbsolute } from "node:path";
import { getAddressEncoder, isAddress } from "@solana/kit";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { challengeCookie, sessionCookie } from "../../../lib/account-cookies.ts";
import { AccountStore, accountToken, challengeSeconds, sessionSeconds } from "../../../lib/account-store.ts";
import type { Challenge } from "../../../lib/account-store.ts";
import { handleSearchPrefix, normalizeHandle, validHandle } from "../../../lib/account-model.ts";
import { readProfileActivity, readProfileConnectionList, validateDraft } from "../../../lib/community.ts";
import type { Draft, MarketRef, SocialInteraction } from "../../../lib/community.ts";
import { mentionsOdds } from "../../../lib/odds-agent.ts";
import { agentBusyMessage, agentClientTimeout } from "../../../lib/agent-timing.ts";
import type { AgentReply } from "../../../lib/odds-agent.ts";
import { parseCopyToken } from "../../../lib/copy-fill.ts";
import { forwardPositionRequest, positionAccess, readBoundedText } from "../../../lib/position-access.ts";
import { mediaId, maxImageBytes, maxVideoBytes } from "../../../lib/social-media.ts";
import { normalizeSocialImage } from "../../../lib/social-image-server.ts";
import { prepareSocialVideo, videoRange } from "../../../lib/social-video-server.ts";
import { readPrivyWallets, privyVerification, verifyPrivyAccessToken } from "../../../lib/privy-auth.ts";

export const runtime = "nodejs";
const path = "/api/account";
const maxBody = 16_384;
const maxPhotoBody = Math.ceil(maxImageBytes / 3) * 4 + maxBody;
const maxMediaBody = Math.ceil(maxVideoBytes / 3) * 4 + maxBody;
const tokenPattern = /^[a-zA-Z0-9_-]{43}$/;
const postId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const headers = { "Cache-Control": "private, no-store" };
const json = (value: object, status = 200) => Response.json(value, { status, headers });
const error = (message: string, status = 400) => json({ error: message }, status);
type Input = Record<string, unknown>;

function configuration() {
  const database = process.env.ODDS_ACCOUNT_DB;
  const origin = URL.parse(process.env.ODDS_ACCOUNT_ORIGIN ?? process.env.ODDS_POSITION_ORIGIN ?? "");
  if (!database || !isAbsolute(database) || !origin || origin.href !== origin.origin + "/" ||
      (origin.protocol !== "https:" && !(origin.protocol === "http:" && origin.hostname === "localhost"))) return null;
  return { database, origin, secure: origin.protocol === "https:" };
}

const cookieName = (name: string, secure: boolean) => secure ? "__Host-" + name : name;

function token(request: Request, name: string) {
  const prefix = name + "=";
  const matches = request.headers.get("Cookie")?.split(";").map((part) => part.trim()).filter((part) => part.startsWith(prefix)) ?? [];
  const value = matches.length === 1 ? matches[0].slice(prefix.length) : "";
  return tokenPattern.test(value) ? value : "";
}

function cookie(response: Response, name: string, value: string, seconds: number, secure: boolean) {
  response.headers.append("Set-Cookie", cookieName(name, secure) + "=" + value +
    "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + seconds + (secure ? "; Secure" : ""));
  return response;
}

function text(value: unknown, max: number) {
  return typeof value === "string" && value.trim().length <= max ? value.trim() : "";
}

function market(value: unknown): MarketRef | undefined {
  const raw = value as Input | null;
  if (!raw || (raw.venue !== "Kalshi" && raw.venue !== "Polymarket")) return;
  const id = text(raw.id, 160), title = text(raw.title, 250), outcome = text(raw.outcome, 120);
  if (id && /^[a-zA-Z0-9_.:-]+$/.test(id) && title && outcome) return { venue: raw.venue, id, title, outcome };
}

function storyLink(value: unknown) {
  const url = URL.parse(text(value, 2048));
  return url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
}

function postDraft(value: unknown, hasMedia: boolean): Draft | null {
  const input = value as Input | null;
  if (!input || (input.type !== "Post" && input.type !== "Forecast" && input.type !== "Bet")) return null;
  if (typeof input.body !== "string" || input.body.length > 500) return null;
  const draft: Draft = { type: input.type, body: input.body.trim(), market: market(input.market) };
  if (input.replyTo) {
    const id = text(input.replyTo, 36);
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    draft.replyTo = id;
  }
  if (input.story) {
    const raw = input.story as Input;
    const url = storyLink(raw.url), title = text(raw.title, 350), source = text(raw.source, 80);
    const publishedAt = text(raw.publishedAt, 80);
    if (!url || !title || !source || !Number.isFinite(Date.parse(publishedAt))) return null;
    draft.story = { url, title, source, publishedAt, category: text(raw.category, 80) };
  }
  if (input.fill !== undefined) {
    const fill = text(input.fill, 280);
    const proof = parseCopyToken(fill);
    if (input.type !== "Post" || draft.replyTo || draft.story || !proof || proof.token !== fill ||
        proof.reference.id !== draft.market?.id || proof.reference.venue !== draft.market.venue) return null;
    draft.fill = fill;
  }
  if (input.attachment && input.type !== "Post") {
    const raw = input.attachment as Input;
    const attached = market(raw.market);
    const rulesVersion = text(raw.rulesVersion, 64);
    if (!attached || !/^[0-9a-f]{64}$/.test(rulesVersion)) return null;
    draft.market = attached;
    draft.attachment = { market: attached, rulesVersion, probability: Number.isInteger(raw.probability) ? Number(raw.probability) : undefined,
      side: raw.side === "yes" || raw.side === "no" ? raw.side : undefined, entry: typeof raw.entry === "number" ? raw.entry : undefined };
  }
  return validateDraft(draft, hasMedia) ? null : draft;
}

function readVideo(store: AccountStore, id: string, rangeHeader: string | null) {
  const size = mediaId.test(id) ? store.videoSize(id) : 0;
  if (!size) return error("Video not found.", 404);
  const range = videoRange(rangeHeader, size);
  if (!range) return new Response(null, { status: 416, headers: { ...headers, "Accept-Ranges": "bytes", "Content-Range": `bytes */${size}` } });
  const { start, end } = range;
  const bytes = store.videoBytes(id, start, end - start + 1);
  if (!bytes) return error("Video not found.", 404);
  return new Response(Uint8Array.from(bytes).buffer, { status: rangeHeader === null ? 200 : 206, headers: {
    "Content-Type": "video/mp4", "Cache-Control": "public, max-age=0, must-revalidate, no-transform",
    "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin", "Accept-Ranges": "bytes",
    "Content-Length": String(bytes.length),
    ...(rangeHeader === null ? {} : { "Content-Range": `bytes ${start}-${end}/${size}` }),
  } });
}

function walletSignature(challenge: Challenge, encoded: string) {
  if (!challenge.address || !isAddress(challenge.address) || !/^[a-zA-Z0-9_-]{86}$/.test(encoded)) return false;
  const key = createPublicKey({
    format: "der", type: "spki",
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Uint8Array.from(getAddressEncoder().encode(challenge.address))]),
  });
  return verify(null, Buffer.from(challenge.value), key, Buffer.from(encoded, "base64url"));
}

async function handle(request: Request) {
  const proxied = await forwardPositionRequest(request, path, maxMediaBody);
  if (proxied) return proxied;
  const config = configuration();
  if (!config) return error("Odds accounts are unavailable on this deployment.", 503);
  if ((process.env.ODDS_POSITION_SERVER_TOKEN && positionAccess(request)) || request.headers.get("Sec-Fetch-Site") === "cross-site" ||
      (request.method !== "GET" && request.headers.get("Origin") !== config.origin.origin)) return error("Open this request from Odds.", 403);
  const session = token(request, cookieName(sessionCookie, config.secure));
  const nonce = token(request, cookieName(challengeCookie, config.secure));
  const now = Date.now();
  const store = new AccountStore(config.database);
  try {
    const current = session ? store.session(session, now) : null;
    if (request.method === "GET") {
      const params = new URL(request.url).searchParams;
      const videoId = params.get("video");
      if (videoId !== null) return readVideo(store, videoId, request.headers.get("Range"));
      const imageId = params.get("image");
      if (imageId !== null) {
        const image = mediaId.test(imageId) && store.socialImage(imageId);
        return image ? new Response(Uint8Array.from(image).buffer, { headers: {
          "Content-Type": "image/webp", "Cache-Control": "public, max-age=0, must-revalidate", "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin",
        } }) : error("Photo not found.", 404);
      }
      if (params.get("notifications") === "1") return current && !store.needsHandle(current)
        ? json(store.notifications(current)) : error("Sign in to see notifications.", 401);
      const handle = params.get("handle");
      if (handle !== null) {
        if (!validHandle(handle)) return error("Profile not found.", 404);
        const viewer = current && !store.needsHandle(current) ? current : null;
        const connections = params.get("connections");
        if (connections !== null) {
          const list = readProfileConnectionList(connections);
          const after = params.get("after") ?? "";
          if (!list || after.length > 80 || (list === "followers" && after && !/^@[a-z][a-z0-9_]{2,19}$/.test(after))) {
            return error("Choose a valid profile list.");
          }
          const page = store.profileConnections(handle, viewer, list, after);
          return page ? json(page) : error("Profile not found.", 404);
        }
        const activity = readProfileActivity(params.get("profileActivity"));
        const value = store.publicProfile(handle, viewer, activity);
        return value ? json({ ...value, viewer }) : error("Profile not found.", 404);
      }
      const search = params.get("profileSearch");
      if (search !== null) {
        const prefix = handleSearchPrefix(search);
        if (!prefix) return error("Enter at least two characters of a handle.");
        const traders = store.searchTraders(prefix);
        return json({ handles: traders.map(({ handle }) => handle), traders });
      }
      if (params.get("storyStats") === "1") {
        const stories = params.getAll("story");
        if (!stories.length || stories.length > 64 || stories.some((value) => !storyLink(value))) return error("Choose valid headlines.");
        return json({ stories: store.storyEngagement([...new Set(stories.map((value) => storyLink(value)!))], current), viewer: current });
      }
      if (params.get("timeline") === "1") {
        const thread = params.get("thread"), story = params.get("story");
        if (thread !== null && !postId.test(thread) || story !== null && (story.length > 2048 || !URL.canParse(story))) return error("Thread not found.", 404);
        const posts = store.timeline(current, thread ?? undefined, story ?? undefined);
        const root = thread ? posts[0] : undefined;
        const source = root?.agent?.tradeIntent?.kind === "copy" && root.replyTo ? store.findPost(root.replyTo) : null;
        const fill = source?.fill ?? parseCopyToken(source?.body ?? "")?.token;
        return json({ posts, viewer: current, asOf: now, ...(fill && root ? { copySource: { post: root.id, token: fill } } : {}) });
      }
      return json(store.state(current, session));
    }
    if (request.headers.get("Content-Type")?.split(";")[0] !== "application/json") return error("Send an Odds account request.", 415);
    const raw = await readBoundedText(request, maxMediaBody);
    if (raw === null) return error("The account request is too large.", 413);
    let input: Input;
    try { input = JSON.parse(raw) ?? {}; }
    catch { return error("Send an Odds account request."); }
    const bodyLimit = input.action === "publish" && input.video !== undefined ? maxMediaBody
      : input.action === "profile-photo" || (input.action === "publish" && input.image !== undefined) ? maxPhotoBody : maxBody;
    if (Buffer.byteLength(raw) > bodyLimit) return error("The account request is too large.", 413);
    if (input.expectedProfile !== undefined && input.expectedProfile !== current) return error("The signed-in profile changed. Try again.", 409);
    if (current && input.action !== "finish-onboarding" && input.action !== "sign-out" && store.needsHandle(current)) {
      return error("Choose a public handle to finish setting up your Odds profile.", 409);
    }

    const start = (challenge: Challenge, response: object) => {
      if (nonce) store.takeChallenge(nonce, now);
      const key = accountToken();
      store.challenge(key, challenge, now);
      return cookie(json(response), challengeCookie, key, challengeSeconds, config.secure);
    };
    const complete = (id: string, key: string) => {
      const response = cookie(json(store.state(id, key)), sessionCookie, key, sessionSeconds, config.secure);
      return cookie(response, challengeCookie, "", 0, config.secure);
    };
    const rpID = config.origin.hostname, expectedOrigin = config.origin.origin;
    if (input.action === "privy-finish" || input.action === "privy-wallet") {
      const repair = input.action === "privy-wallet";
      if (repair && !current) return error("Sign in to set up your Solana wallet.", 401);
      if (!repair && current) return error("You’re already signed in to Odds.", 409);
      const verification = privyVerification();
      if (!verification) return error("Google and email sign-in are unavailable.", 503);
      const accessToken = text(input.accessToken, 8_192);
      const subject = accessToken ? await verifyPrivyAccessToken(accessToken, verification) : null;
      if (!subject) return error("Your sign-in expired. Please sign in again.", 401);
      const credential = store.credential("privy", subject);
      if (repair && credential?.account !== current) return error("Use the Google or email account linked to this Odds profile.", 409);
      const address = input.wallet;
      if ((address !== undefined || repair) && (typeof address !== "string" || !isAddress(address))) return error("Choose a valid Solana wallet.");
      const wallets = address !== undefined || !credential || store.needsHandle(credential.account)
        ? await readPrivyWallets(accessToken, verification.appId, subject, expectedOrigin) : null;
      let privyWallet: string | undefined;
      if (typeof address === "string") {
        if ((!credential?.data || credential.data === address) && wallets?.embedded.has(address)) privyWallet = address;
        else if (repair || input.allowPendingWallet !== true) return error("Odds couldn’t verify this Solana wallet. Try again.", 409);
      }
      if (!credential && !wallets) return error("Odds couldn’t verify your Privy account. Try again.", 503);
      if (current && repair) {
        if (!privyWallet || !store.bindPrivyWallet(current, subject, privyWallet, session)) return error("Couldn’t link your Solana wallet. Try again.", 409);
        return json(store.state(current, session));
      }
      const key = accountToken();
      const id = store.startSession("privy", subject, key, now, { current, registration: randomUUID(), replace: session, privyWallet,
        privyLinkedWallets: wallets?.verified });
      if (nonce) store.takeChallenge(nonce, now);
      return id ? complete(id, key) : error("Sign-in did not finish. Try again.", 409);
    }
    if (input.action === "solana-start") {
      const address = input.address;
      if (typeof address !== "string" || !isAddress(address)) return error("Choose a Solana wallet.");
      const value = config.origin.host + " wants you to sign in with your Solana account:\n" + address +
        "\n\nSign in to your Odds profile.\n\nURI: " + expectedOrigin + "\nVersion: 1\nNonce: " + randomBytes(16).toString("hex") +
        "\nIssued At: " + new Date(now).toISOString() + "\nExpiration Time: " + new Date(now + challengeSeconds * 1000).toISOString();
      return start({ method: "solana", value, address, account: current, registration: current ? undefined : randomUUID() }, { message: value });
    }
    if (input.action === "passkey-register") {
      const profile = store.state(current).profile;
      const registration = current ? undefined : randomUUID();
      const options = await generateRegistrationOptions({ rpName: "Odds", rpID,
        userID: new TextEncoder().encode(current ?? registration), userName: profile?.handle ?? "Odds profile", attestationType: "none",
        timeout: challengeSeconds * 1000, authenticatorSelection: { residentKey: "required", userVerification: "required" } });
      return start({ method: "register", value: options.challenge, account: current, registration }, { options });
    }
    if (input.action === "passkey-start") {
      const options = await generateAuthenticationOptions({ rpID, timeout: challengeSeconds * 1000, userVerification: "required" });
      return start({ method: "passkey", value: options.challenge, account: current }, { options });
    }
    if (input.action === "solana-finish" || input.action === "passkey-finish" || input.action === "passkey-enroll") {
      const challenge = nonce ? store.takeChallenge(nonce, now) : null;
      const method = input.action === "solana-finish" ? "solana" : input.action === "passkey-finish" ? "passkey" : "register";
      if (!challenge || challenge.method !== method || challenge.account !== current) return error("This sign-in expired. Start again.", 401);
      const key = accountToken();
      const context = { current, registration: challenge.registration, replace: session };
      const expected = { expectedChallenge: challenge.value, expectedOrigin, expectedRPID: rpID, requireUserVerification: true };
      let id: string | null;
      try {
        if (method === "solana") {
          if (!walletSignature(challenge, text(input.signature, 86))) return error("The wallet signature could not be verified.", 401);
          id = store.startSession("solana", challenge.address!, key, now, context);
        } else if (method === "register") {
          const result = await verifyRegistrationResponse({ response: input.response as RegistrationResponseJSON, ...expected });
          if (!result.verified || !result.registrationInfo) return error("The passkey could not be verified.", 401);
          const { credential } = result.registrationInfo;
          id = store.startSession("passkey", credential.id, key, now, { ...context, credential });
        } else {
          const response = input.response as AuthenticationResponseJSON | undefined;
          const saved = response && text(response.id, 1024) ? store.passkey(response.id) : null;
          if (!response || !saved) return error("This passkey does not belong to an Odds profile.", 401);
          const result = await verifyAuthenticationResponse({ response, credential: saved.credential, ...expected });
          if (!result.verified) return error("The passkey could not be verified.", 401);
          id = store.startSession("passkey", saved.credential.id, key, now, {
            ...context, previousCounter: saved.credential.counter, credential: { ...saved.credential, counter: result.authenticationInfo.newCounter },
          });
        }
      } catch { return error("Sign-in could not be verified. Try again.", 401); }
      return id ? complete(id, key) : error("That sign-in method is already linked or changed. Try again.", 409);
    }
    if (input.action === "sign-out") {
      if (session) store.endSession(session);
      if (nonce) store.takeChallenge(nonce, now);
      return cookie(cookie(json(store.state(null)), sessionCookie, "", 0, config.secure), challengeCookie, "", 0, config.secure);
    }

    if (!current) return error("Sign in to your Odds profile.", 401);
    let interaction: SocialInteraction | undefined;
    if (input.action === "handle" || input.action === "finish-onboarding") {
      const handle = normalizeHandle(text(input.handle, 21));
      if (!validHandle(handle)) return error("Use 3–20 characters, starting with a letter. Letters, numbers and underscores are allowed.");
      const onboarding = input.action === "finish-onboarding";
      if (!store.setHandle(current, handle, onboarding)) {
        return error(onboarding && !store.needsHandle(current) ? "Profile setup is already complete. Refresh to continue." : "That handle is already taken.", 409);
      }
    } else if (input.action === "profile-photo") {
      const photo = input.image === null ? null : await normalizeSocialImage(input.image, true);
      if (!photo && input.image !== null) return error("Choose a valid JPG, PNG or WebP photo.");
      if (store.session(session, Date.now()) !== current) return error("Sign in to change your profile photo.", 401);
      store.saveAvatar(current, randomUUID(), photo);
    } else if (input.action === "follow") {
      const source = text(input.source, 80);
      if (!source || typeof input.following !== "boolean") return error("Choose a trader or publisher.");
      if (!store.follow(current, source, input.following)) return error("Choose another public trader.", 404);
    } else if (input.action === "read-notifications") {
      const marker = input.through ?? input.id;
      if (typeof marker !== "number" || !Number.isSafeInteger(marker) || marker < 1) return error("Choose valid notifications.");
      store.readNotifications(current, marker, input.through !== undefined);
    } else if (input.action === "publish") {
      if (input.image !== undefined && input.video !== undefined) return error("Attach one photo or video per post.");
      const draft = postDraft(input.draft, input.image !== undefined || input.video !== undefined), id = text(input.id, 36);
      if (!draft || !postId.test(id)) return error("Check the post and try again.");
      if (store.hasPost(id)) return input.video !== undefined && store.ownPost(id, current)?.videoId === id
        ? json(store.state(current, session)) : error("That post was already saved.", 409);
      if (draft.replyTo) {
        const parent = store.findPost(draft.replyTo);
        if (!parent) return error("This conversation is unavailable.", 404);
        draft.story = parent.story;
        draft.market = parent.market;
      }
      const photo = input.image === undefined ? undefined : await normalizeSocialImage(input.image, false);
      if (photo === null) return error("Choose a valid JPG, PNG or WebP photo.");
      const video = input.video === undefined ? undefined : await prepareSocialVideo(input.video);
      if (video && "error" in video) return error(video.error, video.status);
      if ((photo || video) && store.session(session, Date.now()) !== current) return error("Sign in to post your media.", 401);
      const post = { ...draft, id, createdAt: new Date(now).toISOString() };
      const saved = store.publish(current, post, photo, video);
      if (saved === "duplicate") return error("That post was already saved.", 409);
      if (saved === "missing-parent") return error("This conversation is unavailable.", 404);
      if (saved === "video-storage-full") return error("Video storage is full.", 507);
      if (draft.replyTo) interaction = store.postInteraction(draft.replyTo, current);
      else if (draft.story) interaction = { kind: "story", ...store.storyEngagement([draft.story.url], current)[0] };
    } else if (input.action === "delete-post") {
      const id = text(input.id, 36);
      const post = postId.test(id) ? store.deleteOwnedPost(id, current) : null;
      if (!post) return error("Post unavailable.", 404);
      if (post.replyTo) interaction = store.postInteraction(post.replyTo, current);
      else if (post.story) interaction = { kind: "story", ...store.storyEngagement([post.story], current)[0] };
    } else if (input.action === "like") {
      const id = text(input.id, 36);
      if (!postId.test(id) || typeof input.wanted !== "boolean" || !store.hasPost(id)) return error("Post unavailable.", 404);
      store.like(id, current, input.wanted);
      interaction = store.postInteraction(id, current);
      if (!interaction) return error("Post unavailable.", 404);
    } else if (input.action === "like-story") {
      const story = storyLink(input.story);
      if (!story || typeof input.wanted !== "boolean") return error("Choose a headline.");
      store.likeStory(story, current, input.wanted);
      interaction = { kind: "story", ...store.storyEngagement([story], current)[0] };
    } else if (input.action === "ask") {
      const id = text(input.id, 36);
      const post = postId.test(id) ? store.ownPost(id, current) : null;
      if (!post || !mentionsOdds(post.body)) return error("Tag @Odds in your post to ask.", 404);
      const parent = post.replyTo ? store.findPost(post.replyTo) : null;
      const prior = store.publicAgentHistory(post, current);
      const response = await fetch(new URL("/api/agent", config.origin), { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: post.body, market: post.market, story: post.story?.url, headline: post.story?.title,
          sharedFill: Boolean(post.fill || parent?.fill || parseCopyToken(post.body) || parseCopyToken(parent?.body ?? "")),
          history: prior.map(({ body, agent }) => ({ question: body, answer: (agent?.answer ?? agent?.points.join(" "))?.slice(0, 630) })),
          previousLookup: prior.flatMap(({ agent }) => agent?.marketLookup ? [agent.marketLookup.query] : []).at(-1),
          postContext: parent && { id: parent.id, body: parent.body } }),
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(agentClientTimeout) }).catch(() => null);
      const reply = await response?.json().catch(() => null) as (AgentReply & { error?: string }) | null;
      if (!response?.ok || !reply || typeof reply.title !== "string" || !Array.isArray(reply.points) || !Array.isArray(reply.evidence)) {
        if (response?.status === 503) {
          const retry = response.headers.get("Retry-After");
          if (retry && /^\d{1,9}$/.test(retry)) {
            return Response.json({ error: agentBusyMessage(Number(retry)) }, { status: 503, headers: { ...headers, "Retry-After": retry } });
          }
          if (reply?.error === agentBusyMessage(null)) return error(agentBusyMessage(null), 503);
        }
        return error("Odds couldn’t answer this post. Try again.", 503);
      }
      if (store.session(session, Date.now()) !== current) return error("Sign in to ask Odds.", 401);
      const sources = [...prior.map((turn) => turn.id), ...(parent ? [parent.id] : [])];
      if (!store.answer(id, reply, current, sources)) return error("The conversation changed while Odds was answering. Try again.", 409);
      return json({ ...store.state(current, session), reply });
    } else return error("Choose an Odds account action.");
    return json({ ...store.state(current, session), ...(interaction ? { interaction } : {}) });
  } finally { store.close(); }
}

export async function GET(request: Request) {
  try { return await handle(request); }
  catch { return error("Your Odds profile is temporarily unavailable.", 503); }
}

export const POST = GET;
