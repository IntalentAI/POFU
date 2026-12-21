// Query filters that keep reads and writes inside the caller's workspace.

/** A campaign step that belongs to `campaignId`, which belongs to the workspace `orgId`. */
export function stepScope(orgId: string, campaignId: string, stepId: string) {
  return { id: stepId, campaignId, campaign: { orgId } };
}
