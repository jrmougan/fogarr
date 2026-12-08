// Orquestación de las fases del importador (apartado 8.2), con origen y destino
// inyectables para poder probarla sin MySQL ni PostgreSQL.
import type { ImportOptions } from "./options";
import { hasBlockers, runPreflight } from "./preflight";
import {
  EXIT,
  type ExitCode,
  type ImportPlan,
  type ImportReport,
  type ImportSource,
  type ImportTarget,
  type LoadResult,
  type SourceSnapshot,
  type VerificationResult,
} from "./types";

export const TOOL_VERSION = 1;

/** Fases que este esqueleto todavía no implementa: se listan en el informe. */
export const PENDING_PHASES = [
  "2. Plan: transformación campo a campo (apartado 4)",
  "3. Carga: upsert por id en una única transacción",
  "4. Verificación: sumas de control y saldos por miembro (apartado 8.6)",
  "6. Ficheros: copia de imágenes de tickets (apartado 6)",
];

/**
 * Fase 2. TODO(import): construir en memoria todas las filas de destino y los mapas
 * `usuario → miembro` según el apartado 4 de la especificación.
 */
export function buildPlan(snapshot: SourceSnapshot): ImportPlan {
  void snapshot;
  return { rows: {} };
}

export interface RunDeps {
  source: ImportSource;
  target: ImportTarget;
  now?: () => Date;
}

export async function runImport(options: ImportOptions, deps: RunDeps): Promise<ImportReport> {
  const now = deps.now ?? (() => new Date());
  const startedAt = now();
  const finish = (exitCode: ExitCode, partial: Partial<ImportReport>): ImportReport => ({
    tool: { name: "import-killbill", version: TOOL_VERSION },
    mode: options.finalize ? "finalize" : options.dryRun ? "dry-run" : "import",
    startedAt: startedAt.toISOString(),
    durationMs: now().getTime() - startedAt.getTime(),
    timezone: options.timezone,
    source: null,
    anomalies: [],
    plan: null,
    load: null,
    verification: null,
    committed: false,
    pending: PENDING_PHASES,
    exitCode,
    ...partial,
  });

  // Sellado: tras `--finalize` la herramienta se niega a ejecutarse de nuevo.
  if (await deps.target.isSealed()) return finish(EXIT.CONFIG, {});
  if (options.finalize) {
    await deps.target.seal();
    return finish(EXIT.OK, { committed: true });
  }

  // Fase 0: conexión y lectura del origen (solo lectura).
  const snapshot = await deps.source.read({ onlyHouseholds: options.onlyHouseholds });
  const source = { lastMigration: snapshot.lastMigration, counts: snapshot.counts };

  // Fase 1: control previo. Con bloqueantes no se escribe nada.
  const anomalies = runPreflight(snapshot);
  if (hasBlockers(anomalies)) return finish(EXIT.BLOCKERS, { source, anomalies });

  // Fase 2: plan en memoria.
  const plan = buildPlan(snapshot);

  // Fases 3 a 5: una única transacción. En simulación termina SIEMPRE en ROLLBACK.
  const result = await deps.target.withTransaction<{
    load: LoadResult;
    verification: VerificationResult;
    committed: boolean;
  }>(async (tx) => {
    const load = await tx.load(plan);
    const verification = await tx.verify(snapshot, plan);
    const commit = verification.ok && !options.dryRun;
    if (commit) {
      await tx.recordState({ source, toolVersion: TOOL_VERSION, importedAt: now().toISOString(), rows: plan.rows });
    }
    return { commit, value: { load, verification, committed: commit } };
  });

  if (!result.verification.ok) {
    return finish(EXIT.VERIFICATION_FAILED, { source, anomalies, plan, ...result });
  }
  // Fase 6 (ficheros): TODO(import). Fase 7 (informe): la escribe quien llama (`report.ts`).
  return finish(EXIT.OK, { source, anomalies, plan, ...result });
}
