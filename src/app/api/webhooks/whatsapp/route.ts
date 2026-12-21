import { findCandidateByContact } from "@/lib/api-auth";
import { handleInboundMessage } from "@/lib/engine/inbound";
import { verifyMetaHandshake, verifyMetaSignature } from "@/lib/security/webhook-verify";

/** Meta WhatsApp Cloud API webhook: verification handshake. */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const v = verifyMetaHandshake(p);
  if (!v.ok) return new Response("Forbidden", { status: 403 });
  return new Response(p.get("hub.challenge") ?? "");
}

type MetaMessage = { from: string; id: string; type: string; text?: { body: string }; button?: { text: string }; interactive?: { button_reply?: { title: string } } };
type MetaPayload = { entry?: { changes?: { value?: { metadata?: { phone_number_id?: string; display_phone_number?: string }; messages?: MetaMessage[] } }[] }[] };

export async function POST(req: Request) {
  const raw = await req.text();
  const v = verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"));
  if (!v.ok) return new Response(v.status === 503 ? "Not configured" : "Invalid signature", { status: v.status });
  const payload = JSON.parse(raw || "{}") as MetaPayload;
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const meta = change.value?.metadata;
      for (const m of change.value?.messages ?? []) {
        const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title;
        if (!text) continue;
        const candidate = await findCandidateByContact(
          { phone: m.from },
          { channel: "whatsapp", addresses: [meta?.phone_number_id, meta?.display_phone_number], body: text },
        );
        if (candidate) await handleInboundMessage(candidate.id, text, "whatsapp", m.id);
      }
    }
  }
  return new Response("ok");
}
