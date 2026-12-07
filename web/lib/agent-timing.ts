export const agentRequestTimeout = 26_000;
export const agentClientTimeout = 30_000;
export const agentRoutingTimeout = 9_000;

export function agentBusyMessage(seconds: number | null) {
  if (seconds === null) return "Odds Agent is busy. Try again shortly.";
  if (seconds === 0) return "Odds Agent is busy. Try again now.";
  const [count, unit] = seconds >= 3600 ? [Math.ceil(seconds / 3600), "hour"]
    : seconds >= 60 ? [Math.ceil(seconds / 60), "minute"] : [seconds, "second"];
  return `Odds Agent is busy. Try again in ${seconds >= 60 ? "about " : ""}${count} ${unit}${count === 1 ? "" : "s"}.`;
}
