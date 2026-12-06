import { isAddress } from "@solana/kit";
import { createRemoteJWKSet, importSPKI, jwtVerify } from "jose";
import type { JWTVerifyGetKey } from "jose";
import { privyAppId } from "./privy-config.ts";

let cachedKeys: { appId: string; resolve: JWTVerifyGetKey } | undefined;

function publicKeys(appId: string) {
  if (cachedKeys?.appId === appId) return cachedKeys.resolve;
  const url = new URL("/v1/apps/" + encodeURIComponent(appId) + "/jwks.json", "https://api.privy.io");
  const resolve = createRemoteJWKSet(url, { timeoutDuration: 4_000 });
  cachedKeys = { appId, resolve };
  return resolve;
}

export function privyVerification() {
  const appId = privyAppId();
  const key = process.env.PRIVY_VERIFICATION_KEY?.trim().replaceAll("\\n", "\n");
  return appId ? { appId, key } : null;
}

export async function verifyPrivyAccessToken(accessToken: string, { appId, key }: NonNullable<ReturnType<typeof privyVerification>>) {
  try {
    const signingKey: JWTVerifyGetKey = key ? () => importSPKI(key, "ES256") : publicKeys(appId);
    const { payload } = await jwtVerify(accessToken, signingKey, {
      issuer: "privy.io",
      audience: appId,
      algorithms: ["ES256"],
      requiredClaims: ["sub", "exp", "iat", "sid"],
      maxTokenAge: "1h",
      clockTolerance: 5,
    });
    return typeof payload.sub === "string" && /^did:privy:[a-zA-Z0-9_-]{8,128}$/.test(payload.sub) &&
      typeof payload.sid === "string" && payload.sid.length > 0 ? appId + ":" + payload.sub : null;
  } catch {
    return null;
  }
}

export async function readPrivyWallets(accessToken: string, appId: string, subject: string, origin: string) {
  try {
    // Privy uses this read-only endpoint for user.refreshUser().
    const response = await fetch("https://auth.privy.io/api/v1/users/me", {
      headers: { Authorization: "Bearer " + accessToken, "privy-app-id": appId, Origin: origin },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return null;
    const { user } = await response.json();
    if (typeof user?.id !== "string" || appId + ":" + user.id !== subject || !Array.isArray(user.linked_accounts)) return null;
    const embedded = new Set<string>();
    const verified = new Set<string>();
    for (const account of user.linked_accounts) {
      if (account?.type !== "wallet" || account.chain_type !== "solana" || typeof account.address !== "string" || !isAddress(account.address)) continue;
      if (account.wallet_client_type === "privy" && account.connector_type === "embedded") {
        embedded.add(account.address);
        verified.add(account.address);
      } else if (Number.isSafeInteger(account.verified_at) && account.verified_at > 0) verified.add(account.address);
    }
    return { embedded, verified };
  } catch {
    return null;
  }
}
