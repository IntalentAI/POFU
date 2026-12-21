import { FLAGS, flag } from "../flags";

/**
 * What to do when the companion reads a reply as "I've arrived" on Day 1. By default the
 * recruiter confirms with one tap (the AI's reading is not proof of joining);
 * AUTO_MARK_JOINED_ON_ARRIVAL restores marking the candidate joined straight away.
 */
export function arrivalAction(alreadyReported: boolean, source?: Record<string, string | undefined>): "mark_joined" | "ask_recruiter" | "none" {
  if (flag(FLAGS.AUTO_MARK_JOINED_ON_ARRIVAL, source)) return "mark_joined";
  return alreadyReported ? "none" : "ask_recruiter";
}
