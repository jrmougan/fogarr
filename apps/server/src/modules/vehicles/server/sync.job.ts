import { forEachHousehold } from "@/core/jobs";
import type { JobHandler } from "@/core/kernel";
import { releaseDeparted } from "./member-events";
import { absorbClosed } from "./reminder-events";
import { refreshHousehold } from "./refresh";

/**
 * Trabajo diario `vehicles.reminders.sync` (apartado 9.3): con el paso del tiempo cambian los
 * vencimientos por uso, y repara lo que falte tras reactivar el módulo o restaurar una copia.
 * Idempotente: si todo está bien no escribe nada, así que no repite avisos.
 */
export const syncReminders: JobHandler = async (_payload, run) => {
  await forEachHousehold("vehicles", { now: run.now, ...(run.signal ? { signal: run.signal } : {}) }, async (scope) => {
    await releaseDeparted(scope);
    await absorbClosed(scope);
    await refreshHousehold(scope);
  });
};
