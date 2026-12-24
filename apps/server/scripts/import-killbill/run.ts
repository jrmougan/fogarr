// Orquestación de las fases del importador (apartado 8.2), con origen y destino inyectables
// para poder probarla sin MySQL ni PostgreSQL.
import { AnomalyLog, hasBlockers } from "./anomalies";
import { analyzeReceipts, type FileAnalysis } from "./files";
import type { ImportOptions } from "./options";
import { exclusionsOf } from "./exclusions";
import { buildPlan, LOAD_ORDER, type ImportPlan, type PlanInfo, type SourceCount } from "./plan";
import { runPreflight } from "./preflight";
import type { KeptField } from "./fogarr-changes";
import { matchOccurrences } from "./series";
import { FREE_SPACE_FACTOR, receiptJobs, reportedReceiptExpenses, type ReceiptCopyResult, type ReceiptTarget } from "./receipts";
import { UnknownSourceVersionError } from "./source";
import { usedCategories } from "./fogarr-changes";
import type { BalanceRow, Cutover, ImportTarget, LoadResult, VerificationResult } from "./target";
import { EXIT, type Anomaly, type ExitCode, type ImportSource, type SourceFingerprint } from "./types";

export const TOOL_VERSION = 1;

/** Lo que esta versión de la herramienta todavía no hace: se lista en cada informe. */
export const PENDING_PHASES = [
  "lists_item_history: no se siembran los artículos frecuentes; fogarr los aprende con el uso",
  "Lectura por la API de /sync (el servicio está pendiente)",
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
  /** Solo con `--finalize`, cuando se ha hecho. */
  cutover: Cutover | null;
  balances: BalanceRow[];
  files: FileAnalysis | null;
  /** Fase 6: copia de los tickets a adjuntos (solo en una importación real con --uploads). */
  receiptCopy: ReceiptCopyResult | null;
  /** `withPassword` y `withoutPassword`: en killbill. `keptPasswords`: ids que conservan la de fogarr. */
  users: { withPassword: number; withoutPassword: number; guests: number; keptPasswords: string[] } | null;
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
  /** Fase 6: almacén de adjuntos y tablas donde se copian los tickets. */
  receipts: ReceiptTarget;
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
    // Se sustituyen enteros con su gasto o su serie: el que falta ya no está tampoco en fogarr.
    if (table === "expenses_expense_tag" || table === "expenses_recurring_split") continue;
    const now = new Set(plan.tables[table].map((row) => row.id));
    for (const id of previous[table] ?? []) if (!now.has(id) && !plan.skipped[table]?.has(id)) log.add("A-STALE", `${table}:${id}`, { table, id });
  }
  return log.list()[0] ?? null;
}

function manualActions(plan: ImportPlan, anomalies: readonly Anomaly[], keptPasswords: readonly string[]): string[] {
  const actions: string[] = [];
  const ids = (code: string) => anomalies.find((item) => item.code === code)?.ids ?? [];
  const shared = [...plan.households.entries()].filter(([, type]) => type !== "PERSONAL").length;
  if (shared > 0) actions.push(`Reemitir invitaciones si hacen falta: los códigos de killbill no se migran (${shared} hogares compartidos).`);
  if (ids("A-EPHEMERAL-ARCHIVED").length > 0) actions.push(`Revisar los espacios efímeros migrados como GROUP archivados: ${ids("A-EPHEMERAL-ARCHIVED").join(", ")}.`);
  if (ids("A-EMPTY-SPACE").length > 0) actions.push(`Revisar los hogares sin miembros activos: ${ids("A-EMPTY-SPACE").join(", ")}.`);
  if (ids("A-OWNER-PROMOTED").length > 0) actions.push(`Confirmar los propietarios ascendidos: ${ids("A-OWNER-PROMOTED").join(", ")}.`);
  if (ids("A-OWNER-KEPT").length > 0) actions.push(`Decidir quién es propietario: lo son estos miembros porque su hogar se quedaba sin ninguno al juntar lo de fogarr y lo de killbill: ${ids("A-OWNER-KEPT").join(", ")}.`);
  if (ids("A-KEPT-UNSURE").length > 0) actions.push(`Revisar a mano los datos conservados sin saber si se cambiaron en fogarr: ${ids("A-KEPT-UNSURE").join(", ")}.`);
  if (ids("A-CATEGORY-RETURNED").length > 0) actions.push(`Categorías borradas en fogarr que han vuelto porque las usan gastos de killbill: ${ids("A-CATEGORY-RETURNED").join(", ")}.`);
  if (ids("A-HOUSEHOLD-REMOVAL").length > 0) actions.push(`Hogares cerrados en fogarr a la espera de borrarse, que no se han importado: ${ids("A-HOUSEHOLD-REMOVAL").join(", ")}. Si alguno se recupera, hay que volver a lanzar la importación.`);
  if (ids("A-SERIES-KEPT").length > 0) actions.push(`Gastos recurrentes que mandan en fogarr en lo que se cambió allí: ${ids("A-SERIES-KEPT").join(", ")}. Hasta el cambio definitivo sus gastos los sigue creando killbill con lo que dice allí: si el cambio ya vale, hazlo también en killbill.`);
  actions.push(...occurrenceActions(anomalies));
  const movedSeries = (anomalies.find((item) => item.code === "A-EXPENSE-MOVED")?.details ?? []).flatMap((item) => (item["series"] ? [String(item["series"])] : []));
  if (movedSeries.length > 0) actions.push(`Series de killbill cuyo gasto se pasó en fogarr a un hogar compartido: ${[...new Set(movedSeries)].join(", ")}. killbill sigue creando sus gastos en el hogar personal. Si al pasarlo se creó una serie en el hogar compartido, termínalas en killbill para no tenerlos en los dos sitios.`);
  // Quien ya se puso una contraseña en fogarr no necesita el enlace.
  const withoutPassword = ids("A-NO-PASSWORD").filter((id) => !keptPasswords.includes(id));
  if (withoutPassword.length > 0) actions.push(`Generar enlaces de restablecimiento (fogarr user reset-password) para: ${withoutPassword.join(", ")}.`);
  if (ids("A-CATEGORY-STYLE").length > 0) actions.push(`Elegir icono y color válidos para las categorías: ${ids("A-CATEGORY-STYLE").join(", ")}.`);
  if (plan.info.indefiniteBudgets.length > 0) actions.push(`Revisar los presupuestos que quedan como regla indefinida (${plan.info.indefiniteBudgets.length}).`);
  actions.push("Cada usuario debe instalar la aplicación y emparejar su móvil desde /account/devices.");
  return actions;
}

/** Qué hacer con los gastos de series que ha creado fogarr. */
function occurrenceActions(anomalies: readonly Anomaly[]): string[] {
  const list = (code: string) => {
    const found = anomalies.find((item) => item.code === code);
    return (found?.details ?? []).map((item) => `${String(item["date"])} de la serie ${String(item["series"])} en ${String(item["household"])}`).join("; ");
  };
  const [clash, extra] = [list("B-OCCURRENCE"), list("A-OCCURRENCE-EXTRA")];
  return [
    ...(clash ? [`Gastos recurrentes que están en los dos sitios y no son iguales (o alguien tocó el de fogarr): ${clash}. Borra el de fogarr, y al relanzar llegará el de killbill.`] : []),
    ...(extra ? [`Gastos recurrentes que ha creado fogarr y killbill no tiene: ${extra}. En un hogar compartido, V-1 no pasa hasta que killbill cree el suyo o se borre el de fogarr.`] : []),
  ];
}

function blockerActions(anomalies: readonly Anomaly[]): string[] {
  const ids = (code: string) => anomalies.find((item) => item.code === code)?.ids ?? [];
  const [tied, closing] = [ids("B-EXPENSE-HOUSEHOLD"), ids("B-HOUSEHOLD-REMOVAL")];
  return [
    ...(tied.length > 0 ? [`Gastos que en killbill han pasado a otro hogar y en fogarr tienen una foto, un documento, un coste o un tutor: ${tied.join(", ")}. Quítaselo en fogarr, o borra allí el gasto, y relanza: llegará al hogar nuevo.`] : []),
    ...(closing.length > 0 ? [`Hogares a la espera de borrarse en fogarr: ${closing.join(", ")}. Tras el cambio definitivo ya no llegaría lo que tengan en killbill: recupéralos, espera a que se borren o, si no importa perderlo, usa --skip-import después de una última importación normal.`] : []),
  ];
}

function byGravity(a: Anomaly, b: Anomaly): number {
  return a.severity === b.severity ? a.code.localeCompare(b.code) : a.severity === "blocker" ? -1 : 1;
}

/** Añade identificadores a la anomalía `code` (o la crea), sin repetirlos. */
function addToAnomaly(anomalies: Anomaly[], code: string, ids: readonly string[]): void {
  if (ids.length === 0) return;
  let entry = anomalies.find((item) => item.code === code);
  if (!entry) {
    entry = { code, severity: code.startsWith("B-") ? "blocker" : "warning", count: 0, ids: [] };
    anomalies.push(entry);
  }
  for (const id of ids) if (!entry.ids.includes(id)) entry.ids.push(id);
  entry.count = entry.ids.length;
}

const KEPT_CODE: Readonly<Record<KeptField["table"], string>> = {
  core_user: "A-PROFILE-KEPT",
  core_member: "A-PROFILE-KEPT",
  core_household: "A-HOUSEHOLD-KEPT",
  expenses_category: "A-CATEGORY-KEPT",
  expenses_tag: "A-TAG-KEPT",
  expenses_recurring_series: "A-SERIES-KEPT",
  lists_list: "A-LIST-KEPT",
  lists_item: "A-LIST-KEPT",
};

/** Lo que se queda como está en fogarr y, aparte, lo que se conserva sin saber si alguien lo cambió. Los artículos, por su lista. */
function addKeptFields(anomalies: Anomaly[], load: LoadResult): void {
  const log = new AnomalyLog();
  for (const { table, id, listId, field, householdId, known, fogarr, killbill } of load.keptFields) {
    const isMember = table === "core_member" && (field === "role" || field === "status");
    const detail = { id, ...(listId === undefined ? {} : { list: listId }), field, household: householdId, known, ...(fogarr === undefined || killbill === undefined ? {} : { fogarr, killbill }) };
    log.addAll(isMember ? "A-MEMBER-KEPT" : KEPT_CODE[table], listId ?? id, detail);
    if (!known) log.addAll("A-KEPT-UNSURE", listId ?? id, detail);
  }
  for (const { table, id, listId } of load.deletedInFogarr) log.addAll("A-DELETED-KEPT", listId ?? id, { id, table });
  anomalies.push(...log.list());
  addToAnomaly(anomalies, "A-CATEGORY-RETURNED", load.returnedCategories);
  addToAnomaly(anomalies, "A-TAG-DROPPED", load.untaggedExpenses);
  addToAnomaly(anomalies, "A-TAG-MERGED", load.replacedTags);
  addToAnomaly(anomalies, "A-OCCURRENCE-REPLACED", load.replacedOccurrences);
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
    cutover: null,
    balances: [],
    files: null,
    receiptCopy: null,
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
  // Tras el cambio definitivo no se importa más; repetirlo no hace nada.
  if (facts.previousState?.sealed) {
    if (options.finalize) return finish(EXIT.OK, { message: "el cambio definitivo ya estaba hecho: no se ha tocado nada" });
    return finish(EXIT.CONFIG, { message: "el cambio definitivo ya está hecho en esta instancia (--finalize): ya no se importa de killbill" });
  }
  /** Una importación correcta. Con `--finalize`, y solo entonces, fogarr se queda con las series. */
  const complete = async (partial: Partial<ImportReport>): Promise<ImportReport> => {
    if (!options.finalize) return finish(EXIT.OK, partial);
    const cutover = await deps.target.seal(now());
    const paused = cutover.paused.length > 0 ? [`Gastos recurrentes que siguen en pausa en fogarr: ${cutover.paused.join(", ")}. No se creará ninguno hasta que alguien los reanude.`] : [];
    if (cutover.stopped.length > 0) paused.push(`Gastos recurrentes que killbill ya no creaba (los terminó o los borró) y en fogarr seguían activos: ${cutover.stopped.join(", ")}. Se han dejado en pausa: reanúdalos si se siguen pagando, o termínalos.`);
    // Lo último importado es de una versión que no apuntaba qué series dejó de crear killbill.
    if (options.skipImport && facts.previousState?.stoppedSeries === undefined && cutover.activated.length > 0) paused.push(`Revisa estos gastos recurrentes: no se ha podido saber si killbill los seguía creando, y fogarr creará también los atrasados: ${cutover.activated.join(", ")}. Si alguno ya no se paga, termínalo.`);
    return finish(EXIT.OK, { ...partial, committed: true, cutover, manualActions: [...(partial.manualActions ?? []), ...paused] });
  };
  if (options.skipImport) {
    if (!facts.previousState) return finish(EXIT.CONFIG, { message: "no hay ninguna importación que dar por definitiva" });
    return complete({});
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
  const exclude = exclusionsOf(snapshot, facts);
  let preflight = runPreflight(snapshot, facts, { acceptSourceDrift: options.acceptSourceDrift, deletedUsers: exclude.users });
  // En un ensayo por subconjunto el administrador de la instancia puede quedar fuera.
  if (options.onlyHouseholds) preflight = preflight.filter((item) => item.code !== "B-NO-ADMIN");
  if (hasBlockers(preflight)) return finish(EXIT.BLOCKERS, { source, anomalies: preflight });

  // Fase 2: plan en memoria.
  const plan = buildPlan(snapshot, facts, { timezone: options.timezone, now: startedAt, onlyHouseholds: options.onlyHouseholds, modulesFor: deps.modulesFor, exclude });
  const files = options.skipUploads ? analyzeReceipts(plan.info.receipts, null) : analyzeReceipts(plan.info.receipts, options.uploads);
  const anomalies: Anomaly[] = [...preflight, ...plan.anomalies, ...files.anomalies];
  if (facts.devicesPaired) anomalies.push({ code: "A-DEVICES-PAIRED", severity: "warning", count: plan.households.size, ids: [...plan.households.keys()] });
  // Quien entró en el hogar por fogarr y ahora está también en killbill: son dos filas de la misma
  // persona y la herramienta no las une (como B-TARGET-USER con las cuentas).
  const clashes = new AnomalyLog();
  for (const row of plan.tables.core_member) {
    const existing = facts.existingMembers.get(`${String(row["householdId"])}|${String(row["userId"])}`);
    if (existing !== undefined && existing !== row.id) clashes.add("B-TARGET-MEMBER", row.id, { household: String(row["householdId"]), fogarr: existing });
  }
  // Una categoría borrada en fogarr y vuelta a crear allí ocupa la clave de la importada.
  const used = usedCategories(plan.tables);
  for (const row of plan.tables.expenses_category) {
    const other = facts.existingCategories.get(`${String(row["householdId"])}|${String(row["key"])}`);
    const staysDeleted = !used.has(row.id) && facts.previousState?.ids["expenses_category"]?.includes(row.id);
    if (other !== undefined && other !== row.id && !staysDeleted) clashes.add("B-TARGET-CATEGORY", row.id, { household: String(row["householdId"]), fogarr: other });
  }
  // Sin el estado no se sabe qué se borró en fogarr, y volvería: también una lista que fue privada.
  if (!facts.previousState) for (const id of plan.households.keys()) if (facts.existingHouseholds.has(id)) clashes.add("B-STATE-MISSING", id);
  // killbill no mueve listas de lo personal a un grupo ni al revés. Si aun así ha pasado, seguirla
  // enseñaría a otras personas lo que se le haya añadido en fogarr.
  for (const row of plan.tables.lists_list) {
    const home = facts.existingLists.get(row.id);
    if (home !== undefined && home !== row["householdId"]) clashes.add("B-LIST-MOVED", row.id, { fogarr: home, killbill: String(row["householdId"]) });
  }
  // Compartir en killbill un gasto ya importado: pasa entero al otro hogar, y lo que se le añadió en fogarr no puede ir con él.
  for (const row of plan.tables.expenses_expense) {
    const home = facts.expenseHomes.get(row.id);
    if (home === undefined || home.householdId === row["householdId"]) continue;
    clashes.add(home.tied ? "B-EXPENSE-HOUSEHOLD" : "A-EXPENSE-HOUSEHOLD", row.id, { fogarr: home.householdId, killbill: String(row["householdId"]), series: (row["seriesId"] as string | null) ?? null });
  }
  // Lo que un hogar cerrado tenga de más en killbill no llegaría nunca si se recupera después.
  if (options.finalize) for (const id of plan.anomalies.find((item) => item.code === "A-HOUSEHOLD-REMOVAL")?.ids ?? []) clashes.add("B-HOUSEHOLD-REMOVAL", id);
  // Un gasto de una serie que han creado los dos y no es el mismo: elegir por la persona perdería uno.
  const { conflicts, extra } = matchOccurrences(plan.tables, facts.occurrences, new Set(facts.previousState?.ids["expenses_expense"] ?? []));
  for (const { id, killbill, householdId, seriesId, date, reason } of conflicts) clashes.add("B-OCCURRENCE", id, { killbill, household: householdId, series: seriesId, date, reason });
  for (const item of extra) clashes.add("A-OCCURRENCE-EXTRA", item.id, { household: item.householdId, series: item.seriesId, date: item.occurrenceDate });
  anomalies.push(...clashes.list());
  const stale = staleRows(facts.previousState?.ids, plan);
  if (stale) anomalies.push(stale);
  // Fase 6, antes de escribir nada: espacio libre para los adjuntos (apartado 6, «Volumen»).
  if (!options.skipUploads && files.bytesReferenced > 0) {
    const free = await deps.receipts.freeBytes();
    const needed = Math.ceil(files.bytesReferenced * FREE_SPACE_FACTOR);
    if (free !== null && free < needed) anomalies.push({ code: "B-DISK-SPACE", severity: "blocker", count: 1, ids: ["FOGARR_DATA_DIR"], details: [{ freeBytes: free, neededBytes: needed }] });
  }
  anomalies.sort(byGravity);
  if (hasBlockers(anomalies)) return finish(EXIT.BLOCKERS, { source, anomalies, files, sourceCounts: plan.sourceCounts, info: plan.info, manualActions: [...occurrenceActions(anomalies), ...blockerActions(anomalies)] });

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
      }, plan);
    }
    return { commit, value: { load, verification, committed: commit } };
  });

  const { keptPasswords } = result.load;
  addToAnomaly(anomalies, "A-PASSWORD-KEPT", keptPasswords);
  addKeptFields(anomalies, result.load);
  addToAnomaly(anomalies, "A-OWNER-KEPT", result.load.keptOwners);
  anomalies.sort(byGravity);
  const common: Partial<ImportReport> = {
    source,
    sourceCounts: plan.sourceCounts,
    created: plan.created,
    anomalies,
    load: result.load,
    verification: result.verification,
    balances: result.verification.balances,
    files,
    users: { withPassword: plan.info.usersWithPassword, withoutPassword: plan.info.usersWithoutPassword, guests: plan.info.guests, keptPasswords },
    info: plan.info,
    manualActions: manualActions(plan, anomalies, keptPasswords),
    committed: result.committed,
  };
  if (!result.verification.ok) return finish(EXIT.VERIFICATION_FAILED, common);
  if (!result.committed || options.skipUploads || options.uploads === null) {
    if (!options.finalize) return finish(EXIT.OK, common);
    // Después ya no se podrían copiar: con los tickets a medias no hay cambio definitivo.
    const receipts = await deps.receipts.verify(plan.info.receipts, new Set());
    if (receipts.ok) return complete(common);
    return finish(EXIT.FILES_INCOMPLETE, { ...common, message: "faltan tickets por copiar y después del cambio definitivo ya no se podría: repite la orden con --uploads en lugar de --skip-uploads" });
  }

  // Fase 6: copia de los tickets, fichero a fichero y después del COMMIT (apartado 6). Lo que
  // la canalización rechaza se informa como A-RECEIPT-TYPE; un error de E/S deja la fase
  // incompleta (código 4) y relanzar continúa donde se quedó.
  const copy = await deps.receipts.copy(receiptJobs(plan.info.receipts, files), options.uploads);
  addToAnomaly(anomalies, "A-RECEIPT-TYPE", copy.rejected.map((item) => item.fileName));
  anomalies.sort(byGravity);
  const rejectedNames = new Set(copy.rejected.map((item) => item.fileName));
  const filesAfter: FileAnalysis = { ...files, migrated: copy.copied + copy.skipped, unsupportedType: files.unsupportedType + rejectedNames.size, anomalies: anomalies.filter((item) => item.code.startsWith("A-RECEIPT")) };
  // V-6, tras la fase 6 (8.6). La base de datos ya está confirmada: si falla, el código es 4.
  const v6 = await deps.receipts.verify(plan.info.receipts, reportedReceiptExpenses(plan.info.receipts, anomalies));
  const checks = [...result.verification.checks, v6].sort((a, b) => a.code.localeCompare(b.code));
  const verification = { ...result.verification, checks, ok: result.verification.ok && v6.ok };
  const withFiles: Partial<ImportReport> = { ...common, anomalies, files: filesAfter, receiptCopy: copy, verification };
  if (copy.failed.length > 0 || !v6.ok) {
    return finish(EXIT.FILES_INCOMPLETE, { ...withFiles, message: "la base de datos está importada, pero la copia de tickets no se ha completado: relanza la misma orden para continuar" });
  }
  return complete(withFiles);
}
