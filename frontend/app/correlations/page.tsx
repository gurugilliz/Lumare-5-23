/**
 * /correlations — retired route. Merged into /intel during the depth pass.
 *
 * A correlation matrix + sector flow is CONTEXT for signal analysis, not a
 * standalone decision surface. Rather than keep it as its own route that a
 * user has to discover separately, the correlation analytics should live
 * inside /intel as a secondary tab. This redirect preserves bookmarks.
 *
 * TODO: port the synthetic correlation matrix + historical events tabs
 * into /intel as a "Correlation & Regimes" section. For now the route
 * simply redirects so the nav is clean.
 */
import { redirect } from "next/navigation";

export default function CorrelationsRedirect() {
  redirect("/intel");
}
