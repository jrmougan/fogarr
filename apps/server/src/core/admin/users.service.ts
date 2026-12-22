import type { AdminPasswordLink, AdminUser, AdminUserCreated, AdminUserCreateInput, AdminUserListInput, AdminUserUpdateInput, AdminUserUpdateOutput } from "@fogarr/core/contract";
import type { AdminCall } from "./config";

export async function listAdminUsers(_call: AdminCall, _input: AdminUserListInput): Promise<{ items: AdminUser[]; nextCursor: string | null }> {
  throw new Error("pendiente");
}
export async function getAdminUser(_call: AdminCall, _userId: string): Promise<AdminUser> {
  throw new Error("pendiente");
}
export async function createAdminUser(_call: AdminCall, _input: AdminUserCreateInput): Promise<AdminUserCreated> {
  throw new Error("pendiente");
}
export async function updateAdminUser(_call: AdminCall, _userId: string, _input: AdminUserUpdateInput): Promise<AdminUserUpdateOutput> {
  throw new Error("pendiente");
}
export async function createAdminResetLink(_call: AdminCall, _userId: string): Promise<AdminPasswordLink> {
  throw new Error("pendiente");
}
