import { importSPKI, jwtVerify } from "jose";
import { privyAppId } from "./privy-config.ts";

export function privyVerification() {
  const appId = privyAppId();
  const key = process.env.PRIVY_VERIFICATION_KEY?.trim().replaceAll("\\n", "\n");
  return appId && key ? { appId, key } : null;
}

export async function verifyPrivyAccessToken(accessToken: string, { appId, key }: NonNullable<ReturnType<typeof privyVerification>>) {
  try {
    const signingKey = await importSPKI(key, "ES256");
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
