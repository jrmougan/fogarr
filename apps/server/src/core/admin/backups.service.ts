import type { AdminBackups } from "@fogarr/core/contract";
import { defineJob } from "@/core/jobs";
import type { AdminCall } from "./config";

export async function listAdminBackups(_call: AdminCall): Promise<AdminBackups> {
  throw new Error("pendiente");
}
export async function requestBackup(_call: AdminCall): Promise<{ requestedAt: string }> {
  throw new Error("pendiente");
}
/** Trabajo `core.backup.manual`: la copia que pide un administrador (RF-NUC-133). */
export function manualBackupJob(_config: { dataDir: string }) {
  return defineJob({ name: "core.backup.manual", exclusive: true, handler: async () => async () => {} });
}
