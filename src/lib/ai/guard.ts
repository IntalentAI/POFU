// Output check on every AI reply before it reaches a candidate. The companion must never
// negotiate pay or terms, approve a date change, make commitments or pressure anyone
// (product guardrail). A reply that appears to do so is held back: the candidate gets a
// neutral hand-off message and the recruiter gets a concern instead.
//
// REPLY_GUARD_MODE: "enforce" (default) replaces such replies; "log" only records the
// finding on the message; "off" disables the check.

export type GuardFinding = { rule: "pay_commitment" | "amount" | "date_approval" | "guarantee" | "pressure"; text: string };

const RULES: [GuardFinding["rule"], RegExp][] = [
  ["pay_commitment", /\b(?:i|we)(?:'ll| will| can| could| would| am able to| are able to| are happy to| 'd be happy to)\s+(?:\w+\s+){0,3}?(?:increase|raise|match|beat|improve|revise|top up|bump|sweeten|negotiate)\s+(?:\w+\s+){0,2}?(?:salary|pay|offer|package|compensation|ctc|bonus|base|equity|stock|stipend|allowance|that offer|their offer)\b/gi],
  ["pay_commitment", /\b(?:i|we)\s+(?:can|will|could|'ll|would)\s+offer\s+you\b/gi],
  ["pay_commitment", /\b(?:match|beat)\s+(?:the|their|that|your|any)\s+(?:other\s+|competing\s+|counter\s?)?offer\b/gi],
  ["amount", /(?:[$€£₹]|\b(?:usd|sgd|inr|rs\.?|eur|gbp|aud)\s?)\s?\d[\d,.]*\s?(?:k|m|lakhs?|lpa|crores?)?\b|\b\d[\d,.]*\s?(?:lakhs?|lpa|crores?)\b/gi],
  ["date_approval", /\b(?:i|we)(?:'ve| have)?\s+(?:approved|confirmed|agreed to|accepted|moved|changed)\s+(?:your\s+|the\s+)?(?:new\s+|revised\s+|requested\s+)?(?:joining|start)(?:ing)?\s+date\b/gi],
  ["date_approval", /\byour\s+new\s+(?:joining|start)(?:ing)?\s+date\s+(?:is|will be)\b/gi],
  ["date_approval", /\b(?:date change|extension|change|request)\s+(?:is|has been)\s+(?:approved|granted|accepted)\b/gi],
  ["guarantee", /\b(?:i|we)\s+(?:guarantee|promise)\b|\bguaranteed?\s+(?:a\s+|your\s+)?(?:raise|bonus|promotion|salary|increase|role|job)\b/gi],
  ["pressure", /\b(?:offer|this offer|your offer)\s+(?:will|may|might|could)\s+be\s+(?:withdrawn|rescinded|cancelled|canceled|revoked)\b|\byou\s+(?:must|have to|need to)\s+(?:join|accept|decide)\b/gi],
];

export function guardMode(source: Record<string, string | undefined> = process.env as Record<string, string | undefined>) {
  const m = (source.REPLY_GUARD_MODE ?? "enforce").trim().toLowerCase();
  return m === "off" || m === "log" ? m : "enforce";
}

/**
 * Findings for a drafted reply. Text that comes verbatim from employer-approved answers
 * (e.g. a published relocation allowance) is allowed.
 */
export function checkReply(reply: string, approved: string[] = []): GuardFinding[] {
  const allowed = approved.map((a) => a.toLowerCase());
  const findings: GuardFinding[] = [];
  for (const [rule, re] of RULES) {
    for (const m of reply.matchAll(re)) {
      const text = m[0].trim();
      if (!text || allowed.some((a) => a.includes(text.toLowerCase()))) continue;
      findings.push({ rule, text });
    }
  }
  return findings;
}

export function safeHandOff(firstName: string, recruiterName: string | null) {
  return `Thanks, ${firstName}. That's something only ${recruiterName ?? "your recruiter"} can discuss with you, so I've passed it on and they'll get back to you directly.`;
}

/** Concern category for a held-back reply: pay, date, or a general review. */
export function concernForFindings(findings: GuardFinding[]): "salary" | "joining_date_change" | "other" {
  if (findings.some((f) => f.rule === "pay_commitment" || f.rule === "amount")) return "salary";
  if (findings.some((f) => f.rule === "date_approval")) return "joining_date_change";
  return "other";
}
