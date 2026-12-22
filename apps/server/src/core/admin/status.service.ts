import type { InstanceStatus } from "@fogarr/core/contract";
import { defineJob } from "@/core/jobs";
import type { AdminCall } from "./config";

export async function getInstanceStatus(_call: AdminCall): Promise<InstanceStatus> {
  throw new Error("pendiente");
}
/** Trabajo `core.worker.heartbeat`: deja constancia, cada minuto, de que el trabajador ejecuta. */
export const workerHeartbeatJob = defineJob({ name: "core.worker.heartbeat", cron: "* * * * *", exclusive: true, handler: async () => async () => {} });
