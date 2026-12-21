import { NextResponse } from "next/server";
import { findCandidateByContact } from "@/lib/api-auth";
import { handleInboundMessage } from "@/lib/engine/inbound";
import { verifyInboundEmail } from "@/lib/security/webhook-verify";

/**
 * Generic inbound-email webhook (SendGrid Inbound Parse, Postmark, Mailgun routes…).
 * Accepts JSON or form data with `from`, `to` and `text` fields. The shared secret
 * INBOUND_EMAIL_SECRET goes in a header (see verifyInboundEmail).
 */
export async function POST(req: Request) {
  const v = verifyInboundEmail(req.headers, req.url);
  if (!v.ok) return NextResponse.json({ error: v.status === 503 ? "Not configured" : "Unauthorized" }, { status: v.status });
  const type = req.headers.get("content-type") ?? "";
  let from = "", to = "", text = "", id: string | undefined;
  if (type.includes("application/json")) {
    const b = (await req.json()) as Record<string, string | undefined>;
    from = b.from ?? b.From ?? b.sender ?? "";
    to = b.to ?? b.To ?? b.recipient ?? b.OriginalRecipient ?? "";
    text = b.text ?? b.TextBody ?? b["stripped-text"] ?? b.StrippedTextReply ?? "";
    id = b.messageId ?? b.MessageID;
  } else {
    const f = await req.formData();
    from = String(f.get("from") ?? f.get("sender") ?? "");
    to = String(f.get("to") ?? f.get("recipient") ?? "");
    text = String(f.get("stripped-text") ?? f.get("text") ?? "");
  }
  const email = from.match(/[^<\s]+@[^>\s]+/)?.[0];
  // Drop quoted history from replies.
  const body = text.split(/\n(?:On .+ wrote:|-{2,}\s*Original Message|>)/)[0].trim();
  if (!email || !body) return NextResponse.json({ ok: false, reason: "missing sender or body" });
  const recipients = typeof to === "string" ? to.split(",") : [];
  const candidate = await findCandidateByContact({ email }, { channel: "email", addresses: recipients, body });
  if (!candidate) return NextResponse.json({ ok: false, reason: "not matched" });
  await handleInboundMessage(candidate.id, body, "email", id);
  return NextResponse.json({ ok: true });
}
