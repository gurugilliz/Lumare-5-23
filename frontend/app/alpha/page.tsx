/**
 * /alpha — retired route. Merged into /discover during the depth pass.
 *
 * /alpha's original content (congressional trades, insider Form 4 filings,
 * float analysis) overlapped heavily with /discover (options flow, alpha
 * feed, screener, stress-tests). Rather than maintain two routes that
 * answer the same user question ("where's the edge today?"), /alpha now
 * redirects to /discover.
 *
 * This file exists only to preserve existing bookmarks + external links.
 * If you land here from a redirect, you should immediately flow to
 * /discover without seeing any intermediate UI.
 */
import { redirect } from "next/navigation";

export default function AlphaRedirect() {
  redirect("/discover");
}
