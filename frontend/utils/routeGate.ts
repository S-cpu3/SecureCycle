export function gateRedirect(
  route: string | undefined,
  isUnlocked: boolean,
  isDuress: boolean,
  hasDecoyData = false
): string | null {
  const onLockScreen = route === "lock";

  if (isDuress && !hasDecoyData) {
    return route === "decoy" ? null : "/decoy";
  }

  if (!isUnlocked && !hasDecoyData) {
    return onLockScreen ? null : "/lock";
  }

  return (hasDecoyData && route === "db-debug") || route === "decoy" || onLockScreen || route === "index" || route === undefined
    ? "/(tabs)"
    : null;
}
