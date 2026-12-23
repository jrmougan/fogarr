import type { Session } from "@fogarr/core/contract";
import type { Actor } from "@/core/kernel";

export interface SessionCall {
  actor: Actor;
  sessionId: string | null;
  clientIp: string | null;
  now: Date;
}

export async function listSessions(_call: SessionCall): Promise<{ items: Session[]; nextCursor: null }> {
  throw new Error("pendiente");
}
export async function removeSession(_call: SessionCall, _sessionId: string): Promise<{ id: string; revoked: true }> {
  throw new Error("pendiente");
}
export async function removeOtherSessions(_call: SessionCall): Promise<{ revoked: number }> {
  throw new Error("pendiente");
}
