import { sql } from "kysely";
import type { ChecklistStep, CostInput, Intervention, MaintenanceInterventionKind } from "@fogarr/module-maintenance/domain/types";
import type { InterventionDetail } from "@fogarr/module-maintenance/contract";
import type { Cost } from "@fogarr/core/contract";
import { entityRefKey, isValidCompletionDate, type EntityRef } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { link, listForMany } from "@/core/attachments";
import { getCostFor, recordCost, sumAllocatedCosts } from "@/core/costs";
import { jsonb, sumInt, type TenantDb } from "@/core/db";
import { emitFrom } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { canReadCosts, contactRefs, sourceOf, todayOf, type MaintenanceSource } from "./common";
import { invalid, notFound } from "./errors";

// Filas de `maintenance_intervention` (RF-MAN-39 a RF-MAN-41): lo que comparten las
// intervenciones sueltas, completar una tarea y la ficha de un elemento. Los importes se quitan
// AQUÍ si el miembro no puede verlos: ninguna otra lectura del módulo devuelve `costCents`.

export interface NewIntervention {
  kind: MaintenanceInterventionKind;
  title: string;
  propertyId: string;
  assetId?: string | null;
  taskId?: string | null;
  taskOccurrenceSeq?: number | null;
  /** Incidencia en la que se trabajó (RF-MAN-36). */
  issueId?: string | null;
  performedOn: string;
  /** Miembro activo del hogar. Sin él, nadie del hogar (la hizo un profesional). */
  performedByMemberId?: string | null;
  contactId?: string | null;
  notes?: string | null;
  checklistDone?: ChecklistStep[];
  durationMinutes?: number | null;
  invoiceAttachmentIds?: string[];
  photoAttachmentIds?: string[];
  cost?: CostInput;
}

export const interventionRef = (id: string): EntityRef => ({ moduleId: "maintenance", entityType: "intervention", entityId: id });

/** A quién se imputa el coste (apartado 8.5): al elemento o, sin él, a la vivienda. */
export const costSubject = (row: { propertyId: string; assetId: string | null }): EntityRef =>
  row.assetId === null ? { moduleId: "maintenance", entityType: "property", entityId: row.propertyId } : { moduleId: "maintenance", entityType: "asset", entityId: row.assetId };

/** Categoría de Gastos que se propone. */
export const COST_CATEGORY = "home";

const COLUMNS = [
  "id",
  "propertyId",
  "assetId",
  "taskId",
  "taskOccurrenceSeq",
  "issueId",
  "kind",
  "title",
  "performedOn",
  "performedByMemberId",
  "contactId",
  "notes",
  "checklistDone",
  "durationMinutes",
  "costCents",
  "createdByMemberId",
  "createdAt",
  "updatedAt",
] as const;
export const interventionQuery = (db: TenantDb) => db.selectFrom("maintenance_intervention").select(COLUMNS);
export type InterventionRow = Awaited<ReturnType<ReturnType<typeof interventionQuery>["execute"]>>[number];

/** Quien hizo el trabajo, un miembro ACTIVO de este hogar; si no, 422 (también uno de otro hogar). */
export async function assertPerformer(tx: TenantDb, memberId: string | null | undefined): Promise<void> {
  if (!memberId) return;
  const member = await tx.selectFrom("core_member").select("id").where("id", "=", memberId).where("status", "=", "ACTIVE").executeTakeFirst();
  if (!member) throw invalid("performedByMemberId", "No es un miembro activo del hogar");
}

/** Día del trabajo: nunca futuro. «Mañana» solo puede venir de un dispositivo en otra zona, y es hoy. */
export function performedDay(ctx: HouseholdContext, performedOn: string, field = "performedOn"): PlainDate {
  const today = todayOf(ctx);
  if (!isValidCompletionDate(performedOn, today)) throw invalid(field, "No se puede registrar en una fecha futura");
  return performedOn > today ? today : performedOn;
}

async function insertIntervention(source: MaintenanceSource, input: NewIntervention, id: string): Promise<void> {
  await source.db
    .insertInto("maintenance_intervention")
    .values({
      id,
      propertyId: input.propertyId,
      assetId: input.assetId ?? null,
      taskId: input.taskId ?? null,
      taskOccurrenceSeq: input.taskOccurrenceSeq ?? null,
      issueId: input.issueId ?? null,
      kind: input.kind,
      title: input.title,
      performedOn: input.performedOn,
      performedByMemberId: input.performedByMemberId ?? null,
      contactId: input.contactId ?? null,
      notes: input.notes ?? null,
      checklistDone: jsonb(input.checklistDone ?? []),
      durationMinutes: input.durationMinutes ?? null,
      createdByMemberId: source.actor.memberId,
      createdAt: source.now,
      updatedAt: source.now,
    })
    .execute();
}

const emitRecorded = (source: MaintenanceSource, id: string, input: NewIntervention) =>
  emitFrom(
    source,
    "maintenance.intervention.recorded",
    {
      interventionId: id,
      kind: input.kind,
      performedOn: input.performedOn,
      ...(input.assetId ? { assetId: input.assetId } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.issueId ? { issueId: input.issueId } : {}),
      ...(input.contactId ? { contactId: input.contactId } : {}),
    },
    // La de una tarea ya la cuenta `maintenance.task.completed`: una sola línea en la actividad.
    { ref: interventionRef(id), summaryParams: { title: input.title }, ...(input.kind === "TASK_COMPLETION" ? { audit: false } : {}) },
  );

/** Como `recordIntervention`, devolviendo además el coste con su aviso si no se pudo crear el gasto (RF-NUC-129). */
export async function recordInterventionWithCost(ctx: HouseholdContext, tx: TenantDb, input: NewIntervention, t: Translate, id: string = createId()): Promise<{ id: string; cost: Cost | null }> {
  const inTx = { ...ctx, db: tx };
  const source = sourceOf(ctx, tx);
  if (input.cost) requirePermission(ctx, "maintenance.intervention.readCosts");
  const performedOn = performedDay(ctx, input.performedOn);
  const wanted = { ...input, performedOn };
  await assertPerformer(tx, input.performedByMemberId);
  await insertIntervention(source, wanted, id);
  // Antes que el coste: el núcleo pasa al gasto las facturas que ya estén enlazadas (apartado 8.2).
  const ref = interventionRef(id);
  for (const attachmentId of input.invoiceAttachmentIds ?? []) await link(inTx, attachmentId, ref, "invoice");
  for (const attachmentId of input.photoAttachmentIds ?? []) await link(inTx, attachmentId, ref, "photo");
  let cost: Cost | null = null;
  if (input.cost) {
    const { amountCents, date, paidByMemberId, createExpense } = input.cost;
    cost = await recordCost(
      inTx,
      {
        source: ref,
        subject: costSubject({ propertyId: input.propertyId, assetId: input.assetId ?? null }),
        amountCents,
        date: date ?? performedOn,
        description: input.title,
        paidByMemberId,
        categoryHint: COST_CATEGORY,
        createExpense,
      },
      t,
    );
    await tx.updateTable("maintenance_intervention").set({ costCents: cost.amountCents, updatedAt: ctx.now }).where("id", "=", id).execute();
  }
  await emitRecorded(source, id, wanted);
  return { id, cost };
}

/**
 * Inserta la intervención, enlaza sus adjuntos, registra su coste y emite
 * `maintenance.intervention.recorded`, en la transacción de quien llama, que ya ha comprobado el
 * permiso, la vivienda, el elemento y el contacto. Comprueba al miembro, la fecha y, con coste, el
 * permiso de costes. Devuelve el id.
 */
export async function recordIntervention(ctx: HouseholdContext, tx: TenantDb, input: NewIntervention): Promise<string> {
  // El traductor solo se usa en el coste que aquí se descarta.
  return (await recordInterventionWithCost(ctx, tx, input, (key) => key)).id;
}

/** Lo mismo sin contexto (evento del núcleo): sin adjuntos ni coste. */
export async function recordInterventionFrom(source: MaintenanceSource, input: Omit<NewIntervention, "cost" | "invoiceAttachmentIds" | "photoAttachmentIds">): Promise<string> {
  const id = createId();
  await insertIntervention(source, input, id);
  await emitRecorded(source, id, input);
  return id;
}

type NameTable = { ids: string[]; read: (ids: string[]) => Promise<Array<{ id: string; name: string }>> };

async function namesOf({ ids, read }: NameTable): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  return new Map((unique.length > 0 ? await read(unique) : []).map((row) => [row.id, row.name]));
}

const present = (ids: ReadonlyArray<string | null>) => ids.filter((id): id is string => id !== null);

/** Filas a `Intervention`, con los nombres, los contactos y los adjuntos de todas en una consulta de cada. */
export async function toInterventions(ctx: HouseholdContext, rows: readonly InterventionRow[]): Promise<Intervention[]> {
  if (rows.length === 0) return [];
  const { db } = ctx;
  const properties = await namesOf({ ids: rows.map((row) => row.propertyId), read: (ids) => db.selectFrom("maintenance_property").select(["id", "name"]).where("id", "in", ids).execute() });
  const assets = await namesOf({ ids: present(rows.map((row) => row.assetId)), read: (ids) => db.selectFrom("maintenance_asset").select(["id", "name"]).where("id", "in", ids).execute() });
  const tasks = await namesOf({ ids: present(rows.map((row) => row.taskId)), read: (ids) => db.selectFrom("maintenance_task").select(["id", "title as name"]).where("id", "in", ids).execute() });
  const issues = await namesOf({
    ids: ctx.can("maintenance.issue.read") ? present(rows.map((row) => row.issueId)) : [],
    read: (ids) => db.selectFrom("maintenance_issue").select(["id", "title as name"]).where("id", "in", ids).execute(),
  });
  const contact = await contactRefs(ctx, rows.map((row) => row.contactId));
  const attachments = await listForMany(ctx, rows.map((row) => interventionRef(row.id)));
  const costs = canReadCosts(ctx);
  return rows.map((row) => ({
    id: row.id,
    propertyId: row.propertyId,
    propertyName: properties.get(row.propertyId) ?? "",
    assetId: row.assetId,
    assetName: row.assetId === null ? null : (assets.get(row.assetId) ?? null),
    taskId: row.taskId,
    taskTitle: row.taskId === null ? null : (tasks.get(row.taskId) ?? null),
    taskOccurrenceSeq: row.taskOccurrenceSeq,
    issueId: row.issueId,
    issueTitle: row.issueId === null ? null : (issues.get(row.issueId) ?? null),
    kind: row.kind,
    title: row.title,
    performedOn: row.performedOn,
    performedByMemberId: row.performedByMemberId,
    contactId: row.contactId,
    contact: contact(row.contactId),
    notes: row.notes,
    // Lo escribe solo este fichero, ya validado.
    checklistDone: row.checklistDone as unknown as ChecklistStep[],
    durationMinutes: row.durationMinutes,
    costCents: costs ? row.costCents : null,
    currency: ctx.household.currency,
    attachmentCount: new Set((attachments.get(entityRefKey(interventionRef(row.id))) ?? []).map((item) => item.id)).size,
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/** Con su coste; 404 si no existe. `t`: del reparto del gasto enlazado, que es un texto. */
export async function interventionDetail(ctx: HouseholdContext, interventionId: string, t: Translate): Promise<InterventionDetail> {
  const [intervention] = await toInterventions(ctx, await interventionQuery(ctx.db).where("id", "=", interventionId).execute());
  if (!intervention) throw notFound("Trabajo");
  return { ...intervention, cost: canReadCosts(ctx) ? await getCostFor(ctx, interventionRef(interventionId), t) : null };
}

/** Los trabajos de una incidencia, del último al más antiguo (RF-MAN-36 b); vacío sin permiso. */
export async function interventionsOfIssue(ctx: HouseholdContext, issueId: string): Promise<Intervention[]> {
  if (!ctx.can("maintenance.intervention.read")) return [];
  return toInterventions(ctx, await interventionQuery(ctx.db).where("issueId", "=", issueId).orderBy("performedOn", "desc").orderBy("createdAt", "desc").orderBy("id", "desc").execute());
}

/** Las últimas intervenciones de una tarea. */
export async function lastInterventionsOfTask(ctx: HouseholdContext, taskId: string, limit: number): Promise<Intervention[]> {
  if (!ctx.can("maintenance.intervention.read")) return [];
  const rows = await interventionQuery(ctx.db).where("taskId", "=", taskId).orderBy("performedOn", "desc").orderBy("createdAt", "desc").orderBy("id", "desc").limit(limit).execute();
  return toInterventions(ctx, rows);
}

/** Gastado en un elemento (sus trabajos y los gastos que se le han imputado), total y por año, del más reciente al más antiguo; `null` sin permiso de costes. */
export async function costsOfAsset(ctx: HouseholdContext, assetId: string): Promise<{ totalCents: number; currency: string; byYear: Array<{ year: number; totalCents: number }> } | null> {
  if (!canReadCosts(ctx)) return null;
  const works = await ctx.db
    .selectFrom("maintenance_intervention")
    .select((eb) => [sql<number>`extract(year from ${eb.ref("performedOn")})::int`.as("year"), sumInt(eb, "costCents").as("totalCents")])
    .where("assetId", "=", assetId)
    .where("costCents", "is not", null)
    .groupBy("year")
    .execute();
  const cents = new Map(works.map(({ year, totalCents }) => [year, totalCents]));
  for (const { year, totalCents } of await sumAllocatedCosts(ctx, { moduleId: "maintenance", entityType: "asset" }, { entityId: assetId })) cents.set(year, (cents.get(year) ?? 0) + totalCents);
  const byYear = [...cents].map(([year, totalCents]) => ({ year, totalCents })).sort((a, b) => b.year - a.year);
  return { totalCents: byYear.reduce((total, item) => total + item.totalCents, 0), currency: ctx.household.currency, byYear };
}
