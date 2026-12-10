// Orquestación de las fases del importador (apartado 8.2), con origen y destino inyectables
// para poder probarla sin MySQL ni PostgreSQL.
import { AnomalyLog, hasBlockers } from "./anomalies";
import { analyzeReceipts, type FileAnalysis } from "./files";
import type { ImportOptions } from "./options";
import { buildPlan, LOAD_ORDER, type ImportPlan, type PlanInfo, type SourceCount } from "./plan";
import { runPreflight } from "./preflight";
import { UnknownSourceVersionError } from "./source";
import type { BalanceRow, ImportTarget, LoadResult, VerificationResult } from "./target";
import { EXIT, type Anomaly, type ExitCode, type ImportSource, type SourceFingerprint } from "./types";

export const TOOL_VERSION = 1;

/** Lo que esta versión de la herramienta todavía no hace: se lista en cada informe. */
export const PENDING_PHASES = [
  "Fase 6: copia de las imágenes de tickets al servicio de adjuntos (solo se analizan; con --uploads la importación real termina con código 4)",
  "lists_item_history: la tabla no existe todavía en fogarr (v1); no se siembra el historial de artículos",
  "Lectura por la API de la descarga del adjunto y de /sync (los dos servicios están pendientes)",
];

export interface ReportTableCount extends SourceCount {
  target?: string;
}

export interface ImportReport {
  tool: { name: "import-killbill"; version: number };
  fogarrVersion: string;
  mode: "dry-run" | "import" | "finalize";
  startedAt: string;
  durationMs: number;
  timezone: string;
  source: SourceFingerprint | null;
  sourceCounts: Record<string, SourceCount>;
  created: Record<string, number>;
  anomalies: Anomaly[];
  load: LoadResult | null;
  verification: VerificationResult | null;
  balances: BalanceRow[];
  files: FileAnalysis | null;
  users: { withPassword: number; withoutPassword: number; guests: number } | null;
  info: PlanInfo | null;
  manualActions: string[];
  committed: boolean;
  pending: string[];
  exitCode: ExitCode;
  /** Motivo de un código 3 (sin datos sensibles). */
  message?: string;
}

export interface RunDeps {
  source: ImportSource;
  target: ImportTarget;
  /** Módulos por defecto de un tipo de hogar (los descriptores del registro). */
  modulesFor(type: string): readonly string[];
  fogarrVersion: string;
  now?: () => Date;
}

/** A-STALE: identificadores importados la vez anterior que el plan actual ya no contiene. */
export function staleRows(previous: Record<string, string[]> | undefined, plan: ImportPlan): Anomaly | null {
  if (!previous) return null;
  const log = new AnomalyLog();
  for (const table of LOAD_ORDER) {
    const now = new Set(plan.tables[table].map((row) => row.id));
    for (const id of previous[table] ?? []) if (!now.has(id)) log.add("A-STALE", `${table}:${id}`, { table, id });
  }
  return log.list()[0] ?? null;
}

function manualActions(plan: ImportPlan, anomalies: readonly Anomaly[]): string[] {
  const actions: string[] = [];
  const ids = (code: string) => anomalies.find((item) => item.code === code)?.ids ?? [];
  const shared = [...plan.households.entries()].filter(([, type]) => type !== "PERSONAL").length;
  if (shared > 0) actions.push(`Reemitir invitaciones si hacen falta: los códigos de killbill no se migran (${shared} hogares compartidos).`);
  if (ids("A-EPHEMERAL-ARCHIVED").length > 0) actions.push(`Revisar los espacios efímeros migrados como GROUP archivados: ${ids("A-EPHEMERAL-ARCHIVED").join(", ")}.`);
  if (ids("A-EMPTY-SPACE").length > 0) actions.push(`Revisar los hogares sin miembros activos: ${ids("A-EMPTY-SPACE").join(", ")}.`);
  if (ids("A-OWNER-PROMOTED").length > 0) actions.push(`Confirmar los propietarios ascendidos: ${ids("A-OWNER-PROMOTED").join(", ")}.`);
  if (ids("A-NO-PASSWORD").length > 0) actions.push(`Generar enlaces de restablecimiento (fogarr user reset-password) para: ${ids("A-NO-PASSWORD").join(", ")}.`);
  if (ids("A-CATEGORY-STYLE").length > 0) actions.push(`Elegir icono y color válidos para las categorías: ${ids("A-CATEGORY-STYLE").join(", ")}.`);
  if (plan.info.indefiniteBudgets.length > 0) actions.push(`Revisar los presupuestos que quedan como regla indefinida (${plan.info.indefiniteBudgets.length}).`);
  actions.push("Cada usuario debe instalar la aplicación y emparejar su móvil desde /account/devices.");
  return actions;
}

export async function runImport(options: ImportOptions, deps: RunDeps): Promise<ImportReport> {
  const now = deps.now ?? (() => new Date());
  const startedAt = now();
  const finish = (exitCode: ExitCode, partial: Partial<ImportReport>): ImportReport => ({
    tool: { name: "import-killbill", version: TOOL_VERSION },
    fogarrVersion: deps.fogarrVersion,
    mode: options.finalize ? "finalize" : options.dryRun ? "dry-run" : "import",
    startedAt: startedAt.toISOString(),
    timezone: options.timezone,
    source: null,
    sourceCounts: {},
    created: {},
    anomalies: [],
    load: null,
    verification: null,
    balances: [],
    files: null,
    users: null,
    info: null,
    manualActions: [],
    committed: false,
    pending: PENDING_PHASES,
    exitCode,
    ...partial,
    durationMs: now().getTime() - startedAt.getTime(),
  });

  const facts = await deps.target.facts();
  // Sellado: tras `--finalize` la herramienta se niega a ejecutarse de nuevo.
  if (facts.previousState?.sealed) return finish(EXIT.CONFIG, { message: "la migración ya está sellada en esta instancia (--finalize)" });
  if (options.finalize) {
    await deps.target.seal(now());
    return finish(EXIT.OK, { committed: true });
  }

  // Fase 0: lectura del origen (solo lectura, instantánea coherente).
  let snapshot;
  try {
    snapshot = await deps.source.read();
  } catch (error) {
    if (error instanceof UnknownSourceVersionError) return finish(EXIT.CONFIG, { message: error.message });
    throw error;
  }
  const source = snapshot.fingerprint;

  // Fase 1: control previo. Con bloqueantes no se escribe nada.
  let preflight = runPreflight(snapshot, facts, { acceptSourceDrift: options.acceptSourceDrift });
  // En un ensayo por subconjunto el administrador de la instancia puede quedar fuera.
  if (options.onlyHouseholds) preflight = preflight.filter((item) => item.code !== "B-NO-ADMIN");
  if (hasBlockers(preflight)) return finish(EXIT.BLOCKERS, { source, anomalies: preflight });

  // Fase 2: plan en memoria.
  const plan = buildPlan(snapshot, facts, { timezone: options.timezone, now: startedAt, onlyHouseholds: options.onlyHouseholds, modulesFor: deps.modulesFor });
  const files = options.skipUploads ? analyzeReceipts(plan.info.receipts, null) : analyzeReceipts(plan.info.receipts, options.uploads);
  const anomalies: Anomaly[] = [...preflight, ...plan.anomalies, ...files.anomalies];
  if (facts.devicesPaired) anomalies.push({ code: "A-DEVICES-PAIRED", severity: "warning", count: plan.households.size, ids: [...plan.households.keys()] });
  const stale = staleRows(facts.previousState?.ids, plan);
  if (stale) anomalies.push(stale);
  anomalies.sort((a, b) => (a.severity === b.severity ? a.code.localeCompare(b.code) : a.severity === "blocker" ? -1 : 1));

  // Fases 3 a 5: una única transacción. En simulación termina SIEMPRE en ROLLBACK.
  const result = await deps.target.withTransaction(async (tx) => {
    const load = await tx.load(plan, { resetSync: facts.devicesPaired });
    const verification = await tx.verify(snapshot, plan, { acceptSourceDrift: options.acceptSourceDrift });
    const commit = verification.ok && !options.dryRun;
    if (commit) {
      const ids = Object.fromEntries(LOAD_ORDER.map((table) => [table, [...new Set([...(facts.previousState?.ids[table] ?? []), ...plan.tables[table].map((row) => row.id)])]]));
      await tx.recordState({
        toolVersion: TOOL_VERSION,
        importedAt: now().toISOString(),
        source,
        counts: Object.fromEntries(LOAD_ORDER.map((table) => [table, plan.tables[table].length])),
        ids,
      });
    }
    return { commit, value: { load, verification, committed: commit } };
  });

  const common: Partial<ImportReport> = {
    source,
    sourceCounts: plan.sourceCounts,
    created: plan.created,
    anomalies,
    load: result.load,
    verification: result.verification,
    balances: result.verification.balances,
    files,
    users: { withPassword: plan.info.usersWithPassword, withoutPassword: plan.info.usersWithoutPassword, guests: plan.info.guests },
    info: plan.info,
    manualActions: manualActions(plan, anomalies),
    committed: result.committed,
  };
  if (!result.verification.ok) return finish(EXIT.VERIFICATION_FAILED, common);
  // Fase 6: la copia de ficheros está pendiente. Si había tickets que copiar, la base de datos
  // queda importada y la fase de ficheros incompleta (código 4).
  if (result.committed && !options.skipUploads && files.found > 0) return finish(EXIT.FILES_INCOMPLETE, common);
  return finish(EXIT.OK, common);
}
