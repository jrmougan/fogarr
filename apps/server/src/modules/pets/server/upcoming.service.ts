import { DUE_SOON_DAYS, dueStatus } from "@fogarr/module-pets/domain/care-plan-schedule";
import type { UpcomingItem } from "@fogarr/module-pets/domain/types";
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { listExpiringDocuments } from "@/core/documents";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { isCurrent, petQuery, readPet, todayOf, type PetRow } from "./common";
import type { In, Out } from "./contract-types";
import { REMINDER } from "./reminder-keys";
import { PATHS } from "./resolvers";
import { restockOnOf } from "./supply-reminders";

// «Próximos cuidados» (RF-MAS-120): la ficha, la lista de mascotas y el widget salen de aquí.

/** Lo de salud: pautas activas con fecha, citas y revisiones que nadie ha cerrado. */
async function healthItems(ctx: HouseholdContext, pets: ReadonlyMap<string, string>, today: PlainDate, soonDays: number, t: Translate): Promise<UpcomingItem[]> {
  const ids = [...pets.keys()];
  const [plans, visits, followUps] = await Promise.all([
    ctx.db
      .selectFrom("pets_care_plan")
      .select((eb) => ["id", "petId", "name", "isRequired", eb.ref("nextDueDate").$notNull().as("dueDate")])
      .where("petId", "in", ids)
      .where("isActive", "=", true)
      .where("nextDueDate", "is not", null)
      .execute(),
    ctx.db.selectFrom("pets_vet_visit").select(["id", "petId", "visitDate as dueDate", "startsAt"]).where("petId", "in", ids).where("status", "=", "SCHEDULED").execute(),
    // Una revisión se da por atendida cerrando su aviso: no tiene otro estado.
    ctx.db
      .selectFrom("pets_vet_visit")
      .innerJoin("core_reminder", "core_reminder.refId", "pets_vet_visit.id")
      .select((eb) => ["pets_vet_visit.id", "pets_vet_visit.petId", eb.ref("pets_vet_visit.followUpDate").$notNull().as("dueDate")])
      .where("pets_vet_visit.petId", "in", ids)
      .where("pets_vet_visit.status", "=", "COMPLETED")
      .where("pets_vet_visit.followUpDate", "is not", null)
      .where("core_reminder.refModule", "=", "pets")
      .where("core_reminder.refType", "=", "vetVisit")
      .where("core_reminder.kind", "=", REMINDER.followUp)
      .where("core_reminder.status", "=", "PENDING")
      .execute(),
  ]);
  const base = (row: { petId: string; dueDate: PlainDate }) => ({ petId: row.petId, petName: pets.get(row.petId) ?? null, dueDate: row.dueDate, status: dueStatus(row.dueDate, today, soonDays), dueAt: null, isRequired: false });
  return [
    ...plans.map((row): UpcomingItem => ({ ...base(row), id: `carePlan:${row.id}`, kind: "CARE_PLAN", title: row.name, isRequired: row.isRequired, path: PATHS.carePlan(row.petId, row.id) })),
    ...visits.map((row): UpcomingItem => ({ ...base(row), id: `visit:${row.id}`, kind: "VISIT", title: t("pets.upcoming.visit"), dueAt: row.startsAt?.toISOString() ?? null, path: PATHS.vetVisit(row.petId, row.id) })),
    ...followUps.map((row): UpcomingItem => ({ ...base(row), id: `followUp:${row.id}`, kind: "FOLLOW_UP", title: t("pets.upcoming.followUp"), path: PATHS.vetVisit(row.petId, row.id) })),
  ];
}

/** Papeles del archivador que caducan pronto o ya han caducado; el archivador aplica sus permisos. */
async function documentItems(ctx: HouseholdContext, pets: ReadonlyMap<string, string>, today: PlainDate, soonDays: number): Promise<UpcomingItem[]> {
  if (!ctx.can("core.document.read")) return [];
  const documents = await listExpiringDocuments(ctx, { moduleId: "pets", before: addToPlainDate(today, { days: soonDays + 1 }) });
  return documents.flatMap((document): UpcomingItem[] => {
    const petId = document.subject?.entityType === "pet" ? document.subject.entityId : null;
    const petName = petId === null ? undefined : pets.get(petId);
    if (petId === null || petName === undefined || document.expiresOn === null) return [];
    const dueDate = document.expiresOn as PlainDate;
    return [{ id: `document:${document.id}`, kind: "DOCUMENT", petId, petName, title: document.title, status: dueStatus(dueDate, today, soonDays), dueDate, dueAt: null, isRequired: false, path: `/documents?open=${document.id}` }];
  });
}

/** Un pendiente y a qué mascotas se refiere (ninguna: de todas). */
export interface UpcomingEntry {
  item: UpcomingItem;
  petIds: readonly string[];
}

/** Renovaciones de las pólizas vigentes (RF-MAS-71). La de varias mascotas es una sola línea. */
async function policyItems(ctx: HouseholdContext, pets: ReadonlyMap<string, string>, today: PlainDate, soonDays: number, t: Translate): Promise<UpcomingEntry[]> {
  const rows = await ctx.db
    .selectFrom("pets_insurance_policy")
    .innerJoin("pets_insurance_policy_pet", "pets_insurance_policy_pet.policyId", "pets_insurance_policy.id")
    .select((eb) => ["pets_insurance_policy.id", "pets_insurance_policy_pet.petId", eb.ref("pets_insurance_policy.renewalDate").$notNull().as("dueDate")])
    .where("pets_insurance_policy.status", "=", "ACTIVE")
    .where("pets_insurance_policy.renewalDate", "is not", null)
    .execute();
  return [...new Set(rows.map((row) => row.id))].flatMap((id): UpcomingEntry[] => {
    const covered = rows.filter((row) => row.id === id);
    const petIds = covered.map((row) => row.petId).filter((petId) => pets.has(petId));
    const [first] = covered;
    if (!first || petIds.length === 0) return [];
    const petId = covered.length === 1 ? first.petId : null;
    const { dueDate } = first;
    return [{ petIds, item: { id: `insurance:${id}`, kind: "INSURANCE", petId, petName: petId === null ? null : (pets.get(petId) ?? null), title: t("pets.upcoming.insurance"), status: dueStatus(dueDate, today, soonDays), dueDate, dueAt: null, isRequired: false, path: PATHS.insurancePolicy(petId, id) } }];
  });
}

/** Lo que hay que reponer (RF-MAS-93). Lo compartido no es de ninguna: solo sale en la lista del hogar. */
async function supplyItems(ctx: HouseholdContext, pets: ReadonlyMap<string, string>, today: PlainDate, soonDays: number): Promise<UpcomingEntry[]> {
  const rows = await ctx.db
    .selectFrom("pets_supply")
    .select(["id", "petId", "name", "isActive", "restockMode", "estimatedRunOutDate", "leadDays"])
    .where((eb) => eb.or([eb("petId", "is", null), eb("petId", "in", [...pets.keys()])]))
    .where("isActive", "=", true)
    .execute();
  return rows.flatMap((row): UpcomingEntry[] => {
    const dueDate = restockOnOf(row);
    if (dueDate === null) return [];
    return [{ petIds: row.petId === null ? [] : [row.petId], item: { id: `restock:${row.id}`, kind: "RESTOCK", petId: row.petId, petName: row.petId === null ? null : (pets.get(row.petId) ?? null), title: row.name, status: dueStatus(dueDate, today, soonDays), dueDate, dueAt: null, isRequired: false, path: PATHS.supply(row.petId, row.id) } }];
  });
}

/** Vencidos primero y, entre ellos, los obligatorios; después, por fecha y hora. */
const byUrgency = ({ item: a }: UpcomingEntry, { item: b }: UpcomingEntry): number =>
  Number(b.status === "OVERDUE") - Number(a.status === "OVERDUE") ||
  (a.status === "OVERDUE" ? Number(b.isRequired) - Number(a.isRequired) : 0) ||
  (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0) ||
  (a.dueAt ?? "").localeCompare(b.dueAt ?? "") ||
  (a.id < b.id ? -1 : 1);

/**
 * Los cuidados pendientes de esas mascotas, en orden, con una consulta por tabla sean las que sean. Trae
 * también las pautas y las citas lejanas (estado `OK`): son el «próximo cuidado» de quien no tiene otro.
 * Una fallecida o cedida no tiene ninguno. Cada fuente, solo si el miembro puede verla.
 */
export async function loadUpcoming(ctx: HouseholdContext, rows: ReadonlyArray<Pick<PetRow, "id" | "name" | "status">>, t: Translate, soonDays: number = DUE_SOON_DAYS): Promise<UpcomingEntry[]> {
  const pets = new Map(rows.filter(isCurrent).map((row) => [row.id, row.name]));
  if (pets.size === 0) return [];
  const today = todayOf(ctx);
  const [health, documents, policies, supplies] = await Promise.all([
    ctx.can("pets.health.read") ? healthItems(ctx, pets, today, soonDays, t) : [],
    documentItems(ctx, pets, today, soonDays),
    ctx.can("pets.insurance.read") ? policyItems(ctx, pets, today, soonDays, t) : [],
    ctx.can("pets.supply.read") ? supplyItems(ctx, pets, today, soonDays) : [],
  ]);
  const ofOne = [...health, ...documents].map((item): UpcomingEntry => ({ item, petIds: item.petId === null ? [] : [item.petId] }));
  return [...ofOne, ...policies, ...supplies].sort(byUrgency);
}

export async function listUpcoming(ctx: HouseholdContext, input: In["upcoming"]["list"], t: Translate): Promise<Out["upcoming"]["list"]> {
  requirePermission(ctx, "pets.pet.read");
  const { petId } = input;
  const pets = petId === undefined ? await petQuery(ctx.db).where("status", "in", ["ACTIVE", "LOST"]).execute() : [await readPet(ctx, petId)];
  const entries = await loadUpcoming(ctx, pets, t, input.days === undefined ? DUE_SOON_DAYS : Number(input.days));
  return { items: entries.filter(({ item, petIds }) => item.status !== "OK" && (petId === undefined || petIds.includes(petId))).map(({ item }) => item) };
}
