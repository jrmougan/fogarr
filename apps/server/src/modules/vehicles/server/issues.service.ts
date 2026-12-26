import { isOpenIssue, type VehicleIssueStatus } from "@fogarr/module-vehicles/domain/enums";
import { MAX_ATTACHMENTS, type Issue, type VehicleWarning } from "@fogarr/module-vehicles/domain/types";
import type { PageQuery } from "@fogarr/core/contract";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { link, listFor } from "@/core/attachments";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { removeDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { cancelPendingDelivery, notify } from "@/core/notifications";
import { requirePermission } from "@/core/permissions";
import { releaseAttachments, setAttachments } from "./attachment-links";
import { canManageLog, lockVehicle, readVehicle, refOf, requireManageLog, sourceOf, todayOf, writableVehicle, type VehicleRow } from "./common";
import type { In, Out } from "./contract-types";
import { invalid, isUniqueViolation, notFound, sectionDisabled, vehicleArchived } from "./errors";
import { clientCreation, idReused, pastDay } from "./log-input";
import { setDerivedReading } from "./odometer-store";
import { attachmentIdsOf, changedFields } from "./record-support";
import { refreshVehicle } from "./refresh";

// Averías (RF-VEH-18 y RF-VEH-19). Son bitácora: las apunta cualquiera que use el coche, también un
// `LIMITED`, y las cambia quien las apuntó o un `MEMBER`.

const issueQuery = (db: TenantDb) => db.selectFrom("vehicles_issue").selectAll();
export type IssueRow = Awaited<ReturnType<ReturnType<typeof issueQuery>["executeTakeFirstOrThrow"]>>;

/** Las que siguen sin resolver, delante (el enumerado empieza por ellas); dentro, de la última a la primera. */
const PENDING_FIRST = [
  { column: "status", direction: "asc" },
  { column: "occurredDate", direction: "desc" },
  { column: "createdAt", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

/** Las de un vehículo, con sus fotos y reparaciones en una lectura cada una. */
async function toIssues(ctx: HouseholdContext, vehicle: Pick<VehicleRow, "archivedAt">, rows: readonly IssueRow[]): Promise<Issue[]> {
  if (rows.length === 0) return [];
  const [photos, repairs] = await Promise.all([
    attachmentIdsOf(ctx, rows.map((row) => refOf("issue", row.id)), "photo"),
    ctx.db
      .selectFrom("vehicles_service_record")
      .select(["id", "issueId", "title", "serviceDate", "amountCents"])
      .where("issueId", "in", rows.map((row) => row.id))
      .orderBy("serviceDate", "desc")
      .orderBy("createdAt", "desc")
      .orderBy("id", "desc")
      .execute(),
  ]);
  return rows.map((row) => {
    const editable = vehicle.archivedAt === null && canManageLog(ctx, row);
    return {
      id: row.id,
      vehicleId: row.vehicleId,
      title: row.title,
      description: row.description,
      occurredDate: row.occurredDate,
      odometerKm: row.odometerKm,
      severity: row.severity,
      status: row.status,
      resolvedDate: row.resolvedDate,
      repairs: repairs.filter((repair) => repair.issueId === row.id).map(({ issueId: _issueId, ...repair }) => repair),
      photoAttachmentIds: photos(refOf("issue", row.id)),
      createdByMemberId: row.createdByMemberId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      canUpdate: editable,
      canDelete: editable,
    };
  });
}

async function findIssue(db: TenantDb, vehicleId: string, issueId: string): Promise<IssueRow> {
  const row = await issueQuery(db).where("id", "=", issueId).where("vehicleId", "=", vehicleId).executeTakeFirst();
  if (!row) throw notFound("Avería");
  return row;
}

async function issueView(ctx: HouseholdContext, db: TenantDb, vehicleId: string, issueId: string): Promise<Issue> {
  const inside = { ...ctx, db };
  const vehicle = await readVehicle(inside, vehicleId);
  const [issue] = await toIssues(inside, vehicle, [await findIssue(db, vehicle.id, issueId)]);
  return issue as Issue;
}

export async function listIssues(ctx: HouseholdContext, input: In["issues"]["list"] & PageQuery, _t: Translate): Promise<Out["issues"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicle = await readVehicle(ctx, input.vehicleId);
  let query = issueQuery(ctx.db).where("vehicleId", "=", vehicle.id);
  if (input.open !== undefined) query = query.where("status", input.open ? "in" : "not in", ["OPEN", "IN_PROGRESS"]);
  const page = toPage(await keysetPage(query, { table: "vehicles_issue", orderBy: PENDING_FIRST, query: input }).execute(), input, (row) => row);
  return { items: await toIssues(ctx, vehicle, page.items), nextCursor: page.nextCursor };
}

export async function getIssue(ctx: HouseholdContext, input: In["issues"]["get"], _t: Translate): Promise<Out["issues"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  return issueView(ctx, ctx.db, input.vehicleId, input.issueId);
}

/** Las que siguen sin resolver de unos vehículos, de la más grave a la menos y, a igual gravedad, la que lleva más tiempo. */
export async function openIssueRows(db: TenantDb, vehicleIds: readonly string[], limit?: number): Promise<IssueRow[]> {
  if (vehicleIds.length === 0) return [];
  const query = issueQuery(db).where("vehicleId", "in", [...vehicleIds]).where("status", "in", ["OPEN", "IN_PROGRESS"]).orderBy("severity", "desc").orderBy("occurredDate").orderBy("createdAt").orderBy("id");
  return (limit === undefined ? query : query.limit(limit)).execute();
}

/** Para la ficha. Un vehículo archivado no tiene nada pendiente. */
export async function loadOpenIssues(ctx: HouseholdContext, vehicle: VehicleRow): Promise<Issue[]> {
  return vehicle.archivedAt === null ? toIssues(ctx, vehicle, await openIssueRows(ctx.db, [vehicle.id])) : [];
}

// ---------------------------------------------------------------------------------------
// Escrituras

const announce = (ctx: HouseholdContext, tx: TenantDb, event: "updated" | "deleted", vehicle: VehicleRow, issue: { id: string; title: string }) =>
  emit(ctx, `vehicles.issue.${event}`, { vehicleId: vehicle.id, issueId: issue.id }, { tx, ref: refOf("issue", issue.id), summaryParams: { title: issue.title, vehicle: vehicle.name } });

/** Anota el cambio de estado y, resuelta, retira lo que se avisó y aún no ha salido por correo. */
async function announceStatus(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, issue: { id: string; title: string }, from: VehicleIssueStatus, to: VehicleIssueStatus): Promise<void> {
  if (to === "RESOLVED") await forgetReported(tx, issue.id);
  await emit(ctx, "vehicles.issue.statusChanged", { vehicleId: vehicle.id, issueId: issue.id, from, to }, { tx, ref: refOf("issue", issue.id), summaryParams: { title: issue.title, vehicle: vehicle.name }, changes: { status: { from, to } } });
}

const readingOf = (issueId: string, date: PlainDate, km: number | null) => ({ sourceType: "issue", sourceId: issueId, source: "ISSUE", date, km }) as const;

/** Resuelta o borrada: que alguien la apuntó ya no hace falta por correo. */
const forgetReported = (tx: TenantDb, issueId: string): Promise<void> => cancelPendingDelivery(tx, { types: ["vehicles.issue.reported"], ref: refOf("issue", issueId) });

/** A quien conduce el vehículo y a quien administra el hogar, salvo a quien la apunta (RF-VEH-18 a). */
async function notifyReported(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, issue: { id: string; title: string }): Promise<void> {
  const drivers = await tx.selectFrom("vehicles_driver").select("memberId as id").where("vehicleId", "=", vehicle.id).execute();
  const managers = await tx.selectFrom("core_member").select("id").where("role", "in", ["OWNER", "ADMIN"]).where("status", "=", "ACTIVE").execute();
  await notify(
    ctx,
    {
      type: "vehicles.issue.reported",
      recipients: [...new Set([...drivers, ...managers].map((row) => row.id))].filter((id) => id !== ctx.member.id),
      titleKey: "vehicles.notification.issueReported.title",
      bodyKey: "vehicles.notification.issueReported.body",
      params: { vehicle: vehicle.name, member: { member: ctx.member.id }, title: issue.title },
      ref: refOf("issue", issue.id),
      dedupeKey: `vehicles:issueReported:${issue.id}`,
    },
    { tx },
  );
}

/**
 * Apunta una avería con sus fotos y su lectura, y avisa. Con `id` de cliente, repetir la misma alta
 * devuelve la que ya hay, sin otro aviso y aunque el vehículo se haya archivado después; con otra
 * entrada, 409. `options.id` es el que MCP deriva de su `idempotencyKey`.
 */
export async function createIssue(ctx: HouseholdContext, input: In["issues"]["create"], _t: Translate, options: { id?: string | undefined } = {}): Promise<Out["issues"]["create"]> {
  requirePermission(ctx, "vehicles.log.create");
  const creation = clientCreation(input, options.id);
  const { id } = creation;
  const existing = async (): Promise<Out["issues"]["create"] | null> => {
    if (creation.hash === null) return null;
    const row = await ctx.db.selectFrom("vehicles_issue").select(["vehicleId", "clientInputHash"]).where("id", "=", id).executeTakeFirst();
    if (!row) return null;
    if (row.clientInputHash !== creation.hash) throw idReused();
    return { ...(await issueView(ctx, ctx.db, row.vehicleId, id)), warnings: [] };
  };
  const repeated = await existing();
  if (repeated) return repeated;
  const occurredDate = pastDay(ctx, input.occurredDate, "occurredDate");
  try {
    return await ctx.db.transaction(async (tx) => {
      const vehicle = await writableVehicle(tx, input.vehicleId);
      const odometerKm = input.odometerKm ?? null;
      if (odometerKm !== null && !vehicle.tracksOdometer) throw sectionDisabled();
      const severity = input.severity ?? "MEDIUM";
      await tx
        .insertInto("vehicles_issue")
        .values({ id, vehicleId: vehicle.id, title: input.title, description: input.description ?? null, occurredDate, odometerKm, severity, clientInputHash: creation.hash, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now })
        .execute();
      const ref = refOf("issue", id);
      await setAttachments(ctx, tx, ref, { photo: input.photoAttachmentIds });
      const source = sourceOf(ctx, tx);
      const warnings = await setDerivedReading(source, vehicle.id, readingOf(id, occurredDate, odometerKm));
      await emit(ctx, "vehicles.issue.reported", { vehicleId: vehicle.id, issueId: id, severity }, { tx, ref, summaryParams: { title: input.title, vehicle: vehicle.name } });
      await notifyReported(ctx, tx, vehicle, { id, title: input.title });
      await refreshVehicle(source, vehicle.id);
      return { ...(await issueView(ctx, tx, vehicle.id, id)), warnings };
    });
  } catch (error) {
    // Dos envíos a la vez: el segundo espera al vehículo y choca con la clave primaria.
    if (!isUniqueViolation(error, "vehicles_issue_pkey")) throw error;
    const winner = await existing();
    if (winner) return winner;
    throw idReused();
  }
}

/** Cuándo se dio por resuelta: lo que se diga, lo que ya constaba u hoy. Solo la lleva una resuelta. */
function resolvedDateOf(ctx: HouseholdContext, row: IssueRow, status: VehicleIssueStatus, occurredDate: PlainDate, sent: PlainDate | undefined): PlainDate | null {
  if (status !== "RESOLVED") {
    if (sent !== undefined) throw invalid("resolvedDate", "Solo una avería resuelta tiene fecha de solución");
    return null;
  }
  const date = sent === undefined ? (row.resolvedDate ?? todayOf(ctx)) : pastDay(ctx, sent, "resolvedDate");
  if (date < occurredDate) throw invalid(sent === undefined ? "occurredDate" : "resolvedDate", "No se pudo resolver antes de que ocurriera");
  return date;
}

/** Cambia una avería o su estado. Reabrirla conserva las reparaciones que tenga (RF-VEH-19 b). */
export async function updateIssue(ctx: HouseholdContext, input: In["issues"]["update"], _t: Translate): Promise<Out["issues"]["update"]> {
  requirePermission(ctx, "vehicles.log.manageOwn");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await findIssue(tx, vehicle.id, input.issueId);
    requireManageLog(ctx, row);
    const odometerKm = input.odometerKm === undefined ? row.odometerKm : input.odometerKm;
    if (odometerKm !== null && odometerKm !== row.odometerKm && !vehicle.tracksOdometer) throw sectionDisabled();
    const status = input.status ?? row.status;
    const occurredDate = input.occurredDate === undefined ? row.occurredDate : pastDay(ctx, input.occurredDate, "occurredDate");
    const wanted = {
      title: input.title ?? row.title,
      description: input.description === undefined ? row.description : input.description,
      occurredDate,
      odometerKm,
      severity: input.severity ?? row.severity,
      status,
      resolvedDate: resolvedDateOf(ctx, row, status, occurredDate, input.resolvedDate),
    };
    const changes = changedFields(row, wanted);
    const photos = await setAttachments(ctx, tx, refOf("issue", row.id), { photo: input.photoAttachmentIds });
    let warnings: VehicleWarning[] = [];
    if (photos || Object.keys(changes).length > 0) {
      await tx.updateTable("vehicles_issue").set({ ...changes, updatedAt: ctx.now }).where("id", "=", row.id).execute();
      const source = sourceOf(ctx, tx);
      warnings = await setDerivedReading(source, vehicle.id, readingOf(row.id, occurredDate, odometerKm));
      // Cambiar solo el estado es un suceso, no dos.
      const edited = photos || Object.keys(changes).some((key) => key !== "status" && (key !== "resolvedDate" || status === row.status));
      if (edited) await announce(ctx, tx, "updated", vehicle, { id: row.id, title: wanted.title });
      if (status !== row.status) await announceStatus(ctx, tx, vehicle, { id: row.id, title: wanted.title }, row.status, status);
      await refreshVehicle(source, vehicle.id);
    }
    return { ...(await issueView(ctx, tx, vehicle.id, row.id)), warnings };
  });
}

/** Borra una avería con su lectura y suelta sus fotos. Sus reparaciones se conservan, sin ella. */
export async function removeIssue(ctx: HouseholdContext, input: In["issues"]["remove"], _t: Translate): Promise<Out["issues"]["remove"]> {
  requirePermission(ctx, "vehicles.log.manageOwn");
  await ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await findIssue(tx, vehicle.id, input.issueId);
    requireManageLog(ctx, row);
    const source = sourceOf(ctx, tx);
    await releaseAttachments(ctx, tx, [refOf("issue", row.id)]);
    await setDerivedReading(source, vehicle.id, readingOf(row.id, row.occurredDate, null));
    await forgetReported(tx, row.id);
    await tx.deleteFrom("vehicles_issue").where("id", "=", row.id).execute();
    await removeDocumentsFor(ctx, refOf("issue", row.id), { tx });
    await announce(ctx, tx, "deleted", vehicle, row);
    await refreshVehicle(source, vehicle.id);
  });
  return { id: input.issueId, deleted: true };
}

/** Enlaza una foto ya subida. Repetirlo no hace nada, ni con el vehículo ya archivado. */
export async function addIssueAttachment(ctx: HouseholdContext, input: In["issues"]["addAttachment"], _t: Translate): Promise<Out["issues"]["addAttachment"]> {
  requirePermission(ctx, "vehicles.log.manageOwn");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await lockVehicle(tx, input.vehicleId);
    const row = await findIssue(tx, vehicle.id, input.issueId);
    requireManageLog(ctx, row);
    const inside = { ...ctx, db: tx };
    const ref = refOf("issue", row.id);
    const linked = await listFor(inside, ref, "photo");
    if (!linked.some((attachment) => attachment.id === input.attachmentId)) {
      if (vehicle.archivedAt !== null) throw vehicleArchived();
      if (linked.length >= MAX_ATTACHMENTS) throw invalid("attachmentId", "La avería ya tiene demasiadas fotos");
      await link(inside, input.attachmentId, ref, "photo");
      await tx.updateTable("vehicles_issue").set({ updatedAt: ctx.now }).where("id", "=", row.id).execute();
      await announce(ctx, tx, "updated", vehicle, row);
    }
    return issueView(ctx, tx, vehicle.id, row.id);
  });
}

// ---------------------------------------------------------------------------------------
// Reparación (RF-VEH-19): lo que hace `service-records.service.ts` con la avería que arregla. El
// vehículo ya está bloqueado.

/** La avería, que tiene que ser de ESTE vehículo. */
export const requireIssue = (tx: TenantDb, vehicleId: string, issueId: string): Promise<IssueRow> => findIssue(tx, vehicleId, issueId);

const laterOf = (a: PlainDate, b: PlainDate): PlainDate => (a > b ? a : b);

/** La da por resuelta el día de la reparación. Si ya lo estaba, conserva su fecha. */
export async function resolveIssue(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, issue: IssueRow, repairedOn: PlainDate): Promise<void> {
  if (issue.status === "RESOLVED") return;
  await tx.updateTable("vehicles_issue").set({ status: "RESOLVED", resolvedDate: laterOf(repairedOn, issue.occurredDate), updatedAt: ctx.now }).where("id", "=", issue.id).execute();
  await announceStatus(ctx, tx, vehicle, issue, issue.status, "RESOLVED");
}

/** Se corrige el día de la reparación que la resolvió: su fecha la sigue. Una reabierta no cambia. */
export async function moveResolution(ctx: HouseholdContext, tx: TenantDb, issue: IssueRow, before: PlainDate, after: PlainDate): Promise<void> {
  if (isOpenIssue(issue.status) || issue.resolvedDate === null || issue.resolvedDate !== laterOf(before, issue.occurredDate)) return;
  await tx.updateTable("vehicles_issue").set({ resolvedDate: laterOf(after, issue.occurredDate), updatedAt: ctx.now }).where("id", "=", issue.id).execute();
}
