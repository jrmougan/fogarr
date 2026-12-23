import { getRootDb } from "@/core/db/root";
import { defineJob } from "@/core/jobs";
import { logger, type JobRun } from "@/core/kernel";
import { householdRemovalConfig } from "./config";

export const PURGE_FILES_JOB = "core.household.purgeFiles";

/**
 * Lo que una subida o una exportación en curso puede tardar en escribir un fichero después de borrarse
 * el hogar: la fila se conserva hasta un pase hecho al menos una hora después, que repite el borrado.
 */
export const REMOVAL_GRACE_MS = 60 * 60_000;

export interface PurgeFilesResult {
  /** Hogares cuyos ficheros ya no volverán: su fila se ha quitado. */
  finished: number;
  /** Hogares repasados cuya fila espera a que pase el plazo. */
  waiting: number;
  /** Con un error de disco: se reintentan. */
  failed: number;
  /** Apuntados, pero que existen en la base de datos: no se ha tocado nada suyo. */
  alive: number;
}

/**
 * Borra del disco lo que dejaron los hogares de `core_household_removal`. Solo esas carpetas: nunca
 * barre las que no reconoce, que podrían ser de un hogar vivo o de una copia a medio restaurar.
 */
export async function purgeHouseholdFiles(run: Pick<JobRun, "now" | "signal">): Promise<PurgeFilesResult> {
  const root = getRootDb();
  const { attachments, exports } = householdRemovalConfig();
  const result: PurgeFilesResult = { finished: 0, waiting: 0, failed: 0, alive: 0 };
  const rows = await root.selectFrom("core_household_removal").select(["removedHouseholdId", "removedAt"]).orderBy("removedAt").orderBy("removedHouseholdId").execute();
  for (const { removedHouseholdId: householdId, removedAt } of rows) {
    if (run.signal.aborted) break;
    try {
      const alive = await root.selectFrom("core_household").select("id").where("id", "=", householdId).executeTakeFirst();
      if (alive) {
        result.alive += 1;
        logger.error({ householdId }, "un hogar apuntado como borrado existe: no se borran sus ficheros");
        continue;
      }
      await attachments.deleteHousehold(householdId);
      await exports.deleteHousehold(householdId);
      if (run.now.getTime() - removedAt.getTime() < REMOVAL_GRACE_MS) {
        result.waiting += 1;
        continue;
      }
      await root.deleteFrom("core_household_removal").where("removedHouseholdId", "=", householdId).where("removedAt", "=", removedAt).execute();
      result.finished += 1;
    } catch (error) {
      result.failed += 1;
      logger.error({ householdId, err: error instanceof Error ? error.message : String(error) }, "no se han podido borrar los ficheros de un hogar borrado");
    }
  }
  return result;
}

/** Trabajo `core.household.purgeFiles` (RF-NUC-28): al borrar un hogar y cada hora. */
export const householdFilesPurgeJob = defineJob({
  name: PURGE_FILES_JOB,
  cron: "37 * * * *",
  handler: async () => async (_payload, run) => {
    const result = await purgeHouseholdFiles(run);
    if (result.finished + result.waiting + result.failed + result.alive > 0) logger.info({ job: PURGE_FILES_JOB, ...result }, "ficheros de hogares borrados");
    // Que la cola lo cuente como fallo y lo reintente antes de la hora siguiente.
    if (result.failed > 0) throw new Error(`${PURGE_FILES_JOB}: ${result.failed} hogares con ficheros sin borrar`);
  },
});

/** Pide a la cola que borre ya los ficheros. DESPUÉS de confirmar; si no se puede, lo hará el cron. Nunca lanza. */
export async function requestFilePurge(): Promise<void> {
  try {
    await householdRemovalConfig().enqueue(PURGE_FILES_JOB);
  } catch (error) {
    logger.warn({ job: PURGE_FILES_JOB, err: error instanceof Error ? error.message : String(error) }, "no se ha podido encolar el borrado de ficheros: lo hará el pase de cada hora");
  }
}
