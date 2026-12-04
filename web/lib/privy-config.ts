export function privyAppId() {
  const appId = process.env.PRIVY_APP_ID?.trim();
  return appId && /^[a-zA-Z0-9_-]{8,128}$/.test(appId) ? appId : undefined;
}
