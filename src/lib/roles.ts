import { FLAGS, flag } from "./flags";

// Workspace roles. Admins manage the workspace (settings, API keys, webhooks, channel
// numbers, HRMS connection, other admins); recruiters and hiring managers work with candidates.

export const ROLES = ["admin", "recruiter", "hiring_manager"] as const;
export type Role = (typeof ROLES)[number];

export type AdminAction =
  | "manage_api_keys" | "manage_webhooks" | "invite_admin" | "workspace_settings"
  | "manage_channels" | "manage_hrms" | "review_inbound";

const ACTION_TEXT: Record<AdminAction, string> = {
  manage_api_keys: "create or revoke API keys",
  manage_webhooks: "add or remove webhooks",
  invite_admin: "add workspace admins",
  workspace_settings: "change workspace settings",
  manage_channels: "change channel numbers and addresses",
  manage_hrms: "change the HRMS connection",
  review_inbound: "review unmatched inbound messages",
};

export const isRole = (r: string): r is Role => (ROLES as readonly string[]).includes(r);

export function isAdmin(user: { role: string } | null | undefined) {
  return user?.role === "admin";
}

/** null when allowed, otherwise the refusal to show the user. */
export function adminRefusal(user: { role: string }, action: AdminAction, source?: Record<string, string | undefined>): string | null {
  if (isAdmin(user) || flag(FLAGS.LEGACY_OPEN_ADMIN_ACTIONS, source)) return null;
  return `Only workspace admins can ${ACTION_TEXT[action]}. Ask an admin on your team.`;
}

/** Validate a teammate invitation: the role must exist, and only admins may add admins. */
export function inviteRefusal(actor: { role: string }, requestedRole: string, source?: Record<string, string | undefined>): string | null {
  if (!isRole(requestedRole)) return "Choose a valid role.";
  if (requestedRole === "admin") return adminRefusal(actor, "invite_admin", source);
  return null;
}

export class ForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ForbiddenError";
  }
}

/** Throw a ForbiddenError unless the user may perform the admin action. */
export function assertAdmin(user: { role: string }, action: AdminAction) {
  const refusal = adminRefusal(user, action);
  if (refusal) throw new ForbiddenError(refusal);
}
