import crypto from "node:crypto";
import { FLAGS, flag, numberSetting } from "./flags";

// Joining-page and manager-welcome links are bearer links (no login), so their tokens
// must be unguessable, expire and be revocable.

const DAY = 86_400_000;

/** 32 random bytes, base64url (43 characters). */
export function newLinkToken() {
  return crypto.randomBytes(32).toString("base64url");
}

/** Tokens issued by newLinkToken (or a 64-character hex token from a bulk re-issue). */
export function isStrongToken(token: string) {
  return /^[A-Za-z0-9_-]{43,128}$/.test(token);
}

/** Days after the joining date that links keep working (LINK_TOKEN_DAYS_AFTER_JOINING, default 30). */
export function linkTtlDaysAfterJoining(source?: Record<string, string | undefined>) {
  return numberSetting("LINK_TOKEN_DAYS_AFTER_JOINING", 30, source);
}

export type LinkState = "ok" | "malformed" | "legacy_disabled" | "revoked" | "expired";

/**
 * Whether a link token may be used. `joiningDate` drives expiry; `revokedAt` set means the
 * link was switched off by a recruiter.
 */
export function linkTokenState(
  token: string,
  record: { joiningDate: Date; revokedAt?: Date | null } | null,
  now = new Date(),
  source?: Record<string, string | undefined>,
): LinkState {
  if (!token || token.length > 128) return "malformed";
  if (!isStrongToken(token)) {
    if (!flag(FLAGS.LEGACY_LINK_TOKENS, source)) return "legacy_disabled";
    if (!/^[a-z0-9]{20,40}$/.test(token)) return "malformed";
  }
  if (!record) return "malformed";
  if (record.revokedAt) return "revoked";
  const expiresAt = record.joiningDate.getTime() + linkTtlDaysAfterJoining(source) * DAY;
  if (now.getTime() > expiresAt) return "expired";
  return "ok";
}

/** Cheap pre-check before a database lookup: reject tokens that can never be valid. */
export function tokenWorthLookingUp(token: string, source?: Record<string, string | undefined>) {
  if (!token || token.length > 128) return false;
  if (isStrongToken(token)) return true;
  return flag(FLAGS.LEGACY_LINK_TOKENS, source) && /^[a-z0-9]{20,40}$/.test(token);
}
