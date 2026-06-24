import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isRoutePublic, LAUNCH_HOME } from "@/lib/featureFlags";

/**
 * Launch-mode route guard. Hidden modules stay fully built and reachable the
 * instant NEXT_PUBLIC_LUMARE_LAUNCH_MODE is flipped off — this only redirects
 * direct navigation while the flag is on. See lib/featureFlags.ts.
 */
export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isRoutePublic(pathname)) {
    return NextResponse.next();
  }

  const url = request.nextUrl.clone();
  url.pathname = LAUNCH_HOME;
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)"],
};
