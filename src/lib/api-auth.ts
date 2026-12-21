import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "./db";
import { FLAGS, flag } from "./flags";
import { endpointKeys, matchInbound, owningOrg, type InboundChannel } from "./inbound-routing";

/** Resolve the organization for an integration API request (Authorization: Bearer <api key>). */
export async function authenticateApi(req: Request) {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const key = await db.apiKey.findUnique({
    where: { keyHash: crypto.createHash("sha256").update(token).digest("hex") },
    include: { org: true },
  });
  if (!key) return null;
  await db.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
  return key.org;
}

export const unauthorized = () => NextResponse.json({ error: "Invalid or missing API key" }, { status: 401 });
export const badRequest = (error: string, details?: unknown) => NextResponse.json({ error, details }, { status: 400 });

type Receiving = { channel: InboundChannel; addresses: (string | null | undefined)[]; body?: string };

async function logForReview(orgId: string | null, channel: string, from: string, to: string | null, body: string, reason: string, candidateIds: string[] = []) {
  console.warn(`[inbound] ${channel} message held for review (${reason})${orgId ? ` in workspace ${orgId}` : ""}`);
  await db.inboundReview.create({
    data: { orgId, channel, fromAddress: from.slice(0, 200), toAddress: to?.slice(0, 200) ?? null, body: body.slice(0, 2000), reason, candidateIds: JSON.stringify(candidateIds) },
  }).catch((err: Error) => console.error("[inbound] could not record review item:", err.message));
}

/**
 * Find the candidate a channel message belongs to, within the workspace that owns the
 * number/address it was sent to. Messages that can't be attached to exactly one candidate
 * are held in the review queue instead.
 */
export async function findCandidateByContact(contact: { phone?: string; email?: string }, receiving?: Receiving) {
  const status = { in: ["pre_joining", "joined"] };
  const channel = receiving?.channel ?? (contact.email ? "email" : "sms");
  const keys = [...new Set((receiving?.addresses ?? []).flatMap((a) => endpointKeys(channel, a)))];
  const endpoints = keys.length ? await db.channelEndpoint.findMany({ where: { channel, address: { in: keys } }, select: { orgId: true } }) : [];
  const { orgId: receivingOrgId, conflict } = owningOrg(endpoints);
  const from = contact.email ?? contact.phone ?? "";
  const to = receiving?.addresses.find(Boolean) ?? null;
  const body = receiving?.body ?? "";

  if (conflict || (!receivingOrgId && flag(FLAGS.INBOUND_REQUIRE_CHANNEL_MAPPING))) {
    await logForReview(null, channel, from, to, body, "unmapped_endpoint");
    return null;
  }

  const scope = receivingOrgId ? { orgId: receivingOrgId } : {};
  const rows = contact.email
    ? await db.candidate.findMany({ where: { ...scope, email: contact.email.trim().toLowerCase(), status } })
    : await db.candidate.findMany({ where: { ...scope, phone: { not: null }, status } });
  const result = matchInbound(rows, contact, receivingOrgId);

  if (result.kind === "match") return rows.find((r) => r.id === result.candidateId) ?? null;
  if (result.kind === "ambiguous") {
    const orgs = new Set<string>(rows.filter((r) => result.candidateIds.includes(r.id)).map((r) => r.orgId));
    await logForReview(orgs.size === 1 ? [...orgs][0] : null, channel, from, to, body, "ambiguous", result.candidateIds);
  } else if (receivingOrgId) {
    await logForReview(receivingOrgId, channel, from, to, body, "no_match");
  }
  return null;
}
