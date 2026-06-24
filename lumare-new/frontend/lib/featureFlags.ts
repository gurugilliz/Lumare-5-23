/**
 * Central feature-flag config for the two-module launch (Lumare /flow + /options).
 *
 * Invariant: nothing is deleted. Every other route stays in the repo, still
 * builds, and is fully restorable by flipping NEXT_PUBLIC_LUMARE_LAUNCH_MODE
 * to "false" — only its nav entry and direct navigation are gated while the
 * flag is on. See PROGRESS.md for the launch plan this supports.
 */

export const PUBLIC_LAUNCH_MODE =
  process.env.NEXT_PUBLIC_LUMARE_LAUNCH_MODE !== "false";

/** Routes reachable without a redirect while launch mode is on. */
export const PUBLIC_ROUTES = ["/flow", "/options", "/login", "/settings"] as const;

/** Where a hidden/guarded route sends a visitor during launch mode. */
export const LAUNCH_HOME = "/flow";

/**
 * Whether the /options paid subscription gate is enforced. OFF by default
 * pre-launch — no waitlist/paying users yet, founder/cofounder are still
 * dialing the scanner in and want it freely viewable for hype-building.
 * Flip NEXT_PUBLIC_LUMARE_OPTIONS_PAYWALL to "true" once ready to charge for
 * it. The backend mirrors this via LUMARE_OPTIONS_GATE_ENABLED — keep both
 * env vars in sync (see PROGRESS.md and .env.example).
 */
export const OPTIONS_PAYWALL_ENABLED =
  process.env.NEXT_PUBLIC_LUMARE_OPTIONS_PAYWALL === "true";

function matchesRoute(pathname: string, route: string): boolean {
  return pathname === route || pathname.startsWith(`${route}/`);
}

/** True if `pathname` should render normally (no redirect, no nav-hiding). */
export function isRoutePublic(pathname: string): boolean {
  if (!PUBLIC_LAUNCH_MODE) return true;
  return PUBLIC_ROUTES.some((route) => matchesRoute(pathname, route));
}

/** True if a nav item's href should be shown in Sidebar/MobileNav. */
export function isLaunchVisible(href: string): boolean {
  return isRoutePublic(href);
}
