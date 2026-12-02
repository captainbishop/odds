export const count = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
export const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
export const money = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4,
});
const price = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
export const cents = (value: number | null) => value === null ? "—" : price.format(value * 100) + "¢";

export function relativeTime(then: string, now: number) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(then)) / 60_000));
  if (minutes === 0) return "now";
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? hours + "h" : Math.floor(hours / 24) + "d";
}

export function clock(time: string | number) {
  return new Intl.DateTimeFormat("en-GB", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short",
  }).format(new Date(time));
}
