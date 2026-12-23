import { sql } from "kysely";
import { tenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { emitFrom } from "@/core/events";
import { defineJob } from "@/core/jobs";
import { logger, type JobRun } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { isNoSpace, ModuleExportError, writeArchive } from "./archive";
import { exportsConfig } from "./config";
import { EXPORT_JOB } from "./export.service";
import { exportKey } from "./storage";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** RF-NUC-134: el ZIP caduca a los 7 días. */
export const EXPORT_TTL_MS = 7 * DAY;
export const EXPORT_MAX_ATTEMPTS = 3;
/** Plazo de una ejecución de la cola. */
const RUN_SECONDS = 60 * 60;
const HEARTBEAT_MS = 30_000;
/** Un intento sin latido desde hace más que esto es de un proceso que murió. */
const STALE_MS = 3 * 60_000;
/** Un fichero sin dueño se borra cuando ya no puede ser de un intento en curso. */
const ORPHAN_MS = DAY;
/** Las peticiones terminadas se olvidan a los 90 días, como los avisos. */
const HISTORY_MS = 90 * DAY;

interface Claim {
  id: string;
  householdId: string;
  requestedByMemberId: string | null;
  attempts: number;
}

/**
 * Se queda con la petición más antigua que espera, o cuyo intento se abandonó. Es atómico
 * (`FOR UPDATE SKIP LOCKED`): dos procesos nunca se llevan la misma. `attempts` identifica el
 * intento: quien lo haya perdido ya no puede escribir el resultado.
 */
async function claim(now: Date): Promise<Claim | undefined> {
  return getRootDb()
    .updateTable("core_household_export")
    .set({ status: "RUNNING", heartbeatAt: now, attempts: sql<number>`"attempts" + 1` })
    .where("id", "=", (eb) =>
      eb
        .selectFrom("core_household_export")
        .select("id")
        .where((or) => or.or([or("status", "=", "PENDING"), or.and([or("status", "=", "RUNNING"), or("heartbeatAt", "<", new Date(now.getTime() - STALE_MS))])]))
        // Nada sale de un hogar a la espera de borrarse; si se recupera, se retoma (RF-NUC-28).
        .where("householdId", "in", (households) => households.selectFrom("core_household").select("id").where("removalDueAt", "is", null))
        .orderBy("createdAt")
        .orderBy("id")
        .limit(1)
        .forUpdate()
        .skipLocked(),
    )
    .returning(["id", "householdId", "requestedByMemberId", "attempts"])
    .executeTakeFirst();
}

type Failure = "INTERNAL" | "NO_SPACE" | "NOT_ALLOWED";

/** Da por fallida la petición, si el intento sigue siendo este, y avisa a quien la pidió. */
async function fail(item: Claim, code: Failure, now: Date): Promise<void> {
  await tenantDb(getRootDb(), item.householdId).transaction(async (tx) => {
    const updated = await tx
      .updateTable("core_household_export")
      .set({ status: "FAILED", error: code })
      .where("id", "=", item.id)
      .where("status", "=", "RUNNING")
      .where("attempts", "=", item.attempts)
      .returning("id")
      .executeTakeFirst();
    if (!updated || !item.requestedByMemberId || code === "NOT_ALLOWED") return;
    await notifyFrom(
      { householdId: item.householdId, db: tx, actorMemberId: null, now },
      {
        type: "core.export.failed",
        recipients: [item.requestedByMemberId],
        titleKey: "core.notifications.exportFailed.title",
        bodyKey: "core.notifications.exportFailed.body",
        ref: { moduleId: "core", entityType: "export", entityId: item.id },
        dedupeKey: `core.export:${item.id}`,
      },
    );
  });
}

async function process(item: Claim, run: Pick<JobRun, "now" | "signal">): Promise<void> {
  const { storage, modules } = exportsConfig();
  const root = getRootDb();
  const db = tenantDb(root, item.householdId);

  // Entre pedirla y generarla quien la pidió puede haber dejado de ser OWNER o haber salido.
  const requester = item.requestedByMemberId
    ? await db.selectFrom("core_member").select(["id", "role", "status", "userId"]).where("id", "=", item.requestedByMemberId).executeTakeFirst()
    : undefined;
  if (!requester || requester.role !== "OWNER" || requester.status !== "ACTIVE" || requester.userId === null) return fail(item, "NOT_ALLOWED", run.now);

  // Un módulo que falla tumba el intento; en el último, el ZIP sale sin él y lo dice
  // (RNF-NUC-05): perder la exportación entera sería peor, y callarlo, mucho peor.
  const skip = new Set<string>();
  const key = exportKey(item.householdId, item.id);
  let size = 0;
  for (;;) {
    const temporary = await storage.createTemporary(item.id, item.attempts);
    try {
      try {
        size = await writeArchive(temporary.file, {
          db,
          householdId: item.householdId,
          exportId: item.id,
          memberId: requester.id,
          now: run.now,
          modules,
          skip,
          freeBytes: () => storage.freeBytes(),
          signal: run.signal,
        });
        await temporary.file.sync();
      } finally {
        await temporary.file.close();
      }
      await db.transaction(async (tx) => {
        const updated = await tx
          .updateTable("core_household_export")
          .set({ status: "READY", storageKey: key, sizeBytes: size, missingModules: [...skip], readyAt: run.now, expiresAt: new Date(run.now.getTime() + EXPORT_TTL_MS) })
          .where("id", "=", item.id)
          .where("status", "=", "RUNNING")
          .where("attempts", "=", item.attempts)
          .returning("id")
          .executeTakeFirst();
        if (!updated) throw new Error("el intento ya no está en curso");
        await emitFrom({ householdId: item.householdId, db: tx, actor: { kind: "system", memberId: null }, now: run.now }, "core.export.completed", { exportId: item.id });
        await notifyFrom(
          { householdId: item.householdId, db: tx, actorMemberId: null, now: run.now },
          {
            type: "core.export.completed",
            recipients: [requester.id],
            titleKey: "core.notifications.exportReady.title",
            bodyKey: skip.size > 0 ? "core.notifications.exportReady.incomplete" : "core.notifications.exportReady.body",
            ref: { moduleId: "core", entityType: "export", entityId: item.id },
            dedupeKey: `core.export:${item.id}`,
          },
        );
        // Lo último antes de confirmar: si el `rename` falla, nada de lo anterior ha ocurrido.
        await storage.put(key, temporary.path);
      });
      logger.info({ exportId: item.id, bytes: size, missingModules: [...skip] }, "exportación de hogar lista");
      return;
    } catch (error) {
      await storage.discard(temporary.path);
      if (error instanceof ModuleExportError && item.attempts >= EXPORT_MAX_ATTEMPTS && !run.signal.aborted) {
        logger.error({ exportId: item.id, moduleId: error.moduleId, err: error }, "módulo fuera de la exportación");
        skip.add(error.moduleId);
        continue;
      }
      throw error;
    }
  }
}

/** Renueva el latido del intento mientras dura. Devuelve cómo pararlo. */
function keepAlive(item: Claim): () => void {
  const timer = setInterval(() => {
    getRootDb()
      .updateTable("core_household_export")
      .set({ heartbeatAt: new Date() })
      .where("id", "=", item.id)
      .where("status", "=", "RUNNING")
      .where("attempts", "=", item.attempts)
      .execute()
      .catch((error: unknown) => logger.warn({ exportId: item.id, err: error }, "latido de la exportación perdido"));
  }, HEARTBEAT_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Trabajo `core.export.run`: genera UNA exportación de las que esperan y dice si había alguna. Se
 * encola al pedir una y pasa cada minuto por si la cola estaba parada o un intento falló.
 */
export async function runExports(run: Pick<JobRun, "now" | "signal">): Promise<boolean> {
  if (run.signal.aborted) return false;
  const item = await claim(run.now);
  if (!item) return false;
  if (item.attempts > EXPORT_MAX_ATTEMPTS) {
    await fail(item, "INTERNAL", run.now);
    return true;
  }
  const stop = keepAlive(item);
  try {
    await process(item, run);
  } catch (error) {
    logger.error({ exportId: item.id, attempt: item.attempts, err: error }, "exportación de hogar fallida");
    if (isNoSpace(error)) await fail(item, "NO_SPACE", run.now);
    else if (item.attempts >= EXPORT_MAX_ATTEMPTS && !run.signal.aborted) await fail(item, "INTERNAL", run.now);
    // El siguiente pase lo reintenta.
    else await getRootDb().updateTable("core_household_export").set({ status: "PENDING" }).where("id", "=", item.id).where("status", "=", "RUNNING").where("attempts", "=", item.attempts).execute();
  } finally {
    stop();
  }
  return true;
}

export const exportRunJob = defineJob({
  name: EXPORT_JOB,
  cron: "* * * * *",
  expireInSeconds: RUN_SECONDS,
  // No es exclusivo: un proceso muerto dejaría la cola parada hasta que venciera su trabajo. Que
  // dos no generen la misma lo garantiza `claim`.
  exclusive: false,
  // Los reintentos los lleva cada petición (`attempts`), no la cola.
  retryLimit: 0,
  handler: async () => async (_payload, run) => {
    await runExports(run);
  },
});

/**
 * Exportaciones caducadas: marca la fila, borra el fichero, olvida las peticiones viejas y barre
 * los ficheros sin dueño. Parte de `core.maintenance.cleanup`; repetirla es inocuo.
 */
export async function cleanupExports(now: Date): Promise<{ exports: number; exportFiles: number }> {
  const root = getRootDb();
  const { storage } = exportsConfig();
  const expired = await root.updateTable("core_household_export").set({ status: "EXPIRED" }).where("status", "=", "READY").where("expiresAt", "<=", now).returning("storageKey").execute();
  for (const { storageKey } of expired) if (storageKey) await storage.delete(storageKey);
  await root.deleteFrom("core_household_export").where("status", "in", ["FAILED", "EXPIRED"]).where("createdAt", "<", new Date(now.getTime() - HISTORY_MS)).execute();
  const live = await root.selectFrom("core_household_export").select("storageKey").where("status", "=", "READY").execute();
  const keys = new Set(live.map((row) => row.storageKey));
  return { exports: expired.length, exportFiles: await storage.sweep(now, ORPHAN_MS, (key) => keys.has(key)) };
}
