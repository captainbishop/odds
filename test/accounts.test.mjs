import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createRequire } from "node:module";
import { GET, POST } from "../web/app/api/account/route.ts";
import { deskReturnPath, signInPath } from "../web/lib/account-model.ts";
import { forwardPositionRequest } from "../web/lib/position-access.ts";

const { getAddressDecoder } = createRequire(new URL("../web/package.json", import.meta.url))("@solana/kit");
const origin = "https://odds.example";

test("sign-in returns to the requested desk view and ignores external destinations", () => {
  const market = "/?view=markets&venue=Kalshi&market=KXMKT";
  assert.equal(new URL(signInPath(market), origin).searchParams.get("next"), market);
  assert.equal(deskReturnPath("/?view=agent#fill=example"), "/?view=agent");
  assert.equal(deskReturnPath("//another.example/?view=markets"), "/?view=home");
  assert.equal(deskReturnPath("https://another.example/?view=agent"), "/?view=home");
  assert.equal(deskReturnPath("/sign-in?next=/?view=home"), "/?view=home");
});

function configure(context, values) {
  const prior = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  context.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function request(input, cookies = "", site = origin, search = "") {
  return new Request(origin + "/api/account" + search, {
    method: input ? "POST" : "GET", body: input ? JSON.stringify(input) : undefined,
    headers: { Origin: site, Host: "odds.example", Cookie: cookies, "Content-Type": "application/json" },
  });
}

function wallet() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    address: getAddressDecoder().decode(publicKey.export({ format: "der", type: "spki" }).subarray(-32)),
    sign: (message) => sign(null, Buffer.from(message), privateKey).toString("base64url"),
  };
}

async function signing(signer) {
  const response = await POST(request({ action: "solana-start", address: signer.address }));
  assert.equal(response.status, 200);
  const header = response.headers.getSetCookie()[0];
  assert.match(header, /; HttpOnly; SameSite=Lax; Max-Age=300; Secure$/);
  const { message } = await response.json();
  assert.ok(message.startsWith("odds.example wants you to sign in with your Solana account:\n" + signer.address));
  return { nonce: header.split(";", 1)[0], final: { action: "solana-finish", signature: signer.sign(message) } };
}

async function signIn(signer) {
  const attempt = await signing(signer);
  const response = await POST(request(attempt.final, attempt.nonce));
  return { ...attempt, ...await signedIn(response) };
}

async function signedIn(response) {
  assert.equal(response.status, 200);
  const session = response.headers.getSetCookie().find((value) => value.startsWith("__Host-odds-profile-session="));
  assert.match(session, /; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
  return { cookie: session.split(";", 1)[0], ...await response.json() };
}

async function chooseHandle(session, handle) {
  assert.equal(session.profile, null);
  assert.ok(session.onboarding?.id);
  const response = await POST(request({ action: "finish-onboarding", handle, expectedProfile: session.onboarding.id }, session.cookie));
  assert.equal(response.status, 200);
  const state = await response.json();
  assert.equal(state.profile.id, session.onboarding.id);
  assert.equal(state.onboarding, undefined);
  return { ...session, ...state, onboarding: undefined };
}

test("first sign-in keeps a profile private until its unique handle is set", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-onboarding-test-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const trader = wallet();
  const state = await signIn(trader);
  const { cookie } = state;
  assert.equal(state.profile, null);
  assert.equal(state.wallet, undefined);
  assert.ok(state.onboarding.id);
  assert.deepEqual((await (await GET(request(undefined, cookie))).json()).onboarding, state.onboarding);
  assert.equal((await GET(request(undefined, cookie, origin, "?timeline=1"))).status, 200);
  assert.equal((await POST(request({ action: "follow", source: "BBC", following: true }, cookie))).status, 409);
  assert.equal((await POST(request({ action: "handle", handle: "market_reader" }, cookie))).status, 409);
  assert.equal((await POST(request({ action: "finish-onboarding", handle: "official" }, cookie))).status, 400);
  assert.equal((await POST(request({ action: "finish-onboarding", handle: "market_reader", expectedProfile: randomUUID() }, cookie))).status, 409);
  assert.equal((await GET(request(undefined, "", origin, "?handle=market_reader"))).status, 404);

  const saved = await chooseHandle(state, "@Market_Reader");
  assert.deepEqual(saved.profile, { id: state.onboarding.id, handle: "market_reader" });
  assert.equal(saved.wallet, trader.address);
  assert.equal((await GET(request(undefined, "", origin, "?handle=market_reader"))).status, 200);
  assert.equal((await POST(request({ action: "finish-onboarding", handle: "different_name", expectedProfile: state.onboarding.id }, cookie))).status, 409);
  assert.equal((await POST(request({ action: "finish-onboarding", handle: "market_reader", expectedProfile: state.onboarding.id }, cookie))).status, 200);
  const other = await signIn(wallet());
  assert.equal((await POST(request({ action: "finish-onboarding", handle: "MARKET_READER" }, other.cookie))).status, 409);
  assert.equal((await (await GET(request(undefined, other.cookie))).json()).profile, null);
  const again = await signIn(trader);
  assert.deepEqual(again.profile, saved.profile);
  assert.equal(again.onboarding, undefined);
});

test("Privy email sign-in verifies application and issuer, then uses an Odds session", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-privy-test-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const appId = "odds-test-privy-app";
  configure(context, {
    ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin,
    ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "",
    PRIVY_APP_ID: appId, PRIVY_VERIFICATION_KEY: publicKey.export({ type: "spki", format: "pem" }),
  });
  context.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), "https://auth.privy.io/api/v1/users/me");
    const token = new Headers(options.headers).get("authorization").slice("Bearer ".length);
    const { sub } = JSON.parse(Buffer.from(token.split(".")[1], "base64url"));
    return Response.json({ user: { id: sub, linked_accounts: [] } });
  });
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: "did:privy:verified-user-1", iss: "privy.io", aud: appId, iat: now, exp: now + 600, sid: "private-session" };
  function jwt(overrides = {}) {
    const message = encode({ alg: "ES256", typ: "JWT" }) + "." + encode({ ...claims, ...overrides });
    const signature = sign("sha256", Buffer.from(message), { key: privateKey, dsaEncoding: "ieee-p1363" });
    return message + "." + signature.toString("base64url");
  }
  const finish = (accessToken, cookies) => POST(request({ action: "privy-finish", accessToken }, cookies));
  for (const accessToken of [jwt({ aud: "separate-app" }), jwt({ iss: "separate.example" }), jwt({ exp: now - 10 }),
    jwt({ sub: "a@user.example" }), jwt().split(".").slice(0, 2).join(".") + ".unverified"]) {
    const rejected = await finish(accessToken);
    assert.equal(rejected.status, 401);
    assert.equal(rejected.headers.getSetCookie().length, 0);
  }
  const signed = await signedIn(await finish(jwt()));
  const { cookie, profile } = await chooseHandle(signed, "email_trader");
  assert.deepEqual((await (await GET(request(undefined, cookie))).json()).profile, profile);
  assert.deepEqual((await (await finish(jwt())).json()).profile, profile);
  const different = jwt({ sub: "did:privy:verified-user-2" });
  assert.equal((await finish(different, cookie)).status, 409);
  assert.notEqual((await signedIn(await finish(different))).onboarding.id, profile.id);
});

test("email sign-in binds and restores the Solana wallet reported by Privy", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-privy-wallet-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const appId = "odds-privy-wallet-test", subject = "did:privy:wallet-owner";
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin,
    ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "", PRIVY_APP_ID: appId,
    PRIVY_VERIFICATION_KEY: publicKey.export({ type: "spki", format: "pem" }) });
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const claim = encode({ alg: "ES256" }) + "." + encode({ iss: "privy.io", aud: appId, sub: subject, iat: now, exp: now + 600, sid: "test-session" });
  const accessToken = claim + "." + sign("sha256", Buffer.from(claim), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
  const original = wallet().address, wrong = wallet().address;
  let activeSubject = subject;
  let linkedAddress = original;
  context.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), "https://auth.privy.io/api/v1/users/me");
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer " + accessToken);
    assert.equal(new Headers(options.headers).get("privy-app-id"), appId);
    return Response.json({ user: { id: activeSubject, linked_accounts: [
      { type: "wallet", chain_type: "solana", wallet_client_type: "privy", connector_type: "embedded", address: linkedAddress },
    ] } });
  });
  const login = (address, options) => POST(request({ action: "privy-finish", accessToken, wallet: address, ...options }));
  const recover = (address, cookie) => POST(request({ action: "privy-wallet", accessToken, wallet: address }, cookie));
  const deferred = await signedIn(await login(wrong, { allowPendingWallet: true }));
  assert.equal(deferred.privyWalletPending, true);
  const prior = await chooseHandle(deferred, "wallet_reader");
  assert.equal(prior.wallet, undefined);
  assert.equal(prior.privyWalletPending, true);
  assert.equal((await recover(original)).status, 401);
  const other = await chooseHandle(await signIn(wallet()), "other_wallet_reader");
  assert.equal((await recover(original, other.cookie)).status, 409);
  assert.equal((await recover(wrong, prior.cookie)).status, 409);
  assert.equal((await login(wrong)).status, 409);
  activeSubject = "did:privy:somebody-else";
  assert.equal((await login(original)).status, 409);
  activeSubject = subject;
  const repair = await recover(original, prior.cookie);
  assert.equal(repair.status, 200);
  const repaired = await repair.json();
  assert.equal(repaired.wallet, original);
  assert.equal(repaired.walletProvider, "privy");
  assert.equal(repaired.privyWalletPending, undefined);
  assert.equal((await recover(original, prior.cookie)).status, 200);
  const state = await signedIn(await login(original));
  assert.deepEqual(state.profile, prior.profile);
  assert.equal(state.wallet, original);
  assert.equal(state.walletProvider, "privy");
  const restored = await (await GET(request(undefined, state.cookie))).json();
  assert.equal(restored.wallet, original);
  assert.equal(restored.walletProvider, "privy");
  linkedAddress = wrong;
  assert.equal((await recover(wrong, prior.cookie)).status, 409);
  assert.equal((await login(wrong)).status, 409);
  linkedAddress = original;
  assert.equal((await signedIn(await login(original))).wallet, original);
});

test("a wallet shared between Privy and Wallet Standard restores the established profile", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-linked-sign-in-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const appId = "odds-linked-sign-in";
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin,
    ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "", PRIVY_APP_ID: appId,
    PRIVY_VERIFICATION_KEY: publicKey.export({ type: "spki", format: "pem" }) });
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const linked = new Map();
  function login(subject, input = {}) {
    const claims = { iss: "privy.io", aud: appId, sub: subject, iat: now, exp: now + 600, sid: "test-session" };
    const value = encode({ alg: "ES256" }) + "." + encode(claims);
    const accessToken = value + "." + sign("sha256", Buffer.from(value), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
    return POST(request({ action: "privy-finish", accessToken, ...input }));
  }
  context.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), "https://auth.privy.io/api/v1/users/me");
    const token = new Headers(options.headers).get("authorization").slice("Bearer ".length);
    const { sub } = JSON.parse(Buffer.from(token.split(".")[1], "base64url"));
    return Response.json({ user: { id: sub, linked_accounts: linked.get(sub) ?? [] } });
  });
  const external = wallet(), embedded = wallet();
  const existing = await chooseHandle(await signIn(external), "wallet_origin");
  const externalSubject = "did:privy:external-wallet-user";
  const pending = await signedIn(await login(externalSubject));
  assert.ok(pending.onboarding);
  linked.set(externalSubject, [{ type: "wallet", chain_type: "solana", connector_type: "injected", address: external.address, verified_at: now }]);

  const returned = await signedIn(await login(externalSubject));
  assert.deepEqual(returned.profile, existing.profile);
  assert.equal(returned.onboarding, undefined);
  assert.equal(returned.wallet, external.address);
  assert.equal((await (await GET(request(undefined, pending.cookie))).json()).onboarding, undefined);

  const unverified = "did:privy:unverified-wallet-user";
  linked.set(unverified, [{ type: "wallet", chain_type: "solana", connector_type: "injected", address: external.address }]);
  assert.ok((await signedIn(await login(unverified))).onboarding);

  const embeddedSubject = "did:privy:embedded-wallet-user";
  linked.set(embeddedSubject, [{ type: "wallet", chain_type: "solana", wallet_client_type: "privy", connector_type: "embedded", address: embedded.address, verified_at: now }]);
  const email = await chooseHandle(await signedIn(await login(embeddedSubject, { wallet: embedded.address })), "email_origin");
  const walletReturn = await signIn(embedded);
  assert.deepEqual(walletReturn.profile, email.profile);
  assert.equal(walletReturn.onboarding, undefined);
  assert.equal(walletReturn.wallet, embedded.address);
  assert.equal(walletReturn.walletProvider, undefined);
});

test("Privy email sign-in can use the configured app’s public key set without an app secret", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-privy-jwks-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const appId = "odds-public-key-set-test";
  configure(context, {
    ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin,
    ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "", PRIVY_APP_ID: appId, PRIVY_VERIFICATION_KEY: "",
  });
  const keys = ["previous", "current"].map(kid => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    return { publicKey: { ...publicKey.export({ format: "jwk" }), alg: "ES256", use: "sig", kid }, privateKey };
  });
  const readKeys = context.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url) === "https://auth.privy.io/api/v1/users/me") {
      return Response.json({ user: { id: "did:privy:email-login-1", linked_accounts: [] } });
    }
    assert.equal(String(url), `https://api.privy.io/v1/apps/${appId}/jwks.json`);
    assert.equal(new Headers(options.headers).has("authorization"), false);
    return Response.json({ keys: keys.map(key => key.publicKey) });
  });
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  function token(key, audience) {
    const claims = { sub: "did:privy:email-login-1", iss: "privy.io", aud: audience, iat: now, exp: now + 600, sid: "session" };
    const value = encode({ alg: "ES256", kid: key.publicKey.kid }) + "." + encode(claims);
    return value + "." + sign("sha256", Buffer.from(value), { key: key.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
  }
  const login = (key, audience) => POST(request({ action: "privy-finish", accessToken: token(key, audience) }));
  const signed = await signedIn(await login(keys[1], appId));
  const { profile } = await chooseHandle(signed, "jwt_trader");
  const again = await signedIn(await login(keys[0], appId));
  assert.deepEqual(again.profile, profile);
  assert.equal(again.onboarding, undefined);
  assert.equal((await login(keys[1], "other-app")).status, 401);
  assert.equal(readKeys.mock.calls.filter(({ arguments: [url] }) => String(url).endsWith("/jwks.json")).length, 1);
});

test("wallet sign-in is single use, stable across sessions and isolates profile data", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-profile-test-"));
  context.after(() => rmSync(join(directory, "accounts.sqlite"), { force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const trader = wallet(), other = wallet();
  assert.equal((await POST(request({ action: "solana-start", address: trader.address }, "", "https://other.example"))).status, 403);
  const proof = await signing(trader);
  assert.equal((await POST(request(proof.final))).status, 401);
  const owner = await chooseHandle(await signIn(trader), "first_trader");
  const second = await chooseHandle(await signIn(other), "second_trader");
  assert.notEqual(owner.profile.id, second.profile.id);
  assert.equal((await POST(request(owner.final, owner.nonce))).status, 401);
  assert.equal((await POST(request({ action: "handle", handle: "first_trader" }, owner.cookie))).status, 200);
  assert.equal((await POST(request({ action: "handle", handle: "FIRST_TRADER" }, second.cookie))).status, 409);
  const id = "3fd950cb-8b35-4b89-be1b-97ac30200cf4";
  assert.equal((await POST(request({ action: "publish", id, draft: { type: "Post", body: "Live market note", agent: { title: "ignored" } } }, owner.cookie))).status, 200);
  assert.equal((await POST(request({ action: "follow", source: "BBC", following: true }, owner.cookie))).status, 200);
  assert.equal((await POST(request({ action: "sign-out" }, owner.cookie))).status, 200);
  assert.equal((await (await GET(request(undefined, owner.cookie))).json()).profile, null);
  const recovered = await signIn(trader);
  assert.deepEqual(recovered.profile, { id: owner.profile.id, handle: "first_trader" });
  const current = await (await GET(request(undefined, recovered.cookie))).json();
  assert.deepEqual(current.following, ["BBC"]);
  const somebodyElse = await (await GET(request(undefined, second.cookie))).json();
  assert.deepEqual(somebodyElse.following, []);
  assert.deepEqual(somebodyElse.posts, []);
  const publiclyVisible = await (await GET(request(undefined, "", origin, "?handle=first_trader"))).json();
  assert.equal(publiclyVisible.handle, "first_trader");
  assert.equal(publiclyVisible.posts[0].body, "Live market note");
  assert.equal(publiclyVisible.posts[0].agent, undefined);
  assert.equal(publiclyVisible.following, 0);
  assert.equal(publiclyVisible.followers, 0);
  assert.equal(publiclyVisible.wallet, undefined);
});

test("headline interactions are visible publicly and returning viewers see their own reaction", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-headline-test-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const viewer = await chooseHandle(await signIn(wallet()), "headline_reader");
  const story = { url: "https://example.org/news/game", title: "News headline", source: "Publisher",
    publishedAt: "2026-12-04T12:00:00Z", category: "Sports" };
  const setLike = (wanted, cookie = viewer.cookie) => POST(request({ action: "like-story", story: story.url, wanted }, cookie));
  assert.equal((await setLike(true, "")).status, 401);
  assert.equal((await setLike(true)).status, 200);
  assert.equal((await setLike(true)).status, 200);
  const id = randomUUID();
  assert.equal((await POST(request({ action: "publish", id, draft: { type: "Post", body: "Checking the lineup", story } }, viewer.cookie))).status, 200);
  const query = "?" + new URLSearchParams({ storyStats: "1", story: story.url });
  for (const [cookie, liked] of [["", false], [viewer.cookie, true]]) {
    const result = await GET(request(undefined, cookie, origin, query));
    assert.equal(result.status, 200);
    assert.deepEqual((await result.json()).stories, [{ key: story.url, likes: 1, replies: 1, liked }]);
  }
  const thread = "?" + new URLSearchParams({ timeline: "1", story: story.url });
  assert.equal((await (await GET(request(undefined, "", origin, thread))).json()).posts[0].id, id);
  assert.equal((await setLike(false)).status, 200);
  assert.deepEqual((await (await GET(request(undefined, "", origin, query))).json()).stories,
    [{ key: story.url, likes: 0, replies: 1, liked: false }]);
});

test("a trade post retains its fill when its caption is edited and binds it to the selected market", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-share-test-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const owner = await chooseHandle(await signIn(wallet()), "position_poster");
  const market = { venue: "Kalshi", id: "KXBTCD-26DEC0317-T49099.99", title: "Will BTC be above its threshold?", outcome: "Yes" };
  const fill = "oddsfill1.d.k." + market.id + ".5pWyvy8ZoKKVB3NgS5aPuxdyanb3qzYUCkJ6GhEW6X58WQexNzzrUQQsmCqBfCpT1HCAK1tkQRHS8JiS5wXKBpwy";
  const publish = (draft) => POST(request({ action: "publish", id: randomUUID(), draft }, owner.cookie));
  const trade = { type: "Post", body: "New caption", market, fill };
  assert.equal((await publish({ ...trade, market: { ...market, id: "DIFFERENT" } })).status, 400);
  assert.equal((await publish(trade)).status, 200);
  const { posts } = await (await GET(request(undefined, "", origin, "?timeline=1"))).json();
  assert.equal(posts[0].fill, fill);
  assert.equal(posts[0].body, "New caption");
  assert.deepEqual(posts[0].market, market);
});

test("traders can discover, like and reply to another trader's post", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-timeline-test-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const owner = await chooseHandle(await signIn(wallet()), "trade_writer");
  const reader = await chooseHandle(await signIn(wallet()), "trade_reader");
  const root = randomUUID(), reply = randomUUID();
  const market = { venue: "Kalshi", id: "FIXTURE-RATE", title: "Will rates fall?", outcome: "Yes" };
  const thesis = "Watching the December meeting";
  const question = "@Odds What would invalidate this thesis?";
  const answer = { title: "Check the resolution date", points: ["The contract uses the December meeting."], evidence: [] };
  let throttled = true;
  const agent = context.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.href, origin + "/api/agent");
    const input = JSON.parse(options.body);
    assert.equal(input.prompt, question);
    assert.deepEqual(input.market, market);
    assert.deepEqual(input.postContext, { id: root, body: thesis });
    if (throttled) return Response.json({ error: "Odds Agent is busy. Try again in about 2 minutes." },
      { status: 503, headers: { "Retry-After": "120" } });
    return Response.json(answer);
  });
  const mutate = (input, account) => POST(request(input, account?.cookie));
  async function timeline(query, account) {
    const response = await GET(request(undefined, account?.cookie, origin, "?timeline=1" + query));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    return (await response.json()).posts;
  }

  assert.equal((await mutate({ action: "publish", id: root, draft: { type: "Post", body: thesis, market } }, owner)).status, 200);
  assert.deepEqual((await timeline("")).map(({ id, author }) => [id, author]), [[root, owner.profile.handle]]);
  assert.equal((await mutate({ action: "like", id: root, wanted: true })).status, 401);
  for (let repeat = 0; repeat < 2; repeat++) {
    assert.equal((await mutate({ action: "like", id: root, wanted: true }, reader)).status, 200);
  }
  const [liked] = await timeline("", reader);
  const [observed] = await timeline("", owner);
  assert.deepEqual([liked.liked, liked.likes, observed.liked, observed.likes], [true, 1, false, 1]);
  assert.equal((await mutate({ action: "like", id: root, wanted: false }, reader)).status, 200);
  assert.equal((await timeline("", owner))[0].likes, 0);

  assert.equal((await mutate({ action: "publish", id: reply, draft: { type: "Post", body: question, replyTo: root } }, reader)).status, 200);
  assert.deepEqual((await timeline("")).map(({ id, replies }) => [id, replies]), [[root, 1]]);
  const thread = "&thread=" + root;
  assert.deepEqual((await timeline(thread)).map(({ id, author, replyTo }) => [id, author, replyTo]), [
    [root, owner.profile.handle, undefined], [reply, reader.profile.handle, root],
  ]);
  assert.equal((await mutate({ action: "ask", id: reply }, owner)).status, 404);
  assert.equal(agent.mock.callCount(), 0);
  const busy = await mutate({ action: "ask", id: reply }, reader);
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get("Retry-After"), "120");
  assert.match((await busy.json()).error, /try again in about 2 minutes/i);
  assert.equal((await timeline(thread))[1].agent, undefined);
  throttled = false;
  assert.equal((await mutate({ action: "ask", id: reply }, reader)).status, 200);
  assert.equal(agent.mock.callCount(), 2);
  assert.deepEqual((await timeline(thread, owner))[1].agent, answer);
  assert.deepEqual((await timeline(thread))[1].agent, answer);
});

test("a public Agent follow-up receives the preceding turns by the same author and story", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-story-agent-test-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const trader = await chooseHandle(await signIn(wallet()), "story_trader");
  const other = await chooseHandle(await signIn(wallet()), "other_trader");
  const story = { url: "https://example.org/sports", title: "Rivals meet in the final", source: "Example",
    category: "Sports", publishedAt: new Date().toISOString() };
  const first = "@Odds is there a market for the final?";
  const next = "@Odds can you prepare a long on that one?";
  const answer = { title: "About the final", answer: "There is an open contract.", points: [], evidence: [], marketLookup: { query: "the final" } };
  const supplied = [];
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    supplied.push(JSON.parse(options.body));
    return Response.json(answer);
  });
  async function publish(account, body, article) {
    const id = randomUUID();
    const result = await POST(request({ action: "publish", id, draft: { type: "Post", body, story: article } }, account.cookie));
    assert.equal(result.status, 200);
    return id;
  }
  const question = await publish(trader, first, story);
  assert.equal((await POST(request({ action: "ask", id: question }, trader.cookie))).status, 200);
  await publish(other, "@Odds pick a different market", story);
  await publish(trader, "@Odds what changed in crypto?", { ...story, url: "https://example.org/crypto" });
  const followup = await publish(trader, next, story);
  await publish(trader, "@Odds a later reply may not influence this ask", story);
  assert.equal((await POST(request({ action: "ask", id: followup }, trader.cookie))).status, 200);
  assert.equal(supplied[1].prompt, next);
  assert.equal(supplied[1].previousLookup, "the final");
  assert.deepEqual(supplied[1].history, [{ question: first, answer: answer.answer }]);
});

test("deleting a post clears its public content and reactions while preserving other people's replies", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-delete-post-test-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const owner = await chooseHandle(await signIn(wallet()), "delete_owner");
  const reader = await chooseHandle(await signIn(wallet()), "delete_reader");
  const root = randomUUID(), reply = randomUUID();
  const mutate = (input, account) => POST(request(input, account?.cookie));
  const read = async (query, account) => (await GET(request(undefined, account?.cookie, origin, "?" + query))).json();
  const draft = { type: "Post", body: "This text will be removed." };
  const replyText = "@Odds can you explain this post?";
  const photo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPYphmKFTEMpAQA/vY5wTFpfRAAAAAASUVORK5CYII=";
  assert.equal((await mutate({ action: "publish", id: root, draft, image: photo }, owner)).status, 200);
  assert.equal((await mutate({ action: "publish", id: reply, draft: { ...draft, body: replyText, replyTo: root } }, reader)).status, 200);
  assert.equal((await mutate({ action: "like", id: root, wanted: true }, reader)).status, 200);
  assert.equal((await mutate({ action: "delete-post", id: root })).status, 401);
  assert.equal((await mutate({ action: "delete-post", id: root }, reader)).status, 404);
  const started = Promise.withResolvers();
  const finished = Promise.withResolvers();
  context.mock.method(globalThis, "fetch", async () => {
    started.resolve();
    await finished.promise;
    return Response.json({ title: "About this post", answer: draft.body, points: [], evidence: [] });
  });
  const pending = mutate({ action: "ask", id: reply }, reader);
  await started.promise;
  assert.equal((await mutate({ action: "delete-post", id: root }, owner)).status, 200);
  finished.resolve();
  assert.equal((await pending).status, 409);
  assert.deepEqual((await read("timeline=1")).posts, []);
  assert.deepEqual((await read("handle=delete_owner")).posts, []);
  const { posts } = await read("timeline=1&thread=" + root);
  assert.deepEqual(posts.map(({ id, body, author, deleted }) => [id, body, author, deleted]), [
    [root, "", undefined, true], [reply, replyText, reader.profile.handle, undefined],
  ]);
  assert.equal(posts[1].agent, undefined);
  assert.equal((await GET(request(undefined, "", origin, "?image=" + root))).status, 404);
  assert.deepEqual((await read("notifications=1", owner)).items.map(({ kind, post }) => [kind, post]), [["reply", reply]]);
  assert.equal((await mutate({ action: "like", id: root, wanted: true }, reader)).status, 404);
  assert.equal((await mutate({ action: "publish", id: root, draft }, reader)).status, 409);
  assert.equal((await mutate({ action: "delete-post", id: reply }, reader)).status, 200);
  const remaining = (await read("timeline=1&thread=" + root)).posts;
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].replies, 0);
  assert.deepEqual((await read("notifications=1", owner)).items, []);
});

test("public handle search finds new profiles without posts and respects the literal prefix", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-handle-search-test-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  await chooseHandle(await signIn(wallet()), "johnson");
  await chooseHandle(await signIn(wallet()), "johnson_main");
  await chooseHandle(await signIn(wallet()), "johnsonx");
  await signIn(wallet());
  const search = (prefix) => GET(request(undefined, "", origin, "?" + new URLSearchParams({ profileSearch: prefix })));
  for (const [prefix, handles] of [["@JOHNSON", ["johnson", "johnson_main", "johnsonx"]], ["johnson_", ["johnson_main"]], ["nomatch", []]]) {
    assert.deepEqual(await (await search(prefix)).json(), { handles, traders: handles.map((handle) => ({ handle })) });
  }
  assert.equal((await search("_pending")).status, 400);
  assert.equal((await search("johnson%")).status, 400);
});

test("public photos survive a new session and appear on a profile and its posts", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-social-photo-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const signer = wallet();
  const author = await chooseHandle(await signIn(signer), "photo_trader");
  const photo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPYphmKFTEMpAQA/vY5wTFpfRAAAAAASUVORK5CYII=";
  const post = randomUUID();
  const mutate = (value, cookie = author.cookie) => POST(request(value, cookie));
  const read = (search) => GET(request(undefined, "", origin, search));
  assert.equal((await mutate({ action: "profile-photo", image: photo }, "")).status, 401);
  assert.equal((await mutate({ action: "profile-photo", image: photo, expectedProfile: randomUUID() })).status, 409);
  assert.equal((await mutate({ action: "profile-photo", image: photo.replace("image/png", "image/webp") })).status, 400);
  const uploaded = await mutate({ action: "profile-photo", image: photo });
  assert.equal(uploaded.status, 200, await uploaded.clone().text());
  const { profile } = await uploaded.json();
  assert.ok(profile.avatarId);
  assert.equal((await mutate({ action: "publish", id: post, draft: { type: "Post", body: "" } })).status, 400);
  const added = await mutate({ action: "publish", id: post, draft: { type: "Post", body: "" }, image: photo });
  assert.equal(added.status, 200, await added.clone().text());
  assert.equal((await mutate({ action: "publish", id: post, draft: { type: "Post", body: "" }, image: photo })).status, 409);

  const returned = await signIn(signer);
  assert.deepEqual(returned.profile, profile);
  assert.equal(returned.onboarding, undefined);
  const publicProfile = await (await read("?handle=photo_trader&profileActivity=posts")).json();
  assert.equal(publicProfile.avatarId, profile.avatarId);
  assert.deepEqual((await (await read("?profileSearch=photo")).json()).traders, [{ handle: profile.handle, avatarId: profile.avatarId }]);
  const { posts } = await (await read("?timeline=1")).json();
  assert.deepEqual(posts.map(({ id, imageId, authorAvatarId }) => [id, imageId, authorAvatarId]), [[post, post, profile.avatarId]]);
  for (const id of [post, profile.avatarId]) {
    const image = await read("?image=" + id);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("Content-Type"), "image/webp");
    assert.equal(image.headers.get("X-Content-Type-Options"), "nosniff");
    const bytes = Buffer.from(await image.arrayBuffer());
    assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
  }
  const removed = await mutate({ action: "profile-photo", image: null });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).profile.avatarId, undefined);
  assert.equal((await read("?image=" + profile.avatarId)).status, 404);
  assert.equal((await read("?image=" + post)).status, 200);
});

test("a video-only post publishes once and provides byte ranges for seeking and a cover image", {
  skip: ["ffmpeg", "ffprobe"].some((command) => spawnSync(command, ["-version"], { windowsHide: true }).status !== 0)
    ? "FFmpeg is required for video processing." : false,
}, async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-social-video-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const seed = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=size=64x48:rate=10:duration=1",
    "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1"], { windowsHide: true });
  assert.equal(seed.status, 0, seed.stderr.toString());
  const clip = "data:video/mp4;base64," + seed.stdout.toString("base64");
  const author = await chooseHandle(await signIn(wallet()), "video_trader");
  const id = randomUUID();
  const data = { action: "publish", id, draft: { type: "Post", body: "" }, video: clip };
  const get = (range) => GET(new Request(origin + "/api/account?video=" + id, { headers: range ? { Range: range } : {} }));
  assert.equal((await POST(request(data))).status, 401);
  assert.equal((await POST(request({ ...data, image: clip }, author.cookie))).status, 400);
  assert.equal((await POST(request({ ...data, video: "data:video/mp4;base64,dGVzdA==" }, author.cookie))).status, 400);
  assert.equal((await get()).status, 404);
  const published = await POST(request(data, author.cookie));
  assert.equal(published.status, 200, await published.clone().text());
  assert.equal((await POST(request(data, author.cookie))).status, 200);
  const timeline = await (await GET(request(undefined, "", origin, "?timeline=1"))).json();
  assert.deepEqual(timeline.posts.map((post) => [post.id, post.videoId, post.imageId]), [[id, id, undefined]]);
  const cover = await GET(request(undefined, "", origin, "?image=" + id));
  assert.equal(cover.headers.get("Content-Type"), "image/webp");
  assert.equal(Buffer.from(await cover.arrayBuffer()).toString("ascii", 8, 12), "WEBP");
  const whole = await get();
  const bytes = Buffer.from(await whole.arrayBuffer());
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("Content-Type"), "video/mp4");
  assert.equal(whole.headers.get("Accept-Ranges"), "bytes");
  assert.equal(bytes.toString("ascii", 4, 8), "ftyp");
  for (const [header, start, end] of [["bytes=1-8", 1, 8], ["bytes=9-", 9, bytes.length - 1], ["bytes=-8", bytes.length - 8, bytes.length - 1]]) {
    const range = await get(header);
    assert.equal(range.status, 206);
    assert.equal(range.headers.get("Content-Range"), `bytes ${start}-${end}/${bytes.length}`);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(start, end + 1));
  }
  const outside = await get("bytes=" + bytes.length + "-");
  assert.equal(outside.status, 416);
  assert.equal(outside.headers.get("Content-Range"), "bytes */" + bytes.length);
});

test("the account relay forwards a video range and keeps the public response free of session cookies", async (context) => {
  const secret = "fixture-for-the-private-account-relay";
  configure(context, { ODDS_POSITION_ORIGIN: origin, ODDS_POSITION_SERVER_TOKEN: secret, ODDS_POSITION_SERVER_URL: "https://service.example" });
  const video = randomUUID();
  context.mock.method(globalThis, "fetch", async (url, options) => {
    assert.deepEqual([...url.searchParams], [["video", video]]);
    assert.equal(options.headers.get("Range"), "bytes=0-1");
    assert.equal(options.headers.get("Authorization"), "Bearer " + secret);
    assert.equal(options.headers.get("Cookie"), null);
    return new Response(new Uint8Array([4, 8]), { status: 206, headers: {
      "Content-Type": "video/mp4", "Content-Range": "bytes 0-1/2048", "Accept-Ranges": "bytes",
      "Content-Length": "2", "Set-Cookie": "__Host-odds-profile-session=" + "a".repeat(43),
    } });
  });
  const response = await forwardPositionRequest(new Request(origin + "/api/account?video=" + video + "&unexpected=1", {
    headers: { Host: "odds.example", Range: "bytes=0-1", Cookie: "__Host-odds-profile-session=" + "b".repeat(43) },
  }), "/api/account");
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("Content-Range"), "bytes 0-1/2048");
  assert.equal(response.headers.get("Accept-Ranges"), "bytes");
  assert.equal(response.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal(response.headers.has("Set-Cookie"), false);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([4, 8]));
});

test("trader profiles show durable counts and separate public activity", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-profile-activity-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const trader = await chooseHandle(await signIn(wallet()), "profile_trader");
  const fan = await chooseHandle(await signIn(wallet()), "profile_fan");
  const mutate = (input, actor = trader) => POST(request(input, actor.cookie));
  const follow = (source, following, actor = trader) => mutate({ action: "follow", source, following }, actor);
  const publish = async (draft) => {
    const id = randomUUID();
    assert.equal((await mutate({action:"publish", id, draft})).status, 200);
    return id;
  };
  const market = { venue:"Kalshi", id:"KXTEST", title:"Will the event happen?", outcome:"Yes" };
  const signature = "5pWyvy8ZoKKVB3NgS5aPuxdyanb3qzYUCkJ6GhEW6X58WQexNzzrUQQsmCqBfCpT1HCAK1tkQRHS8JiS5wXKBpwy";
  const post = await publish({ type:"Post", body:"One post" });
  const reply = await publish({ type:"Post", body:"One reply", replyTo:post });
  const thesis = await publish({ type:"Forecast", body:"The reason for my forecast", attachment:{ market, rulesVersion:"a".repeat(64), probability:55 } });
  const bet = await publish({ type:"Post", body:"", market, fill:"oddsfill1.d.k.KXTEST." + signature });
  const legacyBet = await publish({ type:"Post", body:"My old fill https://odds.example/?view=agent#fill=oddsfill1.d.k.KXTEST." + signature });
  const profile = async (handle, tab) => {
    const response = await GET(request(undefined, "", origin, "?" + new URLSearchParams({handle,profileActivity:tab})));
    assert.equal(response.status,200);
    return response.json();
  };
  assert.equal((await follow("@profile_trader",true,fan)).status,200);
  assert.equal((await follow("BBC",true)).status,200);
  assert.equal((await follow("@profile_fan",true)).status,200);
  for (const [tab, ids] of [["posts",[post]],["replies",[reply]],["theses",[thesis]],["bets",[bet,legacyBet]]]) {
    const result = await profile("profile_trader",tab);
    assert.deepEqual([result.followers,result.following],[1,1]);
    assert.deepEqual(new Set(result.posts.map(item=>item.id)), new Set(ids));
    assert.equal(result.wallet,undefined);
  }
  assert.equal((await mutate({action:"handle",handle:"renamed_trader"})).status,200);
  assert.equal((await profile("renamed_trader","posts")).followers,1);
  const renewed = await (await GET(request(undefined,fan.cookie))).json();
  assert.deepEqual(renewed.following,["@renamed_trader"]);
  assert.equal((await follow("@renamed_trader",false,fan)).status,200);
  assert.equal((await profile("renamed_trader","posts")).followers,0);
});

test("profile connection lists match their counts and keep publisher subscriptions private", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-profile-connections-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const trader = await chooseHandle(await signIn(wallet()), "profile_trader");
  const fan = await chooseHandle(await signIn(wallet()), "profile_fan");
  const follow = (actor, source, following = true) => POST(request({ action: "follow", source, following }, actor.cookie));
  const read = (params = {}, viewer) => GET(request(undefined, viewer?.cookie ?? "", origin,
    "?" + new URLSearchParams({ handle: "profile_trader", ...params })));

  assert.equal((await follow(fan, "@profile_trader")).status, 200);
  assert.equal((await follow(trader, "@profile_fan")).status, 200);
  const publishers = Array.from({ length: 30 }, (_, index) => `Publisher ${String(index).padStart(2, "0")}`);
  for (const publisher of publishers) assert.equal((await follow(trader, publisher)).status, 200);

  const followers = await read({ connections: "followers" });
  assert.equal(followers.status, 200);
  assert.equal(followers.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await followers.json(), { items: [{ source: "@profile_fan" }], next: null });
  for (const viewer of [undefined, fan]) {
    assert.equal((await (await read({}, viewer)).json()).following, 1);
    assert.deepEqual(await (await read({ connections: "following" }, viewer)).json(),
      { items: [{ source: "@profile_fan" }], next: null });
  }
  assert.equal((await (await read({}, trader)).json()).following, 31);
  const first = await (await read({ connections: "following" }, trader)).json();
  assert.equal(first.items.length, 30);
  assert.deepEqual(first.items.map(({ source }) => source), ["@profile_fan", ...publishers.slice(0, 29)]);
  assert.equal(first.next, "Publisher 28");
  assert.deepEqual(await (await read({ connections: "following", after: first.next }, trader)).json(),
    { items: [{ source: "Publisher 29" }], next: null });
  assert.equal((await read({ connections: "other" })).status, 400);
  assert.equal((await read({ connections: "followers", after: "x".repeat(81) })).status, 400);
  assert.equal((await follow(fan, "@profile_trader", false)).status, 200);
  assert.deepEqual(await (await read({ connections: "followers" })).json(), { items: [], next: null });
});

test("follows, likes and replies reach only the recipient’s notification inbox", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-notifications-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const trader = await chooseHandle(await signIn(wallet()), "notice_trader");
  const fan = await chooseHandle(await signIn(wallet()), "notice_fan");
  const mutate = (input, actor) => POST(request(input,actor.cookie));
  const inbox = (actor) => GET(request(undefined,actor?.cookie ?? "",origin,"?notifications=1"));
  const publish = async (body, actor, replyTo) => {
    const id = randomUUID();
    assert.equal((await mutate({action:"publish",id,draft:{type:"Post",body,replyTo}},actor)).status,200);
    return id;
  };
  const post = await publish("Market note",trader);
  const photo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPYphmKFTEMpAQA/vY5wTFpfRAAAAAASUVORK5CYII=";
  const avatar = await mutate({ action: "profile-photo", image: photo }, fan);
  assert.equal(avatar.status, 200);
  const { profile: { avatarId } } = await avatar.json();
  assert.ok(avatarId);
  const follow = {action:"follow",source:"@notice_trader",following:true};
  const like = {action:"like",id:post,wanted:true};
  for (let repeat=0; repeat<2; repeat++) {
    assert.equal((await mutate(follow,fan)).status,200);
    assert.equal((await mutate(like,fan)).status,200);
  }
  assert.equal((await mutate(like,trader)).status,200);
  const reply = await publish("I checked the published rule.",fan,post);
  assert.equal((await inbox()).status,401);
  const accountInbox = async (actor) => {
    const response = await inbox(actor);
    assert.equal(response.status,200);
    return response.json();
  };
  let notice = await accountInbox(trader);
  assert.equal(notice.unread,3);
  assert.deepEqual(notice.items.map(({kind,actor,post})=>[kind,actor,post]),
    [["reply","notice_fan",reply],["like","notice_fan",post],["follow","notice_fan",null]]);
  assert.ok(notice.items.every(({ actorAvatarId }) => actorAvatarId === avatarId));
  assert.deepEqual((await accountInbox(fan)).items,[]);
  const readThrough = notice.items[0].id;
  const newReply = await publish("Here’s the exact date.",fan,post);
  assert.equal((await mutate({action:"read-notifications",through:readThrough},trader)).status,200);
  notice = await accountInbox(trader);
  assert.equal(notice.unread,1);
  assert.equal(notice.items[0].post,newReply);
  assert.equal(notice.items[0].read,false);
  assert.ok(notice.items.slice(1).every(item=>item.read));
  assert.equal((await mutate({action:"read-notifications",id:notice.items[0].id},fan)).status,200);
  assert.equal((await accountInbox(trader)).unread,1);
  assert.equal((await mutate({action:"read-notifications",id:notice.items[0].id},trader)).status,200);
  assert.equal((await accountInbox(trader)).unread,0);
  assert.equal((await mutate({ ...like,wanted:false },fan)).status,200);
  assert.ok((await accountInbox(trader)).items.every(item=>item.kind!=="like"));
});

test("existing follows, likes and replies enter the inbox once as read", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-inbox-migration-"));
  const database = join(directory, "accounts.sqlite");
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: database, ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const trader = await chooseHandle(await signIn(wallet()), "existing_writer");
  const fan = await chooseHandle(await signIn(wallet()), "existing_reader");
  const post = randomUUID();
  const reply = randomUUID();
  const created = "2026-12-03T10:00:00.000Z";
  const legacy = new DatabaseSync(database);
  try {
    legacy.exec(`
      DROP TRIGGER alert_follow;
      DROP TRIGGER clear_follow_alert;
      DROP TRIGGER alert_like;
      DROP TRIGGER clear_like_alert;
      DROP TRIGGER alert_reply;
      DROP TABLE social_notifications;
      DROP TABLE account_migrations;
    `);
    const add = legacy.prepare("INSERT INTO posts(id, account, draft, created) VALUES (?, ?, ?, ?)");
    add.run(post, trader.profile.id, JSON.stringify({ type: "Post", body: "Market update" }), created);
    add.run(reply, fan.profile.id, JSON.stringify({ type: "Post", body: "Earlier reply", replyTo: post }), created);
    legacy.prepare("INSERT INTO post_likes VALUES (?, ?)").run(post, fan.profile.id);
    legacy.prepare("INSERT INTO follows VALUES (?, ?)").run(fan.profile.id, "@existing_writer");
  } finally {
    legacy.close();
  }
  const inbox = async () => {
    const response = await GET(request(undefined, trader.cookie, origin, "?notifications=1"));
    assert.equal(response.status, 200);
    return response.json();
  };
  const migrated = await inbox();
  assert.equal(migrated.unread, 0);
  assert.deepEqual(migrated.items.map(({ kind, post, createdAt, read }) => [kind, post, createdAt, read]),
    [["reply", reply, created, true], ["like", post, null, true], ["follow", null, null, true]]);
  assert.deepEqual(await inbox(), migrated);
});

test("the account relay passes profile cookies alone and protects position requests from them", async (context) => {
  const secret = "fixture-for-the-private-account-relay";
  configure(context, { ODDS_POSITION_ORIGIN: origin, ODDS_POSITION_SERVER_TOKEN: secret, ODDS_POSITION_SERVER_URL: "https://service.example" });
  const accountToken = "a".repeat(43);
  const upstream = context.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers.get("Authorization"), "Bearer " + secret);
    assert.equal(options.headers.get("Cookie"), url.pathname === "/api/account" ? "__Host-odds-profile-session=" + accountToken : null);
    const headers = new Headers();
    headers.append("Set-Cookie", "unrelated=secret; HttpOnly");
    headers.append("Set-Cookie", "__Host-odds-profile-session=" + accountToken + "; HttpOnly; Secure");
    return Response.json({}, { headers });
  });
  const supplied = "__Host-odds-profile-session=" + accountToken + "; unrelated=secret";
  const result = await forwardPositionRequest(request(undefined, supplied, origin, "?handle=first_trader"), "/api/account");
  assert.equal(upstream.mock.calls[0].arguments[0].searchParams.get("handle"), "first_trader");
  assert.equal(result.headers.getSetCookie().length, 1);
  assert.match(result.headers.getSetCookie()[0], /^__Host-odds-profile-session=/);
  const post = randomUUID();
  await forwardPositionRequest(request(undefined, supplied, origin, "?timeline=1&thread=" + post + "&unexpected=1"), "/api/account");
  assert.deepEqual([...upstream.mock.calls[1].arguments[0].searchParams], [["timeline", "1"], ["thread", post]]);
  const stories = ["https://example.org/news/first", "https://example.org/news/second"];
  const query = new URLSearchParams([["storyStats", "1"], ...stories.map((story) => ["story", story])]);
  await forwardPositionRequest(request(undefined, supplied, origin, "?" + query), "/api/account");
  assert.deepEqual(upstream.mock.calls[2].arguments[0].searchParams.getAll("story"), stories);
  assert.equal(upstream.mock.calls[2].arguments[0].searchParams.get("storyStats"), "1");
  await forwardPositionRequest(request(undefined, supplied, origin, "?profileSearch=john&unexpected=1"), "/api/account");
  assert.deepEqual([...upstream.mock.calls[3].arguments[0].searchParams], [["profileSearch", "john"]]);
  await forwardPositionRequest(request(undefined, supplied, origin, "?handle=first_trader&profileActivity=bets"), "/api/account");
  assert.deepEqual([...upstream.mock.calls[4].arguments[0].searchParams], [["handle","first_trader"],["profileActivity","bets"]]);
  await forwardPositionRequest(request(undefined, supplied, origin, "?notifications=1"), "/api/account");
  assert.deepEqual([...upstream.mock.calls[5].arguments[0].searchParams], [["notifications","1"]]);
  await forwardPositionRequest(request(undefined, supplied, origin, "?handle=first_trader&connections=following&after=BBC&unexpected=1"), "/api/account");
  assert.deepEqual([...upstream.mock.calls[6].arguments[0].searchParams], [["handle", "first_trader"], ["connections", "following"], ["after", "BBC"]]);
  const position = await forwardPositionRequest(request({ action: "review" }, supplied), "/api/local-position");
  assert.deepEqual(position.headers.getSetCookie(), []);
});
