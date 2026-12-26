// Destino PostgreSQL (fases 3 a 5): carga idempotente por `id`, verificación dentro de la
// misma transacción y registro del estado. Usa el Kysely sin acotar (permitido en
// `apps/server/scripts/**`) y NO pasa por `emit`, `recordChange` ni la cola de trabajos.
import type { PlainDate } from "@fogarr/core/lib/dates";
import { sumCents } from "@fogarr/core/lib/money";
import { directBalances } from "@fogarr/module-expenses/domain/ledger";
import type { ExpenseRecurringUnit } from "@fogarr/module-expenses/domain/recurring";
import { sql, type Kysely } from "kysely";
import { isLegacyBcryptHash } from "@/core/auth";
import { jsonb, lockHouseholdKey } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import type { DB } from "@/core/db/schema";
import { occurrenceKey } from "./exclusions";
import { resetSyncLog } from "@/core/sync";
import { changedInFogarr, deletedInFogarr, isOwn, isProtected, PROTECTED_TABLES, keepOwners, mergeRow, settleTagNames, usedCategories, type KeptField, type Merged, type ProtectedTable } from "./fogarr-changes";
import { CHILD_TABLES, LOAD_ORDER, type ImportPlan, type PlannedTable, type Row } from "./plan";
import { normalizeEmail } from "./preflight";
import { matchOccurrences, pendingDate, seriesParts, shareKey, type TargetOccurrence } from "./series";
import type { ImportState, SourceSnapshot, TargetFacts } from "./types";
import { verifyChecksums, type ChecksumRow } from "./checksums";

export const STATE_KEY = "import.killbill";
const CHUNK = 500;

export interface TableLoad {
  created: number;
  updated: number;
  unchanged: number;
  /** Hijas sustituidas: filas de un padre reimportado que ya no están en el plan. */
  replaced: number;
}

export interface LoadResult {
  tables: Partial<Record<PlannedTable, TableLoad>>;
  modulesCreated: number;
  /** Entradas «Datos importados desde killbill» de `core_activity` creadas (una por hogar). */
  activityCreated: number;
  ledger: { accountsCreated: number; transactionsCreated: number; transactionsReplaced: number; transactionsUnchanged: number; /** Retirados: su gasto ya no mueve saldo. */ transactionsRemoved: number };
  /** Hogares con el estado de sincronización reiniciado (A-DEVICES-PAIRED). */
  syncReset: number;
  /** Usuarios cuya contraseña de fogarr se ha conservado (`core_user.id`, apartado 7). */
  keptPasswords: string[];
  /** Datos de la cuenta y del miembro que se quedan como están en fogarr (apartado 8.3). */
  keptFields: KeptField[];
  /** Miembros que son `OWNER` porque sin ellos su hogar se quedaba sin ninguno. */
  keptOwners: string[];
  /** Listas, artículos y categorías borrados en fogarr, que no se vuelven a crear. */
  deletedInFogarr: DeletedRow[];
  /** Categorías borradas en fogarr que vuelven porque las usa algo importado. */
  returnedCategories: string[];
  /** Gastos de killbill que llegan sin una etiqueta suya, porque se borró en fogarr. */
  untaggedExpenses: string[];
  /** Etiquetas de killbill que no se crean: en fogarr ya hay otra con ese nombre, y se usa esa. */
  replacedTags: string[];
  /** Gastos de series que habían creado los dos: se queda el de killbill, y estos son sus ids. */
  replacedOccurrences: string[];
}

export interface DeletedRow {
  table: ProtectedTable;
  id: string;
  /** Solo de los artículos. */
  listId?: string;
}

/** Lo que la carga decide y la verificación necesita: qué filas no cuentan y qué no puede cambiar. */
interface Carried {
  baseline: Baseline;
  /** Estado leído con el cerrojo puesto: el de `facts` puede ser anterior a otra importación. */
  previous: ImportState | null;
  load: LoadResult | null;
  /** Listas privadas antes de cargar → su dueño. */
  privateLists: Map<string, string | null>;
  /** Para el estado: etiqueta de killbill que no se crea → la de fogarr que la sustituye. */
  replacedTags?: Record<string, string>;
}

export interface VerificationCheck {
  code: string;
  ok: boolean;
  detail?: string;
}

export interface BalanceRow {
  householdId: string;
  memberId: string;
  displayName: string;
  sourceFormula: number;
  sourceLedger: number;
  targetLedger: number;
  targetFormula: number;
  ok: boolean;
}

export interface VerificationResult {
  ok: boolean;
  checks: VerificationCheck[];
  balances: BalanceRow[];
  checksums: ChecksumRow[];
}

export interface ImportTransaction {
  load(plan: ImportPlan, options: { resetSync: boolean }): Promise<LoadResult>;
  verify(snapshot: SourceSnapshot, plan: ImportPlan, options: { acceptSourceDrift: boolean }): Promise<VerificationResult>;
  recordState(state: ImportState, plan: ImportPlan): Promise<void>;
}

/** Series que esperaban a killbill y ya no: las que fogarr crea desde ahora y las que siguen en pausa. */
export interface Cutover {
  activated: string[];
  paused: string[];
  /** killbill ya no las creaba: pasan a estar en pausa. */
  stopped: string[];
}

export interface ImportTarget {
  facts(): Promise<TargetFacts>;
  /** Ejecuta `work` en UNA transacción; si `commit` es falso, la revierte. */
  withTransaction<T>(work: (tx: ImportTransaction) => Promise<{ commit: boolean; value: T }>): Promise<T>;
  /** El cambio definitivo: fogarr pasa a crear los gastos de las series importadas y no se importa más. */
  seal(now: Date): Promise<Cutover>;
}

type Db = Kysely<DB>;
type AnyDb = Kysely<Record<string, Record<string, unknown>>>;
type Baseline = NonNullable<ImportState["baseline"]>;
class Rollback extends Error {}

/** Hogares sin nadie activo en killbill (4.3). */
const emptyInSource = (plan: ImportPlan) => new Set(plan.anomalies.find((item) => item.code === "A-EMPTY-SPACE")?.ids ?? []);

/** Valor comparable: instantes en ISO, listas y objetos en JSON. */
function comparable(value: unknown): string {
  if (value === null || value === undefined) return "∅";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function differs(planned: Row, existing: Record<string, unknown>): boolean {
  return Object.keys(planned).some((column) => comparable(planned[column]) !== comparable(existing[column]));
}

function chunks<T>(items: readonly T[], size = CHUNK): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < items.length; start += size) result.push(items.slice(start, start + size));
  return result;
}

/** `tagIds` es `TEXT[]`: se escribe como literal de lista de PostgreSQL. */
function writable(table: PlannedTable, row: Row): Record<string, unknown> {
  if (table === "expenses_recurring_series") return { ...row, tagIds: sql`${row["tagIds"] as string[]}::text[]` };
  return row;
}

/** Lo que se comprobó antes de abrir la transacción ya no vale: no se escribe nada. */
const changedMeanwhile = (what: string) => new Error(`${what} mientras se preparaba la importación: vuelve a lanzarla`);

/**
 * Quita de los gastos y las series del plan las etiquetas borradas en fogarr y pone la que sustituye a las
 * que no se crean. Devuelve los gastos que se quedan sin alguna.
 */
function retag(plan: ImportPlan, deleted: ReadonlySet<string>, replaced: ReadonlyMap<string, string>): string[] {
  const untagged = new Set<string>();
  const links = new Map<string, Row>();
  for (const row of plan.tables.expenses_expense_tag) {
    const tagId = String(row["tagId"]);
    if (deleted.has(tagId)) {
      untagged.add(String(row["expenseId"]));
      continue;
    }
    const other = replaced.get(tagId);
    const link = other === undefined ? row : { ...row, id: `et_${String(row["expenseId"])}_${other}`, tagId: other };
    links.set(link.id, link);
  }
  plan.tables.expenses_expense_tag = [...links.values()];
  for (const row of plan.tables.expenses_recurring_series) {
    row["tagIds"] = [...new Set((row["tagIds"] as string[]).filter((id) => !deleted.has(id)).map((id) => replaced.get(id) ?? id))];
  }
  return [...untagged].sort();
}

async function readState(db: Db): Promise<ImportState | null> {
  const row = await db.selectFrom("core_instance_setting").select("value").where("key", "=", STATE_KEY).executeTakeFirst();
  return (row?.value as ImportState | undefined) ?? null;
}

/** Una importación (o un sellado) cada vez, hasta el final de la transacción. */
const lockState = (db: Db) => sql`select pg_advisory_xact_lock(hashtext(${STATE_KEY}))`.execute(db);

/** Los identificadores nunca se pierden: con ellos se sabe qué se ha borrado en fogarr. */
function joinIds(a: Record<string, string[]>, b: Record<string, string[]>): Record<string, string[]> {
  return Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((table) => [table, [...new Set([...(a[table] ?? []), ...(b[table] ?? [])])]]));
}

async function writeState(db: Db, state: ImportState): Promise<void> {
  const value = jsonb(state);
  await db
    .insertInto("core_instance_setting")
    .values({ key: STATE_KEY, value })
    .onConflict((conflict) => conflict.column("key").doUpdateSet({ value, updatedAt: new Date() }))
    .execute();
}

async function loadTable(db: AnyDb, table: PlannedTable, rows: readonly Row[], plan: ImportPlan): Promise<TableLoad> {
  const result: TableLoad = { created: 0, updated: 0, unchanged: 0, replaced: 0 };
  const child = (CHILD_TABLES as Partial<Record<PlannedTable, { parent: string; parentTable: PlannedTable }>>)[table];
  if (child) {
    const parents = plan.tables[child.parentTable].map((row) => row.id);
    const keep = new Set(rows.map((row) => row.id));
    for (const ids of chunks(parents)) {
      const current = await db.selectFrom(table).select("id").where(child.parent, "in", ids).execute();
      const stale = current.map((row) => String(row["id"])).filter((id) => !keep.has(id));
      for (const part of chunks(stale)) await db.deleteFrom(table).where("id", "in", part).execute();
      result.replaced += stale.length;
    }
  }
  const toInsert: Row[] = [];
  for (const part of chunks(rows)) {
    const existing = new Map((await db.selectFrom(table).selectAll().where("id", "in", part.map((row) => row.id)).execute()).map((row) => [String(row["id"]), row]));
    for (const planned of part) {
      const current = existing.get(planned.id);
      // Quién administra se decide en fogarr en cuanto la cuenta existe (RF-NUC-18): reimportar no
      // devuelve ni quita la administración.
      const row = table === "core_user" && current ? { ...planned, isInstanceAdmin: current["isInstanceAdmin"] } : planned;
      if (!current) {
        toInsert.push(row);
      } else if (differs(row, current)) {
        const { id, ...values } = writable(table, row) as Row;
        await db.updateTable(table).set(values).where("id", "=", id).execute();
        result.updated += 1;
      } else {
        result.unchanged += 1;
      }
    }
  }
  for (const part of chunks(toInsert)) await db.insertInto(table).values(part.map((row) => writable(table, row))).execute();
  result.created = toInsert.length;
  return result;
}

/**
 * Usuarios del plan cuya contraseña es de fogarr y no se toca (apartado 7). La importación deja
 * `cred_<userId>` con `updatedAt = createdAt`; cambiarla o restablecerla mueve `updatedAt`, y el
 * re-hash a scrypt al entrar no (`@/core/auth`). Un hash bcrypt solo puede venir de killbill, y una
 * fila con otro `id`, solo de fogarr (primera contraseña con un enlace). Ante la duda, se conserva.
 * Bloquea al usuario y después su credencial, como `lockUser`: nadie cambia su contraseña, ni
 * estrena la primera, entre esta lectura y el final de la transacción.
 */
async function fogarrPasswords(db: Db, plan: ImportPlan): Promise<Set<string>> {
  const userIds = plan.tables.core_user.map((row) => row.id);
  await selectIn(userIds, (part) => db.selectFrom("core_user").select("id").where("id", "in", part).orderBy("id").forNoKeyUpdate().execute());
  const rows = await selectIn(userIds, (part) =>
    db.selectFrom("core_account").select(["id", "userId", "password", "createdAt", "updatedAt"]).where("providerId", "=", "credential").where("userId", "in", part).orderBy("id").forUpdate().execute(),
  );
  const own = rows.filter((row) => row.id !== `cred_${row.userId}` || (row.password !== null && !isLegacyBcryptHash(row.password) && row.updatedAt.getTime() !== row.createdAt.getTime()));
  return new Set(own.map((row) => row.userId));
}

/**
 * Filas de una tabla con lo cambiado en fogarr puesto encima (`mergeRow`), sin las borradas allí. Las
 * bloquea: nadie las cambia entre esta lectura y el final de la transacción. Orden de bloqueo:
 * cuentas → hogares → miembros, como al cambiar el perfil o un miembro.
 */
async function respectFogarr(db: Db, table: ProtectedTable, plan: ImportPlan, previous: ImportState | null, result: LoadResult, carried: Carried, touched: Set<string>): Promise<Row[]> {
  const { baseline } = carried;
  let rows = plan.tables[table];
  const read = (column: string, ids: readonly string[]) =>
    selectIn([...ids].sort(), (part) => (db as unknown as AnyDb).selectFrom(table).selectAll().where(column, "in", part).orderBy("id").forNoKeyUpdate().execute());
  // De los hogares, todos sus miembros: también los que solo existen en fogarr pueden ser OWNER.
  const existing = table === "core_member" || table === "expenses_tag" ? await read("householdId", [...plan.households.keys()]) : await read("id", rows.map((row) => row.id));
  const current = new Map(existing.map((row) => [String(row["id"]), row]));
  if (table === "core_user" || table === "core_household") {
    // Borrar una cuenta o un hogar entre la lectura previa y los bloqueos: volvería a crearse.
    const imported = new Set(previous?.ids[table] ?? []);
    if (rows.some((row) => imported.has(row.id) && !current.has(row.id))) throw changedMeanwhile("Se ha borrado una cuenta o un hogar en fogarr");
  }
  // La ficha de quien borró su cuenta se queda como la dejó: sin cuenta, con el nombre que eligió y de baja.
  if (table === "core_member") rows = rows.filter((row) => !plan.formerMembers.has(row.id) || !current.has(row.id));
  const goneLists = new Set(result.deletedInFogarr.filter((item) => item.table === "lists_list").map((item) => item.id));
  const replacements = new Map<string, string>();
  const lostTags: Row[] = [];
  if (table === "expenses_tag") {
    // Las que se cambiaron por una de fogarr siguen con ella aunque se renombre; si se borró, no vuelven con el mismo nombre.
    for (const row of rows) {
      const holder = previous?.replacedTags?.[row.id];
      if (holder === undefined || current.has(row.id)) continue;
      if (current.has(holder)) replacements.set(row.id, holder);
      else lostTags.push(row);
    }
    rows = rows.filter((row) => !replacements.has(row.id) && !lostTags.includes(row));
  }
  const { deleted, returned } = deletedInFogarr(table, rows, new Set(current.keys()), previous, table === "expenses_category" ? { used: usedCategories(plan.tables) } : { lists: goneLists });
  deleted.push(...lostTags);
  if (deleted.length > 0) {
    const gone = new Set(deleted.map((row) => row.id));
    rows = rows.filter((row) => !gone.has(row.id));
    result.deletedInFogarr.push(...deleted.map((row) => ({ table, id: row.id, ...(table === "lists_item" ? { listId: String(row["listId"]) } : {}) })));
  }
  result.returnedCategories.push(...returned);
  if (table === "lists_list") for (const row of existing) if (row["visibility"] !== "HOUSEHOLD") carried.privateLists.set(String(row["id"]), (row["ownerMemberId"] as string | null) ?? null);
  if (table === "expenses_recurring_series") await attachParts(db, plan, rows, existing);
  const merged = new Map<string, Merged>(rows.map((row) => [row.id, mergeRow(table, row, current.get(row.id), previous)]));
  if (table === "expenses_tag") {
    const replaced = new Map([...replacements, ...settleTagNames(merged, existing)]);
    result.replacedTags = [...replaced.keys()].sort();
    result.untaggedExpenses = retag(plan, new Set(deleted.map((row) => row.id)), replaced);
    carried.replacedTags = { ...previous?.replacedTags, ...Object.fromEntries(replaced) };
    plan.tables.expenses_tag = plan.tables.expenses_tag.filter((row) => !replaced.has(row.id));
  }
  if (table === "core_member") result.keptOwners = keepOwners(merged, existing, rows, emptyInSource(plan), await cannotEnter(db, [...merged.values()].map((item) => item.row["userId"])));
  if (table === "expenses_recurring_series") await settleSeries(db, plan, merged, current);
  result.keptFields.push(...[...merged.values()].flatMap((item) => item.kept));
  baseline[table] = { ...previous?.baseline?.[table], ...Object.fromEntries([...merged].map(([id, item]) => [id, item.baseline])) };
  const loaded = [...merged.values()].map((item) => item.row);
  if (table === "core_user") await assertFreeEmails(db, loaded);
  // La verificación mira lo que se escribe, no lo que traía killbill.
  if (table === "expenses_recurring_series") plan.tables[table] = loaded;
  if (table === "lists_list" || table === "lists_item") {
    for (const row of loaded) {
      const before = current.get(row.id);
      if (table === "lists_list" ? before && differs(row, before) : !before || differs(row, before)) touched.add(String(table === "lists_list" ? row.id : (before?.["listId"] ?? row["listId"])));
    }
  }
  return loaded;
}

/** Ningún correo que se va a escribir es ya de otra cuenta. Lo comprobó el control previo, sin bloquear nada. */
async function assertFreeEmails(db: Db, rows: readonly Row[]): Promise<void> {
  const ownerOf = new Map(rows.flatMap((row) => (typeof row["email"] === "string" ? [[row["email"], row.id] as const] : [])));
  const taken = await selectIn([...ownerOf.keys()], (part) => db.selectFrom("core_user").select(["id", "email"]).where("email", "in", part).execute());
  if (taken.some((row) => ownerOf.get(row.email ?? "") !== row.id)) throw changedMeanwhile("Un correo ha pasado a ser de otra cuenta en fogarr");
}

const partsOf = (db: Db, ids: readonly string[]) => selectIn(ids, (part) => db.selectFrom("expenses_recurring_split").selectAll().where("seriesId", "in", part).orderBy("id").execute());

/** Pone en cada serie, la de killbill y la de fogarr, su reparto (`parts`): es un solo dato con el importe. */
async function attachParts(db: Db, plan: ImportPlan, rows: readonly Row[], existing: Record<string, unknown>[]): Promise<void> {
  const current = await partsOf(db, existing.map((row) => String(row["id"])));
  for (const row of rows) row["parts"] = seriesParts(row, plan.tables.expenses_recurring_split.filter((part) => part["seriesId"] === row.id));
  for (const row of existing) row["parts"] = seriesParts(row, current.filter((part) => part.seriesId === row["id"]));
}

/**
 * Lo de una serie que no es campo a campo: las partes van con el importe que se quede, y la próxima fecha es la
 * primera sin gasto (`pendingDate`). Cambia `merged` y el plan.
 */
async function settleSeries(db: Db, plan: ImportPlan, merged: ReadonlyMap<string, Merged>, current: ReadonlyMap<string, Record<string, unknown>>): Promise<void> {
  const own = [...merged].filter(([, item]) => isOwn(item, "split")).map(([id]) => id);
  const kept = await partsOf(db, own);
  const ids = new Set(own);
  plan.tables.expenses_recurring_split = [...plan.tables.expenses_recurring_split.filter((part) => !ids.has(String(part["seriesId"]))), ...kept.map((part): Row => ({ ...part }))];
  const tags = new Set((await selectIn([...plan.households.keys()], (part) => db.selectFrom("expenses_tag").select("id").where("householdId", "in", part).execute())).map((row) => row.id));
  const taken = await takenDates(db, plan, [...merged.keys(), ...plan.movedSeries.map((item) => item.id)]);
  const killbill = new Map(plan.tables.expenses_recurring_series.map((row) => [row.id, { unit: row["unit"] as ExpenseRecurringUnit, nextRunDate: String(row["nextRunDate"]) as PlainDate }]));
  for (const [id, item] of merged) {
    delete item.row["parts"];
    // Al borrar una etiqueta, fogarr no la quita de las series.
    if (isOwn(item, "tags")) item.row["tagIds"] = (item.row["tagIds"] as string[]).filter((tag) => tags.has(tag));
    const theirs = killbill.get(id);
    if (!current.has(id) || !theirs) continue;
    settleDate(item.row, theirs, isOwn(item, "schedule"), taken.get(id));
  }
  // La de un gasto pasado a compartido no está en el plan: se siguen su próxima fecha y su final.
  const moved = await selectIn(plan.movedSeries.map((item) => item.id), (part) =>
    db.selectFrom("expenses_recurring_series").select(["id", "unit", "every", "startDate", "anchorDay", "endDate", "nextRunDate", "status", "updatedAt"]).where("id", "in", part).where("awaitsImport", "=", true).where("status", "!=", "ENDED").forNoKeyUpdate().execute(),
  );
  for (const before of moved) {
    const theirs = plan.movedSeries.find((item) => item.id === before.id) as (typeof plan.movedSeries)[number];
    const row: Row = { ...before };
    if (theirs.isActive) settleDate(row, theirs, true, taken.get(before.id));
    else row["status"] = "ENDED";
    if (row["status"] === before.status && row["nextRunDate"] === before.nextRunDate) continue;
    await db.updateTable("expenses_recurring_series").set({ status: row["status"] as typeof before.status, nextRunDate: String(row["nextRunDate"]), updatedAt: new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)) }).where("id", "=", before.id).execute();
  }
}

/** Pone en `row` su próxima fecha. Si con su fecha de fin ya no queda ninguna, la serie ha terminado. */
function settleDate(row: Row, killbill: { unit: ExpenseRecurringUnit; nextRunDate: PlainDate }, own: boolean, taken: ReadonlySet<string> = new Set()): void {
  const rule = { unit: row["unit"] as ExpenseRecurringUnit, every: Number(row["every"]), startDate: String(row["startDate"]) as PlainDate, anchorDay: row["anchorDay"] as number | null, endDate: row["endDate"] as PlainDate | null };
  const date = pendingDate(rule, killbill, own ? (String(row["nextRunDate"]) as PlainDate) : null, taken);
  if (date !== null) row["nextRunDate"] = date;
  else if (row["status"] === "ACTIVE") row["status"] = "ENDED";
}

/** Fechas de cada serie que ya tienen gasto, en fogarr o en lo que se va a importar. */
async function takenDates(db: Db, plan: ImportPlan, ids: readonly string[]): Promise<Map<string, Set<string>>> {
  const existing = await selectIn(ids, (part) => db.selectFrom("expenses_expense").select(["seriesId", "occurrenceDate"]).where("seriesId", "in", part).where("occurrenceDate", "is not", null).execute());
  const result = new Map<string, Set<string>>();
  for (const { seriesId, occurrenceDate } of [...existing, ...plan.tables.expenses_expense.map((row) => ({ seriesId: row["seriesId"], occurrenceDate: row["occurrenceDate"] }))]) {
    if (typeof seriesId !== "string" || typeof occurrenceDate !== "string") continue;
    result.set(seriesId, (result.get(seriesId) ?? new Set()).add(occurrenceDate));
  }
  return result;
}

type Found = Array<{ id: string }>;

/** De esos gastos, los que tienen un documento, un coste o un tutor. */
async function tiedExpenses(db: Db, ids: readonly string[]): Promise<Found> {
  return [
    await selectIn(ids, (part) => db.selectFrom("core_document").select("subjectId as id").where("subjectModule", "=", "expenses").where("subjectType", "=", "expense").where("subjectId", "in", part).execute()),
    await selectIn(ids, (part) => db.selectFrom("core_cost").select("providerRefId as id").where("providerModule", "=", "expenses").where("providerRefId", "in", part).execute()),
    await selectIn(ids, (part) => db.selectFrom("expenses_split_charge").select("expenseId as id").where("expenseId", "in", part).execute()),
    await selectIn(ids, (part) => db.selectFrom("expenses_guardian_transfer").select("triggerId as id").where("triggerId", "in", part).execute()),
    await selectIn(ids, (part) => db.selectFrom("expenses_guardian_transfer").select("debtId as id").where("debtId", "in", part).execute()),
    await selectIn(ids, (part) => db.selectFrom("expenses_guardian_transfer").select("supportId as id").where("supportId", "in", part).execute()),
  ].flatMap((rows) => rows.flatMap((row) => (row.id === null ? [] : [{ id: row.id }])));
}

/** Fotos de esos gastos. Las que copió la importación (`kb_…`) no cuentan: vuelve a copiarlas. */
const ownPhotos = (db: Db, ids: readonly string[]): Promise<Found> =>
  selectIn(ids, (part) => db.selectFrom("core_attachment_link").select("refId as id").where("refModule", "=", "expenses").where("refType", "=", "expense").where("refId", "in", part).where("attachmentId", "not like", "kb\\_%").execute());

/** Dónde está cada gasto importado. */
async function expenseHomes(db: Db, ids: readonly string[]): Promise<Map<string, { householdId: string; tied: boolean }>> {
  const rows = await selectIn(ids, (part) => db.selectFrom("expenses_expense").select(["id", "householdId"]).where("id", "in", part).execute());
  const present = rows.map((row) => row.id);
  const tied = new Set([...(await tiedExpenses(db, present)), ...(await ownPhotos(db, present))].map((row) => row.id));
  return new Map(rows.map((row) => [row.id, { householdId: row.householdId, tied: tied.has(row.id) }]));
}

/** El turno de quien crea un documento (`lockSeries` de `@/core/reminders`): sin él, uno creado ahora quedaría sin su gasto. */
async function lockDocuments(db: Db, households: Iterable<string>): Promise<void> {
  for (const id of [...new Set(households)].sort()) await lockHouseholdKey(db, id, "core.reminder");
}

/**
 * Gastos y series que en killbill han cambiado de hogar (compartir uno personal): sus filas de fogarr son del otro,
 * con sus miembros, así que se quitan y se cargan de nuevo. De la serie vuelve lo de killbill, salvo que alguien la
 * pausara o la terminara en fogarr: se devuelve qué estado hay que reponer.
 */
async function rehome(db: Db, plan: ImportPlan, previous: ImportState | null): Promise<Map<string, "PAUSED" | "ENDED">> {
  const homeOf = new Map(plan.tables.expenses_expense.map((row) => [row.id, String(row["householdId"])]));
  const moved = (await selectIn([...homeOf.keys()], (part) => db.selectFrom("expenses_expense").select(["id", "householdId"]).where("id", "in", part).execute())).filter((row) => homeOf.get(row.id) !== row.householdId);
  if (moved.length > 0) {
    const ids = moved.map((row) => row.id);
    // Las filas y después el turno, como al borrar un gasto en fogarr.
    await selectIn([...ids].sort(), (part) => db.selectFrom("expenses_expense").select("id").where("id", "in", part).orderBy("id").forUpdate().execute());
    await lockDocuments(db, moved.map((row) => row.householdId));
    if ([...(await expenseHomes(db, ids)).values()].some((item) => item.tied)) throw changedMeanwhile("Ha cambiado en fogarr un gasto que en killbill está en otro hogar");
    for (const part of chunks(ids)) {
      await db.deleteFrom("core_attachment_link").where("refModule", "=", "expenses").where("refType", "=", "expense").where("refId", "in", part).execute();
      await db.deleteFrom("expenses_expense").where("id", "in", part).execute();
    }
  }
  const seriesHome = new Map(plan.tables.expenses_recurring_series.map((row) => [row.id, String(row["householdId"])]));
  const series = (await selectIn([...seriesHome.keys()].sort(), (part) => db.selectFrom("expenses_recurring_series").select(["id", "householdId", "status"]).where("id", "in", part).orderBy("id").forUpdate().execute())).filter((row) => seriesHome.get(row.id) !== row.householdId);
  for (const part of chunks(series.map((row) => row.id))) {
    await db.updateTable("expenses_expense").set({ seriesId: null, occurrenceDate: null }).where("seriesId", "in", part).execute();
    await db.deleteFrom("expenses_recurring_series").where("id", "in", part).execute();
  }
  return new Map(series.flatMap((row) => ((row.status === "PAUSED" || row.status === "ENDED") && changedInFogarr("expenses_recurring_series", "status", row, previous) ? [[row.id, row.status] as const] : [])));
}

/** Los gastos de series que hay en fogarr, con lo que hace falta para compararlos con los de killbill. */
async function occurrencesIn(db: Db, households?: readonly string[]): Promise<TargetOccurrence[]> {
  const columns = ["id", "householdId", "seriesId", "occurrenceDate", "amountCents", "paidByMemberId", "receiptAttachmentId", "createdAt", "updatedAt"] as const;
  const query = db.selectFrom("expenses_expense").select(columns).where("seriesId", "is not", null).where("occurrenceDate", "is not", null).orderBy("id");
  const rows = households ? await selectIn(households, (part) => query.where("householdId", "in", part).forUpdate().execute()) : await query.execute();
  const ids = rows.map((row) => row.id);
  const parts = await selectIn(ids, (part) => db.selectFrom("expenses_split").select(["expenseId", "memberId", "amountCents"]).where("expenseId", "in", part).execute());
  const touched = new Set(
    [
      await selectIn(ids, (part) => db.selectFrom("core_attachment_link").select("refId as id").where("refModule", "=", "expenses").where("refType", "=", "expense").where("refId", "in", part).execute()),
      await tiedExpenses(db, ids),
    ].flatMap((found) => found.map((row) => row.id)),
  );
  const sharesOf = new Map<string, typeof parts>();
  for (const part of parts) sharesOf.set(part.expenseId, [...(sharesOf.get(part.expenseId) ?? []), part]);
  return rows.map((row) => ({
    id: row.id,
    householdId: row.householdId,
    seriesId: String(row.seriesId),
    occurrenceDate: String(row.occurrenceDate),
    amountCents: row.amountCents,
    paidByMemberId: row.paidByMemberId,
    shares: shareKey(sharesOf.get(row.id) ?? []),
    touched: touched.has(row.id) || row.receiptAttachmentId !== null || row.updatedAt.getTime() !== row.createdAt.getTime(),
  }));
}

/** Quita el gasto que creó fogarr donde killbill trae el mismo, antes de cargar los gastos. */
async function settleOccurrences(db: Db, plan: ImportPlan, previous: ImportState | null, result: LoadResult): Promise<void> {
  const match = async () => matchOccurrences(plan.tables, await occurrencesIn(db, [...plan.households.keys()].sort()), new Set(previous?.ids["expenses_expense"] ?? []));
  let found = await match();
  if (found.replaced.length > 0) {
    await lockDocuments(db, found.replaced.map((item) => item.householdId));
    found = await match();
  }
  const { replaced, conflicts, released } = found;
  if (conflicts.length > 0) throw changedMeanwhile("Ha cambiado un gasto recurrente en fogarr");
  for (const part of chunks(replaced.map((item) => item.id))) await db.deleteFrom("expenses_expense").where("id", "in", part).execute();
  for (const part of chunks(released)) await db.updateTable("expenses_expense").set({ occurrenceDate: null }).where("id", "in", part).execute();
  result.replacedOccurrences = replaced.map((item) => item.killbill).sort();
}

/** De esas cuentas, las desactivadas y las de invitado. */
async function cannotEnter(db: Db, userIds: readonly unknown[]): Promise<Set<string>> {
  const ids = [...new Set(userIds.filter((id): id is string => typeof id === "string"))];
  const rows = await selectIn(ids, (part) => db.selectFrom("core_user").select("id").where("id", "in", part).where((eb) => eb.or([eb("disabledAt", "is not", null), eb("isGuest", "=", true)])).execute());
  return new Set(rows.map((row) => row.id));
}

/**
 * Lo que Listas hace al salir un miembro (RF-LIS-15 CA4, RF-LIS-06), para las bajas que llegan de killbill:
 * la importación no emite eventos. Sus artículos pendientes quedan sin asignar y sus listas privadas,
 * archivadas. Y las listas que ya existían y han cambiado suben de revisión, como en cualquier escritura.
 */
async function settleLists(db: Db, plan: ImportPlan, created: ReadonlySet<string>, touched: Set<string>, now: Date, result: LoadResult): Promise<void> {
  const departed = await selectIn([...plan.households.keys()], (part) => db.selectFrom("core_member").select("id").where("householdId", "in", part).where("status", "<>", "ACTIVE").execute());
  const released = new Set<string>();
  for (const part of chunks(departed.map((row) => row.id))) {
    for (const row of await db.updateTable("lists_item").set({ assignedToMemberId: null, updatedAt: now }).where("assignedToMemberId", "in", part).where("isChecked", "=", false).returning(["id", "listId"]).execute()) {
      touched.add(row.listId);
      released.add(row.id);
    }
    for (const row of await db.updateTable("lists_list").set({ archivedAt: now, updatedAt: now }).where("visibility", "=", "PRIVATE").where("ownerMemberId", "in", part).where("archivedAt", "is", null).returning("id").execute()) touched.add(row.id);
  }
  // Esas asignaciones, al final, no se han conservado.
  result.keptFields = result.keptFields.filter((item) => !(item.field === "assignedToMemberId" && released.has(item.id)));
  for (const part of chunks([...touched].filter((id) => !created.has(id)))) await db.updateTable("lists_list").set((eb) => ({ revision: eb("revision", "+", 1) })).where("id", "in", part).execute();
}

/** Los gastos pasados a un hogar compartido en fogarr (RF-GAS-08), por identificador y por serie y fecha. */
async function movedExpenses(db: Db): Promise<Pick<TargetFacts, "movedExpenses" | "movedOccurrences">> {
  const rows = await db.selectFrom("expenses_shared_expense").select(["householdId", "expenseId", "seriesId", "occurrenceDate"]).execute();
  return {
    movedExpenses: new Set(rows.map((row) => `${row.householdId}|${row.expenseId}`)),
    movedOccurrences: new Map(rows.flatMap((row) => (row.seriesId !== null && row.occurrenceDate !== null ? [[occurrenceKey(row.householdId, row.seriesId, row.occurrenceDate), row.expenseId] as const] : []))),
  };
}

/** Lápidas que faltan: la huella de un gasto trasladado o borrado en fogarr ya tiene allí la suya (única por hogar). */
async function newTombstones(db: Db, rows: Row[]): Promise<Row[]> {
  const present = await selectIn([...new Set(rows.map((row) => String(row["householdId"])))], (part) => db.selectFrom("expenses_import_tombstone").select(["id", "householdId", "importFingerprint"]).where("householdId", "in", part).execute());
  const idOf = new Map(present.map((row) => [`${row.householdId}|${row.importFingerprint}`, row.id]));
  return rows.filter((row) => (idOf.get(`${String(row["householdId"])}|${String(row["importFingerprint"])}`) ?? row.id) === row.id);
}

/** Activas en fogarr y a la espera de killbill, que ya no las crea: las terminó, las borró o borró su hogar. */
async function stoppedSeries(db: Db, plan: ImportPlan, previous: ImportState | null): Promise<string[]> {
  const waiting = await db.selectFrom("expenses_recurring_series").select(["id", "householdId"]).where("awaitsImport", "=", true).where("status", "=", "ACTIVE").orderBy("id").execute();
  const before = new Set(previous?.stoppedSeries ?? []);
  // De un hogar que esta vez no se ha mirado vale lo que se supiera.
  const looked = (householdId: string) => plan.households.has(householdId) || (!plan.partial && !plan.exclude.closingHouseholds.has(householdId));
  return waiting.filter((row) => (looked(row.householdId) ? !plan.liveSeries.has(row.id) : before.has(row.id))).map((row) => row.id);
}

/** Lo que se guarda para la próxima vez: ids y huellas, sin nada de lo que ya no está. */
async function nextState(db: Db, plan: ImportPlan, state: ImportState, carried: Carried): Promise<ImportState> {
  const ids = Object.fromEntries(Object.entries(joinIds(carried.previous?.ids ?? {}, state.ids)).map(([table, list]) => [table, list.filter((id) => !plan.forget[table]?.has(id))]));
  const baseline: Baseline = {};
  for (const table of PROTECTED_TABLES) {
    const marks = carried.baseline[table] ?? carried.previous?.baseline?.[table] ?? {};
    const present = new Set((await selectIn(Object.keys(marks), (part) => (db as unknown as AnyDb).selectFrom(table).select("id").where("id", "in", part).execute())).map((row) => String(row["id"])));
    baseline[table] = Object.fromEntries(Object.entries(marks).filter(([id]) => present.has(id) && !plan.formerMembers.has(id)));
  }
  // Ni ids de filas que ya no están, salvo donde faltar significa «borrado en fogarr».
  for (const table of LOAD_ORDER) {
    // Una serie no se borra en fogarr: la que falta se fue con su hogar.
    if ((isProtected(table) && table !== "expenses_recurring_series") || !ids[table]) continue;
    const present = new Set((await selectIn(ids[table], (part) => (db as unknown as AnyDb).selectFrom(table).select("id").where("id", "in", part).execute())).map((row) => String(row["id"])));
    ids[table] = ids[table].filter((id) => present.has(id));
  }
  const replacedTags = Object.fromEntries(Object.entries(carried.replacedTags ?? carried.previous?.replacedTags ?? {}).filter(([id]) => !plan.forget["expenses_tag"]?.has(id)));
  return { ...state, ids, baseline, stoppedSeries: await stoppedSeries(db, plan, carried.previous), ...(Object.keys(replacedTags).length > 0 ? { replacedTags } : {}) };
}

async function loadLedger(db: Db, plan: ImportPlan, now: Date): Promise<LoadResult["ledger"]> {
  const result = { accountsCreated: 0, transactionsCreated: 0, transactionsReplaced: 0, transactionsUnchanged: 0, transactionsRemoved: 0 };
  // Cuentas: la que ya exista para el miembro se reutiliza (única por (householdId, memberId)).
  const accountOf = new Map<string, string>();
  const memberIds = plan.ledger.accounts.map((account) => account.memberId);
  for (const ids of chunks(memberIds)) {
    for (const row of await db.selectFrom("expenses_ledger_account").select(["id", "memberId"]).where("memberId", "in", ids).execute()) accountOf.set(row.memberId, row.id);
  }
  const missing = plan.ledger.accounts.filter((account) => !accountOf.has(account.memberId));
  for (const part of chunks(missing)) {
    await db.insertInto("expenses_ledger_account").values(part.map((account) => ({ ...account, createdAt: now, updatedAt: now }))).execute();
  }
  for (const account of missing) accountOf.set(account.memberId, account.id);
  result.accountsCreated = missing.length;

  // Asientos: se comparan con los existentes por `dedupeKey`; solo se sustituyen los distintos.
  const existing = new Map<string, { id: string; amountCents: number; postedDate: string; entries: string }>();
  for (const part of chunks(plan.ledger.transactions)) {
    const txs = await db
      .selectFrom("expenses_ledger_transaction")
      .select(["id", "householdId", "dedupeKey", "amountCents", "postedDate"])
      .where("dedupeKey", "in", part.map((tx) => tx.dedupeKey))
      .execute();
    const entries = txs.length === 0 ? [] : await db.selectFrom("expenses_ledger_entry").select(["transactionId", "accountId", "amountCents"]).where("transactionId", "in", txs.map((tx) => tx.id)).execute();
    for (const tx of txs) {
      const own = entries.filter((entry) => entry.transactionId === tx.id).map((entry) => `${entry.accountId}:${entry.amountCents}`).sort().join(",");
      existing.set(`${tx.householdId}|${tx.dedupeKey}`, { id: tx.id, amountCents: tx.amountCents, postedDate: tx.postedDate, entries: own });
    }
  }
  const replace: string[] = [];
  const insert: typeof plan.ledger.transactions = [];
  for (const tx of plan.ledger.transactions) {
    const current = existing.get(`${tx.householdId}|${tx.dedupeKey}`);
    const entries = tx.entries.map((entry) => `${accountOf.get(entry.memberId)}:${entry.amountCents}`).sort().join(",");
    if (current && current.amountCents === tx.amountCents && current.postedDate === tx.postedDate && current.entries === entries) {
      result.transactionsUnchanged += 1;
      continue;
    }
    if (current) {
      replace.push(current.id);
      result.transactionsReplaced += 1;
    } else {
      result.transactionsCreated += 1;
    }
    insert.push(tx);
  }
  // Asiento de un gasto del plan que ya no mueve saldo (sin partes, de un hogar en el que solo queda
  // quien lo pagó): se retira, o el libro no cuadraría. Los de liquidaciones NO: uno que sobra es un pago
  // confirmado o anulado en fogarr, y V-1 detiene la importación en vez de deshacerlo en silencio.
  const plannedKeys = new Set(plan.ledger.transactions.map((tx) => `${tx.householdId}|${tx.dedupeKey}`));
  const posted = await selectIn(plan.tables.expenses_expense.map((row) => row.id), (part) => db.selectFrom("expenses_ledger_transaction").select(["id", "householdId", "dedupeKey"]).where("expenseId", "in", part).execute());
  const stale = posted.filter((tx) => !plannedKeys.has(`${tx.householdId}|${tx.dedupeKey}`)).map((tx) => tx.id);
  replace.push(...stale);
  result.transactionsRemoved = stale.length;
  // killbill no tiene tutores: al reponer sus partes, lo cargado a un tutor al editar el gasto en fogarr ya no
  // vale y dejaría el asiento sin cuadrar con sus cargos (RF-GAS-19).
  for (const part of chunks(plan.tables.expenses_expense.map((row) => row.id))) await db.deleteFrom("expenses_split_charge").where("expenseId", "in", part).execute();
  for (const part of chunks(replace)) await db.deleteFrom("expenses_ledger_transaction").where("id", "in", part).execute();
  for (const part of chunks(insert)) {
    await db
      .insertInto("expenses_ledger_transaction")
      .values(part.map((tx) => ({ id: tx.id, householdId: tx.householdId, kind: tx.kind, dedupeKey: tx.dedupeKey, amountCents: tx.amountCents, postedDate: tx.postedDate, expenseId: tx.expenseId, settlementId: tx.settlementId, attribution: null, createdAt: now, updatedAt: now })))
      .execute();
    await db
      .insertInto("expenses_ledger_entry")
      .values(
        part.flatMap((tx) =>
          tx.entries.map((entry) => ({ id: `le_${tx.id}_${entry.memberId}`, householdId: tx.householdId, transactionId: tx.id, accountId: accountOf.get(entry.memberId) as string, amountCents: entry.amountCents, createdAt: now })),
        ),
      )
      .execute();
  }
  return result;
}

async function load(db: Db, plan: ImportPlan, options: { resetSync: boolean }, now: Date, carried: Carried): Promise<LoadResult> {
  const result: LoadResult = { tables: {}, modulesCreated: 0, activityCreated: 0, ledger: { accountsCreated: 0, transactionsCreated: 0, transactionsReplaced: 0, transactionsUnchanged: 0, transactionsRemoved: 0 }, syncReset: 0, keptPasswords: [], keptFields: [], keptOwners: [], deletedInFogarr: [], returnedCategories: [], untaggedExpenses: [], replacedTags: [], replacedOccurrences: [] };
  carried.load = result;
  // Dos importaciones a la vez: la segunda espera y parte de las huellas que deje la primera.
  await lockState(db);
  const previous = await readState(db);
  if (previous?.sealed) throw new Error("la migración se ha sellado mientras se importaba");
  carried.previous = previous;
  const any = db as unknown as AnyDb;
  // Las listas, antes que nada: sus servicios bloquean la lista y después el hogar. Así nadie la hace
  // privada, ni toca sus artículos, entre que se lee y se escribe. Todas las de esos hogares: `settleLists`
  // escribe también en las creadas en fogarr.
  const existingLists = new Set((await selectIn([...plan.households.keys()].sort(), (part) => db.selectFrom("lists_list").select("id").where("householdId", "in", part).orderBy("id").forNoKeyUpdate().execute())).map((row) => row.id));
  // Los hogares, bloqueados: ninguno se cierra, se borra ni recibe un gasto trasladado hasta terminar.
  // Detrás de las listas, por el mismo orden que sus servicios.
  for (const ids of chunks([...plan.households.keys()].sort())) {
    const rows = await db.selectFrom("core_household").select(["id", "removalDueAt"]).where("id", "in", ids).orderBy("id").forNoKeyUpdate().execute();
    if (rows.some((row) => row.removalDueAt !== null)) throw changedMeanwhile("Un hogar ha quedado a la espera de borrarse en fogarr");
  }
  const plannedExpenses = new Set(plan.tables.expenses_expense.flatMap((row) => [`${String(row["householdId"])}|${row.id}`, occurrenceKey(String(row["householdId"]), row["seriesId"] as string | null, String(row["date"]))]));
  const trail = await movedExpenses(db);
  // Un gasto de killbill se reconoce por su identificador; por su fecha, solo el que había creado fogarr.
  const ofFogarr = [...trail.movedOccurrences].filter(([, id]) => !plan.skipped["expenses_expense"]?.has(id)).map(([key]) => key);
  if ([...trail.movedExpenses, ...ofFogarr].some((key) => plannedExpenses.has(key))) throw changedMeanwhile("Un gasto personal se ha pasado a un hogar compartido en fogarr");
  const touchedLists = new Set<string>();
  for (const table of LOAD_ORDER) {
    let rows = plan.tables[table];
    const stopped = table === "expenses_recurring_series" ? await rehome(db, plan, previous) : null;
    if (isProtected(table)) rows = await respectFogarr(db, table, plan, previous, result, carried, touchedLists);
    if (table === "core_account") {
      const kept = await fogarrPasswords(db, plan);
      rows = rows.filter((row) => !kept.has(String(row["userId"])));
      result.keptPasswords = [...kept].sort();
    }
    if (table === "expenses_expense") await settleOccurrences(db, plan, previous, result);
    if (table === "expenses_import_tombstone") rows = plan.tables[table] = await newTombstones(db, rows);
    result.tables[table] = await loadTable(any, table, rows, plan);
    // Detrás de la carga: así la próxima importación ve que ese estado es de fogarr.
    for (const [id, status] of stopped ?? []) await db.updateTable("expenses_recurring_series").set({ status }).where("id", "=", id).execute();
    if (table === "core_household") {
      // Módulos por defecto de cada hogar: los que ya existan no se tocan.
      for (const part of chunks(plan.modules)) {
        const inserted = await db
          .insertInto("core_household_module")
          .values(part.map((item) => ({ ...item, enabled: true, enabledAt: now })))
          .onConflict((conflict) => conflict.columns(["householdId", "moduleId"]).doNothing())
          .returning("moduleId")
          .execute();
        result.modulesCreated += inserted.length;
      }
      // Una entrada de actividad por hogar (07, apartado 5). Se escribe aquí y no por el bus
      // de eventos porque la importación no emite eventos (8.3); `id` determinista para que
      // relanzar no la duplique.
      for (const part of chunks([...plan.households.keys()])) {
        const inserted = await db
          .insertInto("core_activity")
          .values(
            part.map((householdId) => ({
              id: `act_kb_${householdId}`,
              householdId,
              actorMemberId: null,
              actorKind: "system",
              event: "core.household.imported",
              refModule: null,
              refType: null,
              refId: null,
              summaryKey: "core.activity.household.importedFromKillbill",
              summaryParams: jsonb({}),
              changes: null,
              createdAt: now,
            })),
          )
          .onConflict((conflict) => conflict.column("id").doNothing())
          .returning("id")
          .execute();
        result.activityCreated += inserted.length;
      }
    }
  }
  await settleLists(db, plan, new Set(plan.tables.lists_list.map((row) => row.id).filter((id) => !existingLists.has(id))), touchedLists, now, result);
  result.ledger = await loadLedger(db, plan, now);
  if (options.resetSync) {
    // Supuesto 5 (8.3): la siguiente llamada a /sync de cualquier dispositivo devuelve `reset: true`.
    const households = [...plan.households.keys()];
    for (const part of chunks(households)) await resetSyncLog(db, part);
    result.syncReset = households.length;
  }
  return result;
}

// ---------------------------------------------------------------------------------------
// Fase 4: verificación (8.6).

async function selectIn<T>(ids: readonly string[], query: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const result: T[] = [];
  for (const part of chunks(ids)) result.push(...(await query(part)));
  return result;
}

async function verify(db: Db, snapshot: SourceSnapshot, plan: ImportPlan, options: { acceptSourceDrift: boolean }, carried: Carried): Promise<VerificationResult> {
  const checks: VerificationCheck[] = [];
  const households = [...plan.households.keys()];
  const shared = households.filter((id) => plan.households.get(id) !== "PERSONAL");
  const fail = (code: string, detail: string) => checks.push({ code, ok: false, detail });
  const pass = (code: string, detail?: string) => checks.push({ code, ok: true, ...(detail ? { detail } : {}) });

  const members = await selectIn(households, (part) => db.selectFrom("core_member").select(["id", "householdId", "displayName", "joinedAt", "role", "status"]).where("householdId", "in", part).execute());
  const memberHome = new Map(members.map((member) => [member.id, member.householdId]));
  const expenses = await selectIn(households, (part) => db.selectFrom("expenses_expense").select(["id", "householdId", "amountCents", "paidByMemberId", "createdByMemberId", "categoryId", "date"]).where("householdId", "in", part).execute());
  const splits = await selectIn(households, (part) => db.selectFrom("expenses_split").select(["id", "householdId", "expenseId", "memberId", "amountCents"]).where("householdId", "in", part).execute());
  const settlements = await selectIn(households, (part) => db.selectFrom("expenses_settlement").select(["id", "householdId", "fromMemberId", "toMemberId", "createdByMemberId", "resolvedByMemberId", "amountCents", "status"]).where("householdId", "in", part).execute());
  const entries = await selectIn(shared, (part) =>
    db
      .selectFrom("expenses_ledger_entry as e")
      .innerJoin("expenses_ledger_account as a", "a.id", "e.accountId")
      .select(["e.transactionId", "e.householdId", "a.memberId", "e.amountCents"])
      .where("e.householdId", "in", part)
      .execute(),
  );

  // --- V-1: saldos por miembro, al céntimo.
  const splitsByExpense = new Map<string, Array<{ memberId: string; amountCents: number }>>();
  for (const split of splits) splitsByExpense.set(split.expenseId, [...(splitsByExpense.get(split.expenseId) ?? []), split]);
  const balances: BalanceRow[] = [];
  const names = new Map(members.map((member) => [member.id, member.displayName]));
  let balanceFailures = 0;
  for (const householdId of shared) {
    const targetFormula = directBalances(
      expenses.filter((expense) => expense.householdId === householdId).map((expense) => ({ amountCents: expense.amountCents, paidByMemberId: expense.paidByMemberId, splits: splitsByExpense.get(expense.id) ?? [] })),
      settlements.filter((row) => row.householdId === householdId && row.status === "CONFIRMED"),
    );
    const targetLedger = new Map<string, number>();
    for (const entry of entries.filter((row) => row.householdId === householdId)) targetLedger.set(entry.memberId, (targetLedger.get(entry.memberId) ?? 0) + entry.amountCents);
    const formula = plan.reference.formula.get(householdId) ?? new Map<string, number>();
    const ledger = plan.reference.ledger.get(householdId) ?? new Map<string, number>();
    const memberIds = new Set([...formula.keys(), ...ledger.keys(), ...targetFormula.keys(), ...targetLedger.keys()]);
    for (const memberId of [...memberIds].sort()) {
      const row: BalanceRow = {
        householdId,
        memberId,
        displayName: names.get(memberId) ?? "(desconocido)",
        sourceFormula: formula.get(memberId) ?? 0,
        sourceLedger: ledger.get(memberId) ?? 0,
        targetLedger: targetLedger.get(memberId) ?? 0,
        targetFormula: targetFormula.get(memberId) ?? 0,
        ok: false,
      };
      row.ok = row.sourceFormula === row.targetLedger && row.sourceFormula === row.targetFormula && (options.acceptSourceDrift || row.sourceFormula === row.sourceLedger);
      if (!row.ok) balanceFailures += 1;
      balances.push(row);
    }
  }
  if (balanceFailures === 0) pass("V-1", `${balances.length} saldos idénticos en las cuatro cifras`);
  else fail("V-1", `${balanceFailures} saldos no coinciden`);

  // --- V-2: suma cero por hogar y por asiento.
  const byHousehold = new Map<string, number>();
  const byTransaction = new Map<string, number>();
  for (const entry of entries) {
    byHousehold.set(entry.householdId, (byHousehold.get(entry.householdId) ?? 0) + entry.amountCents);
    byTransaction.set(entry.transactionId, (byTransaction.get(entry.transactionId) ?? 0) + entry.amountCents);
  }
  const unbalancedHouseholds = [...byHousehold.entries()].filter(([, total]) => total !== 0).map(([id]) => id);
  const unbalancedTx = [...byTransaction.values()].filter((total) => total !== 0).length;
  if (unbalancedHouseholds.length === 0 && unbalancedTx === 0) pass("V-2", `${byHousehold.size} hogares y ${byTransaction.size} asientos suman 0`);
  else fail("V-2", `hogares descuadrados: ${unbalancedHouseholds.join(", ") || "ninguno"}; asientos descuadrados: ${unbalancedTx}`);

  // --- V-3: recuentos (origen = migradas + omitidas) y filas del plan presentes en destino.
  const countErrors: string[] = [];
  const kept = await fogarrPasswords(db, plan);
  for (const [table, count] of Object.entries(plan.sourceCounts)) {
    const omitted = Object.values(count.omitted).reduce((total, n) => total + n, 0);
    if (count.source !== count.migrated + omitted) countErrors.push(`${table}: ${count.source} ≠ ${count.migrated} + ${omitted}`);
  }
  const deleted = new Set((carried.load?.deletedInFogarr ?? []).map((item) => `${item.table}|${item.id}`));
  for (const table of LOAD_ORDER) {
    // Lo borrado en fogarr tiene que seguir sin estar.
    const gone = plan.tables[table].map((row) => row.id).filter((id) => deleted.has(`${table}|${id}`));
    const back = (await selectIn(gone, (part) => (db as unknown as AnyDb).selectFrom(table).select("id").where("id", "in", part).execute())).length;
    if (back > 0) countErrors.push(`${table}: ${back} filas borradas en fogarr han vuelto`);
    // Una contraseña conservada puede estar en una fila con otro `id`: la comprueba V-7.
    const ids = plan.tables[table].filter((row) => table !== "core_account" || !kept.has(String(row["userId"]))).map((row) => row.id).filter((id) => !deleted.has(`${table}|${id}`));
    const found = (await selectIn(ids, (part) => (db as unknown as AnyDb).selectFrom(table).select("id").where("id", "in", part).execute())).length;
    if (found !== ids.length) countErrors.push(`${table}: ${found} de ${ids.length} filas en destino`);
  }
  // Ni una cuenta ni un hogar borrados en fogarr, ni la cuenta de una de sus fichas.
  const users = await selectIn([...plan.exclude.users], (part) => db.selectFrom("core_user").select("id").where("id", "in", part).execute());
  const homes = await selectIn([...plan.exclude.deletedHouseholds], (part) => db.selectFrom("core_household").select("id").where("id", "in", part).execute());
  const linked = await selectIn([...plan.formerMembers], (part) => db.selectFrom("core_member").select("id").where("id", "in", part).where("userId", "is not", null).execute());
  if (users.length + homes.length + linked.length > 0) countErrors.push(`cuentas u hogares borrados en fogarr que han vuelto: ${[...users, ...homes, ...linked].map((row) => row.id).join(", ")}`);
  if (countErrors.length === 0) pass("V-3", `origen = migradas + omitidas en todas las tablas${deleted.size > 0 ? `; ${deleted.size} filas borradas en fogarr no se han vuelto a crear` : ""}`);
  else fail("V-3", countErrors.join("; "));

  // --- V-4: sumas de control.
  const checksums = await verifyChecksums(db, snapshot, plan, {
    deleted: new Set((carried.load?.deletedInFogarr ?? []).filter((item) => item.table === "lists_item").map((item) => item.id)),
    ownCheck: new Set((carried.load?.keptFields ?? []).filter((item) => item.table === "lists_item" && item.field === "check").map((item) => item.id)),
  }, new Set((carried.load?.keptFields ?? []).filter((item) => item.table === "expenses_recurring_series" && item.field === "split").map((item) => item.id)));
  const seriesTotals = await selectIn(plan.tables.expenses_recurring_series.map((row) => row.id), (part) => db.selectFrom("expenses_recurring_series").select(["id", "amountCents", "allParticipants"]).where("id", "in", part).execute());
  const seriesShares = await partsOf(db, seriesTotals.map((row) => row.id));

  const badSums = checksums.filter((row) => !row.ok);
  if (badSums.length === 0) pass("V-4", `${checksums.length} sumas de control coinciden`);
  else fail("V-4", badSums.map((row) => row.name).join("; "));

  // --- V-5: integridad de destino.
  const integrity: string[] = [];
  const orderOf = (householdId: string) =>
    members
      .filter((member) => member.householdId === householdId)
      .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((member) => member.id);
  for (const [householdId, expected] of plan.killbillMemberOrder) {
    const wanted = new Set(expected);
    const actual = orderOf(householdId).filter((id) => wanted.has(id));
    if (actual.join(",") !== expected.join(",")) integrity.push(`orden canónico distinto en ${householdId}`);
  }
  const memberRefs: Array<[string, string, string | null]> = [
    ...expenses.flatMap((row) => [["expenses_expense.paidByMemberId", row.householdId, row.paidByMemberId], ["expenses_expense.createdByMemberId", row.householdId, row.createdByMemberId]] as Array<[string, string, string | null]>),
    ...splits.map((row) => ["expenses_split.memberId", row.householdId, row.memberId] as [string, string, string | null]),
    ...settlements.flatMap((row) => [
      ["expenses_settlement.fromMemberId", row.householdId, row.fromMemberId],
      ["expenses_settlement.toMemberId", row.householdId, row.toMemberId],
      ["expenses_settlement.createdByMemberId", row.householdId, row.createdByMemberId],
      ["expenses_settlement.resolvedByMemberId", row.householdId, row.resolvedByMemberId],
    ] as Array<[string, string, string | null]>),
    ...plan.tables.expenses_receipt_line_assignee.map((row) => ["expenses_receipt_line_assignee.memberId", String(row["householdId"]), String(row["memberId"])] as [string, string, string | null]),
    ...plan.tables.expenses_recurring_series.map((row) => ["expenses_recurring_series.paidByMemberId", String(row["householdId"]), String(row["paidByMemberId"])] as [string, string, string | null]),
    ...plan.tables.expenses_recurring_split.map((row) => ["expenses_recurring_split.memberId", String(row["householdId"]), String(row["memberId"])] as [string, string, string | null]),
    ...plan.tables.lists_item.map((row) => ["lists_item.checkedByMemberId", String(row["householdId"]), (row["checkedByMemberId"] as string | null) ?? null] as [string, string, string | null]),
  ];
  const foreign = memberRefs.filter(([, householdId, memberId]) => memberId !== null && memberHome.get(memberId) !== householdId);
  if (foreign.length > 0) integrity.push(`${foreign.length} referencias a miembros de otro hogar (${[...new Set(foreign.map(([column]) => column))].join(", ")})`);
  const categories = await db.selectFrom("expenses_category").select(["id", "householdId", "key", "isSystem"]).execute();
  const categoryHome = new Map(categories.map((row) => [row.id, row.householdId]));
  const badCategories = [...expenses, ...plan.tables.expenses_recurring_series, ...plan.tables.expenses_budget].filter((row) => {
    const home = categoryHome.get(String(row["categoryId"]));
    return home === undefined || (home !== null && home !== row["householdId"]);
  });
  if (badCategories.length > 0) integrity.push(`${badCategories.length} filas con categoría de otro hogar`);
  const tagHome = new Map((await selectIn(households, (part) => db.selectFrom("expenses_tag").select(["id", "householdId"]).where("householdId", "in", part).execute())).map((row) => [row.id, row.householdId]));
  const badTags = plan.tables.expenses_expense_tag.filter((row) => tagHome.get(String(row["tagId"])) !== row["householdId"]).length + plan.tables.expenses_recurring_series.filter((row) => (row["tagIds"] as string[]).some((id) => tagHome.get(id) !== row["householdId"])).length;
  if (badTags > 0) integrity.push(`${badTags} etiquetas de otro hogar`);
  const keys = new Set<string>();
  for (const row of categories.filter((category) => !category.isSystem && category.householdId !== null && plan.households.has(category.householdId))) {
    const key = `${row.householdId}|${row.key}`;
    if (keys.has(key)) integrity.push(`categoría repetida ${key}`);
    keys.add(key);
  }
  for (const expense of expenses) {
    const parts = splitsByExpense.get(expense.id) ?? [];
    if (parts.length > 0 && sumCents(parts.map((part) => part.amountCents)) !== expense.amountCents) integrity.push(`Σ partes ≠ importe en ${expense.id}`);
  }
  for (const series of seriesTotals) {
    const parts = seriesShares.filter((part) => part.seriesId === series.id);
    if (series.allParticipants ? parts.length > 0 : parts.length > 0 && sumCents(parts.map((part) => part.amountCents ?? 0)) !== series.amountCents) integrity.push(`el reparto de la serie ${series.id} no es el de su importe`);
  }
  const emptySpaces = emptyInSource(plan);
  for (const householdId of households) {
    const active = members.filter((member) => member.householdId === householdId && member.status === "ACTIVE");
    // Sin nadie activo no hay a quién darle el hogar (`keepOwners`); vacío en killbill, 4.3.
    if (active.length === 0 || emptySpaces.has(householdId)) continue;
    if (!active.some((member) => member.role === "OWNER")) integrity.push(`hogar sin OWNER: ${householdId}`);
  }
  // Privacidad de las listas: la que era privada lo sigue siendo, y de la misma persona.
  const lists = new Map((await selectIn([...carried.privateLists.keys()], (part) => db.selectFrom("lists_list").select(["id", "visibility", "ownerMemberId"]).where("id", "in", part).execute())).map((row) => [row.id, row]));
  const exposed = [...carried.privateLists].filter(([id, owner]) => lists.get(id)?.visibility === "HOUSEHOLD" || lists.get(id)?.ownerMemberId !== owner).map(([id]) => id);
  if (exposed.length > 0) integrity.push(`listas privadas que dejarían de serlo: ${exposed.join(", ")}`);
  if (integrity.length === 0) pass("V-5");
  else fail("V-5", integrity.slice(0, 20).join("; "));

  // --- V-7: acceso. Quien tiene contraseña en killbill tiene una credencial, y solo una; quien no,
  // solo si se la puso en fogarr. Si no se ha conservado, es la de killbill.
  const hashes = new Map(plan.tables.core_account.map((row) => [String(row["userId"]), row["password"]]));
  const userIds = plan.tables.core_user.map((row) => row.id);
  const credentials = new Map<string, Array<string | null>>();
  for (const row of await selectIn(userIds, (part) => db.selectFrom("core_account").select(["userId", "password"]).where("providerId", "=", "credential").where("userId", "in", part).execute())) credentials.set(row.userId, [...(credentials.get(row.userId) ?? []), row.password]);
  const wrong = userIds.filter((id) => {
    const found = credentials.get(id) ?? [];
    if (kept.has(id)) return found.length !== 1;
    return hashes.has(id) ? found.length !== 1 || found[0] !== hashes.get(id) : found.length > 0;
  });
  if (wrong.length === 0) pass("V-7", `${credentials.size} cuentas de credenciales${kept.size > 0 ? `, ${kept.size} con la contraseña de fogarr` : ""}`);
  else fail("V-7", `cuentas de credenciales que faltan, sobran o no llevan la contraseña de killbill: ${wrong.join(", ")}`);

  return { ok: checks.every((check) => check.ok), checks, balances, checksums };
}

export function createPostgresTarget(db: Db = getRootDb()): ImportTarget {
  return {
    async facts() {
      const previousState = await readState(db);
      const systemCategories = new Map((await db.selectFrom("expenses_category").select(["id", "key"]).where("isSystem", "=", true).execute()).map((row) => [row.key, row.id]));
      const accounts = await db.selectFrom("core_user").select(["id", "email", "emailVerified", "updatedAt"]).execute();
      const existingAccounts = new Map(accounts.map((row) => [row.id, row]));
      const existingEmails = new Map(accounts.flatMap((row) => (row.email === null ? [] : [[normalizeEmail(row.email), row.id] as const])));
      const device = await db.selectFrom("core_device").select("id").limit(1).executeTakeFirst();
      const closing = await db.selectFrom("core_household").select("id").where("removalDueAt", "is not", null).orderBy("id").execute();
      const existingMembers = new Map((await db.selectFrom("core_member").select(["id", "householdId", "userId"]).where("userId", "is not", null).execute()).map((row) => [`${row.householdId}|${row.userId}`, row.id]));
      const existingUsers = new Set(existingAccounts.keys());
      const existingHouseholds = new Set((await db.selectFrom("core_household").select("id").execute()).map((row) => row.id));
      const existingCategories = new Map((await db.selectFrom("expenses_category").select(["id", "householdId", "key"]).where("isSystem", "=", false).execute()).map((row) => [`${row.householdId}|${row.key}`, row.id]));
      const existingLists = new Map((await db.selectFrom("lists_list").select(["id", "householdId"]).execute()).map((row) => [row.id, row.householdId]));
      return { systemCategories, existingEmails, existingAccounts, existingMembers, existingLists, existingUsers, existingHouseholds, existingCategories, ...(await movedExpenses(db)), occurrences: await occurrencesIn(db), devicesPaired: device !== undefined, closingHouseholds: closing.map((row) => row.id), previousState, expenseHomes: await expenseHomes(db, previousState?.ids["expenses_expense"] ?? []) };
    },
    async withTransaction(work) {
      let value: unknown;
      const now = new Date();
      const carried: Carried = { baseline: {}, previous: null, load: null, privateLists: new Map() };
      try {
        await db.transaction().execute(async (trx) => {
          const result = await work({
            load: (plan, options) => load(trx, plan, options, now, carried),
            verify: (snapshot, plan, options) => verify(trx, snapshot, plan, options, carried),
            recordState: async (state, plan) => writeState(trx, await nextState(trx, plan, state, carried)),
          });
          value = result.value;
          // Lanzar dentro de `execute` revierte la transacción.
          if (!result.commit) throw new Rollback();
        });
      } catch (error) {
        if (!(error instanceof Rollback)) throw error;
      }
      return value as never;
    },
    async seal(now) {
      return db.transaction().execute(async (trx) => {
        await lockState(trx);
        const previous = await readState(trx);
        if (!previous || previous.sealed) return { activated: [], paused: [], stopped: [] };
        // Nadie sabe si se siguen debiendo: que lo decida una persona, sin crear lo atrasado (reanudar no lo recupera).
        const stopped = await selectIn(previous.stoppedSeries ?? [], (part) =>
          trx.updateTable("expenses_recurring_series").set({ status: "PAUSED", updatedAt: now }).where("id", "in", part).where("awaitsImport", "=", true).where("status", "=", "ACTIVE").returning("id").execute(),
        );
        const stoppedIds = new Set(stopped.map((row) => row.id));
        const series = await trx.updateTable("expenses_recurring_series").set({ awaitsImport: false }).where("awaitsImport", "=", true).returning(["id", "status"]).execute();
        await writeState(trx, { ...previous, sealed: true, sealedAt: now.toISOString() });
        const withStatus = (status: string) => series.filter((row) => row.status === status).map((row) => row.id).sort();
        return { activated: withStatus("ACTIVE"), paused: withStatus("PAUSED").filter((id) => !stoppedIds.has(id)), stopped: [...stoppedIds].sort() };
      });
    },
  };
}
