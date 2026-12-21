import { cancelByDate, CONTRACT_COMMITMENT_REMINDER, CONTRACT_RENEWAL_REMINDER, CONTRACT_SOON_DAYS, contractDetailFields, contractExpiresSoon } from "@fogarr/module-maintenance/domain/contracts";
import { contractDetailsSchema, type ContractDetails, type ContractSummary } from "@fogarr/module-maintenance/domain/types";
import type { EntityRef } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { entityReadersFrom } from "@/core/document-access";
import type { EntityResolver, HouseholdContext } from "@/core/kernel";
import { syncFrom } from "@/core/reminders";
import { canReadCosts, contactRefs, holdContacts, todayOf, type MaintenanceSource } from "./common";
import { readSettings } from "./settings.service";

// Filas de contratos y recibos (RF-MAN-45 a RF-MAN-47): lectura, resolutores y recordatorios.
//
// ORDEN DE BLOQUEO: elemento → vivienda → contrato (por `id`) → recibo → costes → hogar → series de
// recordatorios.

export const contractRef = (id: string): EntityRef => ({ moduleId: "maintenance", entityType: "contract", entityId: id });
export const billRef = (id: string): EntityRef => ({ moduleId: "maintenance", entityType: "contractBill", entityId: id });

const COLUMNS = [
  "id",
  "propertyId",
  "kind",
  "name",
  "contactId",
  "contractNumber",
  "holderMemberId",
  "holderName",
  "startDate",
  "renewalDate",
  "autoRenews",
  "termMonths",
  "noticeDays",
  "commitmentEndDate",
  "billingPeriod",
  "amountCents",
  "coveredAssetId",
  "details",
  "status",
  "endedOn",
  "notes",
  "createdByMemberId",
  "createdAt",
  "updatedAt",
] as const;
export const contractQuery = (db: TenantDb) => db.selectFrom("maintenance_contract").select(COLUMNS);
export type ContractRow = Awaited<ReturnType<ReturnType<typeof contractQuery>["execute"]>>[number];

/** Los datos guardados que son del tipo, en su orden: dos iguales se comparan como texto. */
export function detailsOfKind(kind: string, stored: unknown): ContractDetails {
  const details = contractDetailsSchema.catch({}).parse(stored);
  return Object.fromEntries(contractDetailFields(kind).flatMap((field) => (details[field] === undefined ? [] : [[field, details[field]]])));
}

/** Filas a `ContractSummary`: ÚNICO sitio que quita el importe a quien no puede verlo. */
export async function toContractSummaries(ctx: HouseholdContext, rows: readonly ContractRow[]): Promise<ContractSummary[]> {
  if (rows.length === 0) return [];
  const properties = await ctx.db.selectFrom("maintenance_property").select(["id", "name"]).where("id", "in", [...new Set(rows.map((row) => row.propertyId))]).execute();
  const names = new Map(properties.map((property) => [property.id, property.name]));
  const contact = await contactRefs(ctx, rows.map((row) => row.contactId));
  const costs = canReadCosts(ctx);
  const today = todayOf(ctx);
  return rows.map((row) => ({
    id: row.id,
    propertyId: row.propertyId,
    propertyName: names.get(row.propertyId) ?? "",
    kind: row.kind,
    name: row.name,
    status: row.status,
    contactId: row.contactId,
    contact: contact(row.contactId),
    renewalDate: row.renewalDate,
    cancelBy: cancelByDate(row),
    autoRenews: row.autoRenews,
    expiresSoon: contractExpiresSoon(row, today),
    billingPeriod: row.billingPeriod,
    amountCents: costs ? row.amountCents : null,
    currency: ctx.household.currency,
    endedOn: row.endedOn,
  }));
}

export const resolveContracts: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("maintenance.contract.read")) return [];
  const rows = await ctx.db
    .selectFrom("maintenance_contract")
    .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_contract.propertyId")
    .select(["maintenance_contract.id", "maintenance_contract.name", "maintenance_property.name as propertyName"])
    .where("maintenance_contract.id", "in", ids)
    .execute();
  return rows.map((row) => ({ id: row.id, title: row.name, subtitle: row.propertyName }));
};

/** Un recibo se enseña con el nombre de su contrato y lleva a su ficha: no tiene una propia. */
export const resolveBills: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("maintenance.contract.read")) return [];
  const rows = await ctx.db
    .selectFrom("maintenance_contract_bill")
    .innerJoin("maintenance_contract", "maintenance_contract.id", "maintenance_contract_bill.contractId")
    .select(["maintenance_contract_bill.id", "maintenance_contract_bill.contractId", "maintenance_contract.name"])
    .where("maintenance_contract_bill.id", "in", ids)
    .execute();
  return rows.map((row) => ({ id: row.id, title: row.name, href: `/maintenance/contracts/${row.contractId}` }));
};

/** Bloque «Contratos que vencen pronto» del inicio; `null` sin `maintenance.contract.read`. */
export async function expiringContractsBlock(ctx: HouseholdContext, filter: { propertyId?: string; limit: number }): Promise<{ items: ContractSummary[]; total: number } | null> {
  if (!ctx.can("maintenance.contract.read")) return null;
  // Lo mismo que `contractExpiresSoon`, en SQL.
  let query = ctx.db
    .selectFrom("maintenance_contract")
    .where("status", "=", "ACTIVE")
    .where("renewalDate", "<=", addToPlainDate(todayOf(ctx), { days: CONTRACT_SOON_DAYS }))
    .where("propertyId", "in", (eb) => eb.selectFrom("maintenance_property").select("id").where("archivedAt", "is", null));
  if (filter.propertyId !== undefined) query = query.where("propertyId", "=", filter.propertyId);
  const { total } = await query.select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("total")).executeTakeFirstOrThrow();
  const rows = await query.select(COLUMNS).orderBy("renewalDate").orderBy("id").limit(filter.limit).execute();
  return { items: await toContractSummaries(ctx, rows), total };
}

/** Contratos de un contacto, activos primero. Quien llama ya comprobó el permiso. */
export async function contractsOfContact(ctx: HouseholdContext, contactId: string): Promise<ContractSummary[]> {
  // `status` es un enumerado: `ACTIVE` va antes que `ENDED`.
  const rows = await contractQuery(ctx.db)
    .where("contactId", "=", contactId)
    .orderBy("status")
    .orderBy("renewalDate", (order) => order.asc().nullsLast())
    .orderBy("id")
    .execute();
  return toContractSummaries(ctx, rows);
}

// ---------------------------------------------------------------------------------------
// Recordatorios (RF-MAN-46; apartado 8.3)

/** Contratos por transacción: el trabajo diario no los bloquea todos a la vez. */
const BATCH = 50;

/** Una fecha en un título va como instante: cada lector la ve escrita en su idioma (`{x, date, long}`). */
const dateParam = (date: PlainDate): number => Date.parse(`${date}T00:00:00.000Z`);

type SyncRow = Pick<ContractRow, "id" | "name" | "status" | "renewalDate" | "autoRenews" | "noticeDays" | "commitmentEndDate" | "holderMemberId"> & { archivedAt: Date | null };
interface SyncFacts {
  today: PlainDate;
  leadTimes: readonly number[];
  /** Lo que ya hay sin completar, por clave. */
  existing: ReadonlyMap<string, { dueDate: string | null; status: string }>;
  /** Miembros activos con cuenta. */
  reachable: ReadonlySet<string>;
}

function remindersOf(row: SyncRow, { today, leadTimes, existing, reachable }: SyncFacts): Parameters<typeof syncFrom>[2][number][] {
  if (row.status !== "ACTIVE" || row.archivedAt !== null) return [];
  const assigneeMemberIds = row.holderMemberId !== null && reachable.has(row.holderMemberId) ? [row.holderMemberId] : [];
  const wanted: Parameters<typeof syncFrom>[2][number][] = [];
  const cancelBy = cancelByDate(row);
  if (cancelBy !== null && row.renewalDate !== null) {
    const dedupeKey = CONTRACT_RENEWAL_REMINDER.dedupeKey(row.id);
    const before = existing.get(dedupeKey);
    // Pasada la fecha límite no nace un aviso viejo; el que ya había sigue hasta la renovación
    // (también al reabrir el contrato o recuperar la vivienda).
    const kept = before !== undefined && (before.status === "PENDING" || before.dueDate === cancelBy);
    if (cancelBy >= today || (row.renewalDate >= today && kept)) {
      const base = row.autoRenews ? "maintenance.reminder.contractRenewal" : "maintenance.reminder.contractExpiry";
      wanted.push({
        kind: CONTRACT_RENEWAL_REMINDER.kind,
        dedupeKey,
        titleKey: row.noticeDays === 0 ? `${base}NoNotice` : base,
        titleParams: { contract: row.name, renewal: dateParam(row.renewalDate), ...(row.noticeDays === 0 ? {} : { cancelBy: dateParam(cancelBy) }) },
        dueDate: cancelBy,
        leadTimes,
        assigneeMemberIds,
      });
    }
  }
  if (row.commitmentEndDate !== null && row.commitmentEndDate >= today) {
    wanted.push({
      kind: CONTRACT_COMMITMENT_REMINDER.kind,
      dedupeKey: CONTRACT_COMMITMENT_REMINDER.dedupeKey(row.id),
      titleKey: "maintenance.reminder.contractCommitment",
      titleParams: { contract: row.name },
      dueDate: row.commitmentEndDate,
      leadTimes: CONTRACT_COMMITMENT_REMINDER.leadTimes,
      assigneeMemberIds,
    });
  }
  return wanted;
}

async function syncBatch(source: MaintenanceSource, ids: readonly string[], all: boolean): Promise<void> {
  await source.db.transaction(async (tx) => {
    // Con contratos sueltos quien llama ya los tiene bloqueados: pedir ahora los contactos se cruzaría.
    if (all) await holdContacts(tx);
    // `FOR KEY SHARE` basta: todo el que cambia un contrato lo toma `FOR UPDATE`, y quien archiva
    // una vivienda, la vivienda. Así nadie deja un aviso calculado con datos viejos.
    await tx
      .selectFrom("maintenance_property")
      .select("id")
      .where("id", "in", (eb) => eb.selectFrom("maintenance_contract").select("propertyId").where("id", "in", [...ids]))
      .orderBy("id")
      .forKeyShare()
      .execute();
    await tx.selectFrom("maintenance_contract").select("id").where("id", "in", [...ids]).orderBy("id").forKeyShare().execute();
    const rows = await tx
      .selectFrom("maintenance_contract as contract")
      .innerJoin("maintenance_property as property", "property.id", "contract.propertyId")
      .select(["contract.id", "contract.name", "contract.status", "contract.renewalDate", "contract.autoRenews", "contract.noticeDays", "contract.commitmentEndDate", "contract.holderMemberId", "property.archivedAt"])
      .where("contract.id", "in", [...ids])
      .orderBy("contract.id")
      .execute();
    if (rows.length === 0) return;
    // El hogar, antes de mirar los miembros: una baja simultánea espera o ya se ve.
    const { timezone } = await tx.selectFrom("core_household").select("timezone").forKeyShare().executeTakeFirstOrThrow();
    const holders = rows.flatMap((row) => row.holderMemberId ?? []);
    // Titulares activos, con cuenta y que pueden leer contratos; si el titular no puede, avisa a todos los demás.
    const readers = holders.length === 0 ? [] : ((await entityReadersFrom(tx, "maintenance", "contract")) ?? []);
    const known = await tx
      .selectFrom("core_reminder")
      .select(["dedupeKey", "dueDate", "status"])
      .where("dedupeKey", "in", rows.map((row) => CONTRACT_RENEWAL_REMINDER.dedupeKey(row.id)))
      .where("status", "in", ["PENDING", "CANCELLED"])
      .execute();
    const facts: SyncFacts = {
      today: todayIn(timezone, source.now),
      leadTimes: (await readSettings({ db: tx })).contractLeadTimes,
      existing: new Map(known.map((row) => [row.dedupeKey ?? "", row])),
      reachable: new Set(readers),
    };
    for (const row of rows) await syncFrom({ ...source, db: tx }, contractRef(row.id), remindersOf(row, facts));
  });
}

/** Deja los recordatorios de renovación y permanencia de esos contratos (o de todos) como deben estar. Idempotente. */
export async function syncContractReminders(source: MaintenanceSource, contractIds: readonly string[] | "all"): Promise<void> {
  const ids = contractIds === "all" ? (await source.db.selectFrom("maintenance_contract").select("id").execute()).map((row) => row.id) : [...contractIds];
  ids.sort();
  for (let index = 0; index < ids.length; index += BATCH) await syncBatch(source, ids.slice(index, index + BATCH), contractIds === "all");
}
