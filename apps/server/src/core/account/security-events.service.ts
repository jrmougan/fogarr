import type { PageQuery, SecurityEvent } from "@fogarr/core/contract";
import type { Actor } from "@/core/kernel";

export async function listSecurityEvents(_actor: Actor, _input: PageQuery): Promise<{ items: SecurityEvent[]; nextCursor: string | null }> {
  throw new Error("pendiente");
}
