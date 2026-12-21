import { db } from "@/lib/db";
import { candidateForPortalToken } from "@/lib/link-access";
import { fileResponse } from "@/lib/storage";

/** Streams a hiring-manager welcome recording to the candidate it was made for. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string; id: string }> }) {
  const { token, id } = await params;
  const candidate = await candidateForPortalToken(token);
  if (!candidate) return new Response("Not found", { status: 404 });
  const welcome = await db.welcomeMessage.findFirst({ where: { id, candidateId: candidate.id, storageKey: { not: null } } });
  if (!welcome?.storageKey) return new Response("Not found", { status: 404 });
  return fileResponse(welcome.storageKey, { contentType: welcome.contentType ?? undefined });
}
