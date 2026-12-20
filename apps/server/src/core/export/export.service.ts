import { HOUSEHOLD_EXPORT_MIME, type HouseholdExport } from "@fogarr/core/contract";
import { NotFoundError, PolicyError, RateLimitedError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import type { TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import { logger, type HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { consumeRateLimit, HOUSEHOLD_EXPORT_RULE } from "@/core/rate-limit";
import { exportsConfig } from "./config";

// Exportación de un hogar (docs/spec/01-nucleo.md, RF-NUC-134): pedirla, ver su estado y
// descargarla. La genera el trabajo `core.export.run` (`./run.ts`).
//
// El ZIP lleva lo que puede ver QUIEN LO PIDIÓ, con sus listas privadas: solo esa persona lo
// descarga. Otro OWNER ve que existe, pide la suya y con eso sustituye a esta.

export const EXPORT_JOB = "core.export.run";

const COLUMNS = ["id", "status", "error", "requestedByMemberId", "missingModules", "storageKey", "sizeBytes", "createdAt", "readyAt", "expiresAt"] as const;

function inProgress(): PolicyError {
  return new PolicyError("EXPORT_IN_PROGRESS", "Ya se está preparando una exportación de este hogar");
}

async function read(ctx: HouseholdContext, db: TenantDb, id?: string): Promise<HouseholdExport | null> {
  let query = db.selectFrom("core_household_export").select(COLUMNS);
  if (id !== undefined) query = query.where("id", "=", id);
  const row = await query.orderBy("createdAt", "desc").orderBy("id", "desc").limit(1).executeTakeFirst();
  if (!row) return null;
  const requester = row.requestedByMemberId
    ? await db.selectFrom("core_member").select(["id", "displayName"]).where("id", "=", row.requestedByMemberId).executeTakeFirst()
    : undefined;
  // Caducada pero aún sin limpiar, o sin su fichero (una copia restaurada no los trae): para quien
  // la mira, ya ha caducado.
  const expired =
    row.status === "READY" &&
    ((row.expiresAt !== null && row.expiresAt <= ctx.now) || !row.storageKey || (await exportsConfig().storage.get(row.storageKey, "", HOUSEHOLD_EXPORT_MIME)) === null);
  const status = expired ? "EXPIRED" : row.status;
  return {
    id: row.id,
    status,
    failureCode: row.error,
    requestedBy: requester ? { memberId: requester.id, displayName: requester.displayName } : null,
    canDownload: status === "READY" && row.requestedByMemberId === ctx.member.id,
    missingModules: row.missingModules,
    sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
    createdAt: row.createdAt.toISOString(),
    readyAt: row.readyAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

export async function requestExport(ctx: HouseholdContext): Promise<HouseholdExport> {
  requirePermission(ctx, "core.household.export");
  const { storage, enqueue } = exportsConfig();
  const active = (db: TenantDb) => db.selectFrom("core_household_export").select("id").where("status", "in", ["PENDING", "RUNNING"]).executeTakeFirst();
  // Pulsar dos veces no gasta el límite de peticiones.
  if (await active(ctx.db)) throw inProgress();
  const verdict = await consumeRateLimit(`household-export:${ctx.householdId}`, HOUSEHOLD_EXPORT_RULE, ctx.now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiadas exportaciones seguidas", { retryAfterSeconds: verdict.retryAfterSeconds });

  const { result, replaced } = await ctx.db.transaction(async (tx) => {
    // Dos peticiones simultáneas pasan por aquí de una en una.
    await tx.lockKey("core.export");
    if (await active(tx)) throw inProgress();
    const replaced = await tx
      .updateTable("core_household_export")
      .set({ status: "EXPIRED" })
      .where("status", "=", "READY")
      .returning("storageKey")
      .execute();
    const id = createId();
    await tx
      .insertInto("core_household_export")
      .values({ id, requestedByMemberId: ctx.member.id, createdAt: ctx.now })
      .execute();
    await emit(ctx, "core.export.requested", { exportId: id }, { tx });
    const result = await read(ctx, tx, id);
    if (!result) throw new Error("La exportación recién creada no existe");
    return { result, replaced };
  });
  // Ya confirmada: lo que falle aquí lo arreglan la limpieza horaria y el pase de cada minuto.
  try {
    for (const { storageKey } of replaced) if (storageKey) await storage.delete(storageKey);
    await enqueue(EXPORT_JOB);
  } catch (error) {
    logger.warn({ exportId: result.id, err: error instanceof Error ? error.message : String(error) }, "exportación pedida, pero sin encolar o sin borrar la anterior");
  }
  return result;
}

export async function getCurrentExport(ctx: HouseholdContext): Promise<{ export: HouseholdExport | null }> {
  requirePermission(ctx, "core.household.export");
  return { export: await read(ctx, ctx.db) };
}

/** Nombre de la descarga: solo ASCII y sin el nombre del hogar, que es texto libre. */
const downloadName = (createdAt: Date) => `fogarr-${createdAt.toISOString().slice(0, 10)}.zip`;

export async function openExport(ctx: HouseholdContext, exportId: string): Promise<{ file: File; fileName: string }> {
  requirePermission(ctx, "core.household.export");
  const row = await ctx.db
    .selectFrom("core_household_export")
    .select(["storageKey", "createdAt"])
    .where("id", "=", exportId)
    .where("status", "=", "READY")
    .where("requestedByMemberId", "=", ctx.member.id)
    .where("expiresAt", ">", ctx.now)
    .executeTakeFirst();
  const fileName = row ? downloadName(row.createdAt) : "";
  const file = row?.storageKey ? await exportsConfig().storage.get(row.storageKey, fileName, HOUSEHOLD_EXPORT_MIME) : null;
  if (!file) throw new NotFoundError("Exportación no encontrada");
  return { file, fileName };
}
