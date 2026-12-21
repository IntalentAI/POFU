import { verifyTwilio } from "./security/webhook-verify";

/**
 * Validate Twilio's X-Twilio-Signature for a form-encoded webhook. Twilio signs the full
 * URL it requested plus the sorted POST parameters. Rejects when TWILIO_AUTH_TOKEN is not set.
 */
export function validTwilioRequest(req: Request, params: URLSearchParams) {
  return verifyTwilio(req.url, params, req.headers.get("x-twilio-signature")).ok;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function twiml(xml: string) {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${xml}</Response>`, { headers: { "content-type": "text/xml" } });
}

export const say = (text: string) => `<Say voice="Polly.Joanna-Neural">${esc(text)}</Say>`;

/** Speak `text`, then listen for the candidate's answer and post it to `action`. */
export function gather(text: string, action: string) {
  return `<Gather input="speech" action="${esc(action)}" method="POST" speechTimeout="auto" language="en-US">${say(text)}</Gather>`;
}
