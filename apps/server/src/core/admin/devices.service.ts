import type { AdminDevice } from "@fogarr/core/contract";
import type { AdminCall } from "./config";

export async function listAdminDevices(_call: AdminCall, _userId: string): Promise<{ items: AdminDevice[]; nextCursor: null }> {
  throw new Error("pendiente");
}
export async function revokeAdminDevice(_call: AdminCall, _userId: string, _deviceId: string): Promise<{ id: string; revoked: true }> {
  throw new Error("pendiente");
}
