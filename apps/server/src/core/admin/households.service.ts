import type { AdminHousehold } from "@fogarr/core/contract";
import type { AdminCall } from "./config";

export async function listAdminHouseholds(_call: AdminCall, _input: { cursor?: string | undefined; limit?: number | undefined }): Promise<{ items: AdminHousehold[]; nextCursor: string | null }> {
  throw new Error("pendiente");
}
export async function updateAdminHousehold(_call: AdminCall, _householdId: string, _input: { attachmentQuotaMb: number | null }): Promise<AdminHousehold> {
  throw new Error("pendiente");
}
