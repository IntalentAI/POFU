import { db } from "./db";
import { linkTokenState, tokenWorthLookingUp } from "./link-tokens";

// Database lookups for tokenised links. Every portal and welcome route goes through these.

export { tokenWorthLookingUp };

/** Whether a candidate's joining-page link may be used (not revoked or expired). */
export function portalLinkUsable(token: string, c: { joiningDate: Date; portalTokenRevokedAt: Date | null }) {
  return linkTokenState(token, { joiningDate: c.joiningDate, revokedAt: c.portalTokenRevokedAt }) === "ok";
}

/** The candidate for a joining-page token, or null if the link is invalid, revoked or expired. */
export async function candidateForPortalToken(token: string) {
  if (!tokenWorthLookingUp(token)) return null;
  const c = await db.candidate.findUnique({ where: { portalToken: token } });
  return c && portalLinkUsable(token, c) ? c : null;
}

/** The welcome request for a manager link, or null if the link is invalid, revoked or expired. */
export async function welcomeForToken(token: string) {
  if (!tokenWorthLookingUp(token)) return null;
  const w = await db.welcomeMessage.findUnique({ where: { token }, include: { candidate: { include: { org: true } } } });
  if (!w) return null;
  return linkTokenState(token, { joiningDate: w.candidate.joiningDate, revokedAt: w.revokedAt }) === "ok" ? w : null;
}
