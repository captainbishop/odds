import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  assert.equal(response.status, 200);
  const session = response.headers.getSetCookie().find((value) => value.startsWith("__Host-odds-profile-session="));
  return { ...attempt, cookie: session.split(";", 1)[0], profile: (await response.json()).profile };
}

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
  const signed = await finish(jwt());
  assert.equal(signed.status, 200);
  const session = signed.headers.getSetCookie().find((value) => value.startsWith("__Host-odds-profile-session="));
  assert.match(session, /; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
  const cookie = session.split(";", 1)[0];
  const { profile } = await signed.json();
  assert.deepEqual((await (await GET(request(undefined, cookie))).json()).profile, profile);
  assert.deepEqual((await (await finish(jwt())).json()).profile, profile);
  const different = jwt({ sub: "did:privy:verified-user-2" });
  assert.equal((await finish(different, cookie)).status, 409);
  assert.notEqual((await (await finish(different)).json()).profile.id, profile.id);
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
  const signed = await login(keys[1], appId);
  assert.equal(signed.status, 200);
  const again = await login(keys[0], appId);
  assert.equal(again.status, 200);
  assert.equal((await signed.json()).profile.id, (await again.json()).profile.id);
  assert.equal((await login(keys[1], "other-app")).status, 401);
  assert.equal(readKeys.mock.calls.length, 1);
});

test("wallet sign-in is single use, stable across sessions and isolates profile data", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-profile-test-"));
  context.after(() => rmSync(join(directory, "accounts.sqlite"), { force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const trader = wallet(), other = wallet();
  assert.equal((await POST(request({ action: "solana-start", address: trader.address }, "", "https://other.example"))).status, 403);
  const proof = await signing(trader);
  assert.equal((await POST(request(proof.final))).status, 401);
  const owner = await signIn(trader);
  const second = await signIn(other);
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
  assert.equal(publiclyVisible.following, undefined);
});

test("traders can discover, like and reply to another trader's post", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "odds-timeline-test-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  configure(context, { ODDS_ACCOUNT_DB: join(directory, "accounts.sqlite"), ODDS_ACCOUNT_ORIGIN: origin, ODDS_POSITION_SERVER_URL: "", ODDS_POSITION_SERVER_TOKEN: "" });
  const owner = await signIn(wallet()), reader = await signIn(wallet());
  const root = randomUUID(), reply = randomUUID();
  const market = { venue: "Kalshi", id: "FIXTURE-RATE", title: "Will rates fall?", outcome: "Yes" };
  const thesis = "Watching the December meeting";
  const question = "@Odds What would invalidate this thesis?";
  const answer = { title: "Check the resolution date", points: ["The contract uses the December meeting."], evidence: [] };
  const agent = context.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.href, origin + "/api/agent");
    const input = JSON.parse(options.body);
    assert.equal(input.prompt, question);
    assert.deepEqual(input.market, market);
    assert.deepEqual(input.postContext, { id: root, body: thesis });
    assert.equal(input.routeTrade, true);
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
  assert.equal((await mutate({ action: "ask", id: reply }, reader)).status, 200);
  assert.equal(agent.mock.callCount(), 1);
  assert.deepEqual((await timeline(thread, owner))[1].agent, answer);
  assert.deepEqual((await timeline(thread))[1].agent, answer);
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
  const position = await forwardPositionRequest(request({ action: "review" }, supplied), "/api/local-position");
  assert.deepEqual(position.headers.getSetCookie(), []);
});
