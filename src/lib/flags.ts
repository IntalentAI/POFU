// Environment settings that switch behaviour on or off. Every setting here is documented
// in the README ("Settings and flags"). Values "1", "true", "on" and "yes" mean on.

type Env = Record<string, string | undefined>;

const env = (): Env => process.env as Env;

export function flag(name: string, source: Env = env()): boolean {
  return ["1", "true", "on", "yes"].includes((source[name] ?? "").trim().toLowerCase());
}

export function numberSetting(name: string, fallback: number, source: Env = env()): number {
  const n = Number(source[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const isProduction = (source: Env = env()) => source.NODE_ENV === "production";

export const FLAGS = {
  /** Local testing only: accept channel webhooks whose secret isn't configured. Ignored in production. */
  WEBHOOK_ALLOW_UNVERIFIED: "WEBHOOK_ALLOW_UNVERIFIED",
  /** Temporary: also accept the inbound-email secret as ?secret= in the URL. */
  INBOUND_EMAIL_ALLOW_URL_SECRET: "INBOUND_EMAIL_ALLOW_URL_SECRET",
  /** Only match inbound messages that arrive on a number/address registered to a workspace. */
  INBOUND_REQUIRE_CHANNEL_MAPPING: "INBOUND_REQUIRE_CHANNEL_MAPPING",
  /** Temporary: keep accepting joining-page/welcome links issued before random tokens. */
  LEGACY_LINK_TOKENS: "LEGACY_LINK_TOKENS",
  /** Temporary: let any signed-in user manage API keys, webhooks, admins and workspace settings. */
  LEGACY_OPEN_ADMIN_ACTIONS: "LEGACY_OPEN_ADMIN_ACTIONS",
  /** Restore the old behaviour: mark a candidate joined as soon as they say they've arrived. */
  AUTO_MARK_JOINED_ON_ARRIVAL: "AUTO_MARK_JOINED_ON_ARRIVAL",
  /** Send escalation emails/webhooks when a concern misses its response-time target. */
  CONCERN_SLA_ESCALATION: "CONCERN_SLA_ESCALATION",
  /** Turn on HRMS connectors (each workspace must still enable its own connection). */
  HRMS_CONNECTORS_ENABLED: "HRMS_CONNECTORS_ENABLED",
} as const;
