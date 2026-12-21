// Deciding which candidate an inbound channel message belongs to. Pure functions here;
// database access is in api-auth.ts (findCandidateByContact).

export type InboundChannel = "whatsapp" | "sms" | "email";

export type ContactRow = { id: string; orgId: string; email: string | null; phone: string | null; offerAcceptedAt: Date };

export type MatchResult =
  | { kind: "match"; candidateId: string; orgId: string }
  | { kind: "none" }
  | { kind: "ambiguous"; candidateIds: string[]; reason: string };

export const digitsOf = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

/** Normalise a receiving number/address the way ChannelEndpoint.address is stored. */
export function normaliseEndpoint(channel: InboundChannel, address: string) {
  const a = address.trim().replace(/^whatsapp:/i, "");
  if (channel === "email") {
    const m = a.toLowerCase().match(/[^<\s"]+@[^>\s"]+/);
    if (m) return m[0];
    return a.toLowerCase().startsWith("@") ? a.toLowerCase() : "";
  }
  return digitsOf(a);
}

/** Lookup keys for a receiving address: the address itself and, for email, its @domain. */
export function endpointKeys(channel: InboundChannel, address: string | null | undefined) {
  if (!address) return [];
  const n = normaliseEndpoint(channel, address);
  if (!n) return [];
  if (channel === "email" && n.includes("@") && !n.startsWith("@")) return [n, n.slice(n.indexOf("@"))];
  return [n];
}

/**
 * Pick the candidate an inbound message belongs to. Only candidates in `receivingOrgId`
 * are considered when the receiving number/address is registered to a workspace. A
 * message that could belong to candidates in more than one workspace, or to several
 * different phone numbers, is never attached.
 */
export function matchInbound(rows: ContactRow[], contact: { phone?: string; email?: string }, receivingOrgId: string | null): MatchResult {
  const pool = receivingOrgId ? rows.filter((r) => r.orgId === receivingOrgId) : rows;
  let matches: ContactRow[] = [];
  let tailOnly = false;

  if (contact.email) {
    const email = contact.email.trim().toLowerCase();
    matches = pool.filter((r) => (r.email ?? "").trim().toLowerCase() === email);
  } else {
    const digits = digitsOf(contact.phone);
    if (digits.length < 7) return { kind: "none" };
    const exact = pool.filter((r) => digitsOf(r.phone) === digits);
    if (exact.length) matches = exact;
    else {
      const tail = digits.slice(-10);
      matches = pool.filter((r) => {
        const d = digitsOf(r.phone);
        return d.length >= 7 && (d.endsWith(tail) || digits.endsWith(d.slice(-10)));
      });
      tailOnly = true;
    }
  }

  if (!matches.length) return { kind: "none" };
  const ids = matches.map((m) => m.id);
  if (new Set(matches.map((m) => m.orgId)).size > 1) {
    return { kind: "ambiguous", candidateIds: ids, reason: "Sender matches candidates in more than one workspace" };
  }
  if (tailOnly && new Set(matches.map((m) => digitsOf(m.phone))).size > 1) {
    return { kind: "ambiguous", candidateIds: ids, reason: "Sender's number partly matches several different candidate numbers" };
  }
  // Same person enrolled more than once in one workspace (e.g. a re-hire): the latest offer.
  const best = [...matches].sort((a, b) => b.offerAcceptedAt.getTime() - a.offerAcceptedAt.getTime())[0];
  return { kind: "match", candidateId: best.id, orgId: best.orgId };
}

/** The single workspace that owns the receiving endpoint(s), or null (unknown or conflicting). */
export function owningOrg(endpoints: { orgId: string }[]): { orgId: string | null; conflict: boolean } {
  const orgs = new Set(endpoints.map((e) => e.orgId));
  if (orgs.size === 1) return { orgId: [...orgs][0], conflict: false };
  return { orgId: null, conflict: orgs.size > 1 };
}
