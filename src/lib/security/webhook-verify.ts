import crypto from "node:crypto";
import { FLAGS, flag, isProduction } from "../flags";

// Verification for inbound channel webhooks. Every check fails closed: if the secret it
// needs is not configured, the request is rejected and a clear error is logged.

type Env = Record<string, string | undefined>;
export type Verdict = { ok: true } | { ok: false; status: 401 | 403 | 503; reason: string };

const missing = (name: string, what: string, source: Env): Verdict => {
  // Local testing escape hatch only (never in production).
  if (flag(FLAGS.WEBHOOK_ALLOW_UNVERIFIED, source) && !isProduction(source)) {
    console.warn(`[webhook] ${what}: ${name} is not set; accepting unverified request because WEBHOOK_ALLOW_UNVERIFIED is on (local only)`);
    return { ok: true };
  }
  console.error(`[webhook] ${what} rejected: ${name} is not configured. Set it to accept these webhooks.`);
  return { ok: false, status: 503, reason: `${name} not configured` };
};

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Meta (WhatsApp Cloud API): X-Hub-Signature-256 = sha256=HMAC(app secret, raw body). */
export function verifyMetaSignature(raw: string, header: string | null, source: Env = process.env as Env): Verdict {
  const secret = source.WHATSAPP_APP_SECRET;
  if (!secret) return missing("WHATSAPP_APP_SECRET", "WhatsApp webhook", source);
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");
  return safeEqual(header ?? "", expected) ? { ok: true } : { ok: false, status: 403, reason: "invalid signature" };
}

/** Meta subscription handshake: hub.verify_token must equal WHATSAPP_VERIFY_TOKEN. */
export function verifyMetaHandshake(params: URLSearchParams, source: Env = process.env as Env): Verdict {
  const token = source.WHATSAPP_VERIFY_TOKEN;
  if (!token) return missing("WHATSAPP_VERIFY_TOKEN", "WhatsApp verification", source);
  return params.get("hub.mode") === "subscribe" && safeEqual(params.get("hub.verify_token") ?? "", token)
    ? { ok: true }
    : { ok: false, status: 403, reason: "verify token mismatch" };
}

/** Twilio: X-Twilio-Signature = base64 HMAC-SHA1(auth token, URL + sorted POST params). */
export function twilioSignature(url: string, params: URLSearchParams, token: string) {
  const data = url + [...params.keys()].sort().map((k) => k + params.get(k)).join("");
  return crypto.createHmac("sha1", token).update(data).digest("base64");
}

export function verifyTwilio(url: string, params: URLSearchParams, header: string | null, source: Env = process.env as Env): Verdict {
  const token = source.TWILIO_AUTH_TOKEN;
  if (!token) return missing("TWILIO_AUTH_TOKEN", "Twilio webhook", source);
  return safeEqual(header ?? "", twilioSignature(url, params, token)) ? { ok: true } : { ok: false, status: 403, reason: "invalid signature" };
}

/**
 * Inbound email: the shared secret INBOUND_EMAIL_SECRET must arrive in a header —
 * `x-inbound-secret: <secret>`, `Authorization: Bearer <secret>`, or HTTP Basic auth with
 * the secret as the password (for providers that only support credentials in the
 * webhook URL, which they send as a Basic header). `?secret=` in the URL is accepted
 * only while INBOUND_EMAIL_ALLOW_URL_SECRET is on.
 */
export function verifyInboundEmail(headers: Headers, url: string, source: Env = process.env as Env): Verdict {
  const secret = source.INBOUND_EMAIL_SECRET;
  if (!secret) return missing("INBOUND_EMAIL_SECRET", "Inbound email webhook", source);
  const given: string[] = [];
  const h = headers.get("x-inbound-secret");
  if (h) given.push(h.trim());
  const auth = headers.get("authorization") ?? "";
  if (/^Bearer\s+/i.test(auth)) given.push(auth.replace(/^Bearer\s+/i, "").trim());
  if (/^Basic\s+/i.test(auth)) {
    const decoded = Buffer.from(auth.replace(/^Basic\s+/i, "").trim(), "base64").toString("utf8");
    const i = decoded.indexOf(":");
    if (i >= 0) given.push(decoded.slice(i + 1));
  }
  if (flag(FLAGS.INBOUND_EMAIL_ALLOW_URL_SECRET, source)) {
    const q = new URL(url).searchParams.get("secret");
    if (q) given.push(q);
  }
  return given.some((g) => safeEqual(g, secret)) ? { ok: true } : { ok: false, status: 401, reason: "missing or wrong secret" };
}
