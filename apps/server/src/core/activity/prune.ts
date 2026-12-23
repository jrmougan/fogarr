import type { Env } from "@/core/config";
import { getRootDb } from "@/core/db/root";
import { logger, type JobDef } from "@/core/kernel";

// Retención de la actividad (docs/spec/01-nucleo.md, RF-NUC-114). Es de la instancia, sin contexto
// de hogar: usa el Kysely sin acotar, con el `householdId` escrito a mano en cada consulta (para
// `ctx.db` la tabla es de solo inserción).
//
// Se borra SIEMPRE de lo más antiguo a lo más nuevo. Dos reglas de visibilidad se apoyan en la
// entrada que dice que algo se borró (`deletedEvent` de `./visibility` y `core.document.deleted`):
// es posterior a todas las de esa entidad, así que cae la última. Y si faltara, lo demás se oculta,
// no se destapa: las dos enseñan solo si la entrada consta.

const DAY_MS = 24 * 60 * 60_000;
/** Filas por sentencia. Cada una es su propia transacción: no retiene bloqueos ni un volumen grande de WAL. */
const PRUNE_BATCH = 1000;

export interface ActivityPruneOptions {
  now: Date;
  retentionDays: number;
  signal?: AbortSignal | undefined;
  batchSize?: number;
}

/** Borra las entradas de más de `retentionDays` días, hogar a hogar y por lotes. Repetirla o interrumpirla es inocuo. */
export async function pruneActivity(options: ActivityPruneOptions): Promise<{ deleted: number }> {
  const cutoff = new Date(options.now.getTime() - options.retentionDays * DAY_MS);
  const batchSize = options.batchSize ?? PRUNE_BATCH;
  const db = getRootDb();
  let deleted = 0;
  const households = await db.selectFrom("core_household").select("id").orderBy("id").execute();
  for (const { id: householdId } of households) {
    for (let last = batchSize; last === batchSize; ) {
      if (options.signal?.aborted) return { deleted };
      const result = await db
        .deleteFrom("core_activity")
        .where("householdId", "=", householdId)
        .where("id", "in", (eb) =>
          eb
            .selectFrom("core_activity as old")
            .select("old.id")
            .where("old.householdId", "=", householdId)
            .where("old.createdAt", "<", cutoff)
            .orderBy("old.createdAt")
            .orderBy("old.id")
            .limit(batchSize),
        )
        .executeTakeFirst();
      last = Number(result.numDeletedRows);
      deleted += last;
    }
  }
  return { deleted };
}

/** Trabajo `core.activity.prune`: cada día, a las 05:10. */
export const activityPruneJob = (env: Pick<Env, "FOGARR_ACTIVITY_RETENTION_DAYS">): JobDef => ({
  name: "core.activity.prune",
  cron: "10 5 * * *",
  handler: async () => async (_payload, run) => {
    const result = await pruneActivity({ now: run.now, retentionDays: env.FOGARR_ACTIVITY_RETENTION_DAYS, signal: run.signal });
    logger.info({ job: "core.activity.prune", ...result }, "actividad antigua purgada");
  },
});
