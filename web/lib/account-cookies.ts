export const sessionCookie = "odds-profile-session";
export const challengeCookie = "odds-profile-challenge";
const names = new Set([sessionCookie, challengeCookie, "__Host-" + sessionCookie, "__Host-" + challengeCookie]);

export function accountCookies(header: string | null) {
  return header?.split(";").map((part) => part.trim()).filter((part) =>
    names.has(part.split("=", 1)[0]) && /^[^=]+=[A-Za-z0-9_-]{43}$/.test(part)).join("; ") ?? "";
}

export function isAccountSetCookie(header: string) {
  return names.has(header.split("=", 1)[0]);
}
