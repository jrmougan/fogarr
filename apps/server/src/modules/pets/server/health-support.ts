import type { PetCarePlanKind, PetDewormingType } from "@fogarr/module-pets/domain/enums";
import { entityRefKey, type EntityRef } from "@fogarr/core/kernel";
import type { AttachmentRole } from "@fogarr/core/lib/attachments";
import { listForMany } from "@/core/attachments";
import { assertContact } from "@/core/contacts";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import type { PlanRow } from "./care-plan-refresh";
import { invalid, notFound } from "./errors";

// Lo común de vacunas, desparasitaciones y visitas.

/** Pautas que cumple cada registro (RF-MAS-31). «Otra» vale para todos. */
const FITS: Readonly<Record<"VACCINATION" | "VISIT" | PetDewormingType, readonly PetCarePlanKind[]>> = {
  VACCINATION: ["VACCINATION", "OTHER"],
  VISIT: ["CHECKUP", "OTHER"],
  INTERNAL: ["DEWORMING_INTERNAL", "OTHER"],
  EXTERNAL: ["DEWORMING_EXTERNAL", "OTHER"],
  BOTH: ["DEWORMING_INTERNAL", "DEWORMING_EXTERNAL", "OTHER"],
};
export type RecordKind = keyof typeof FITS;
export const fitsPlan = (record: RecordKind, kind: PetCarePlanKind): boolean => FITS[record].includes(kind);

/** La pauta, que tiene que ser de ESTA mascota; de otra, 404 como una inventada. */
export async function findPlan(db: TenantDb, petId: string, carePlanId: string): Promise<PlanRow> {
  const row = await db.selectFrom("pets_care_plan").selectAll().where("id", "=", carePlanId).where("petId", "=", petId).executeTakeFirst();
  if (!row) throw notFound("Pauta");
  return row;
}

interface Links {
  carePlanId: string | null;
  contactId: string | null;
  visitId?: string | null;
}
/** Comprueba lo que se enlaza por primera vez; lo que ya estaba, no: pudo cambiar después. */
export async function assertLinks(ctx: HouseholdContext, petId: string, kind: RecordKind, wanted: Links, before: (Links & { kind: RecordKind }) | null): Promise<void> {
  if (wanted.carePlanId !== null && (wanted.carePlanId !== before?.carePlanId || kind !== before.kind)) {
    if (!fitsPlan(kind, (await findPlan(ctx.db, petId, wanted.carePlanId)).kind)) throw invalid("carePlanId", "Esa pauta es de otro tipo");
  }
  if (wanted.contactId !== null && wanted.contactId !== before?.contactId) await assertContact(ctx, wanted.contactId);
  if (wanted.visitId != null && wanted.visitId !== before?.visitId) {
    const visit = await ctx.db.selectFrom("pets_vet_visit").select("id").where("id", "=", wanted.visitId).where("petId", "=", petId).executeTakeFirst();
    if (!visit) throw notFound("Visita");
  }
}

/** Qué cambia en las pautas cuando un registro pasa de cumplir una a cumplir otra (o ninguna). */
export const planChange = (before: string | null, after: string | null, doneOn: string) => ({
  ...(after !== null && after !== before ? { recorded: { carePlanId: after, doneOn } } : {}),
  ...(before !== null && after !== before ? { released: before } : {}),
});

/** Nombre de las pautas de un listado, en una consulta. */
export async function planNames(db: TenantDb, ids: ReadonlyArray<string | null>): Promise<(id: string | null) => string | null> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  const rows = wanted.length === 0 ? [] : await db.selectFrom("pets_care_plan").select(["id", "name"]).where("id", "in", wanted).execute();
  const names = new Map(rows.map((row) => [row.id, row.name]));
  return (id) => (id === null ? null : (names.get(id) ?? null));
}

/** Identificadores de los adjuntos de un papel, por registro, en una consulta. */
export async function attachmentIdsOf(ctx: HouseholdContext, refs: readonly EntityRef[], role: AttachmentRole): Promise<(ref: EntityRef) => string[]> {
  const found = await listForMany(ctx, refs, role);
  return (ref) => (found.get(entityRefKey(ref)) ?? []).map((attachment) => attachment.id);
}

/** Lo enviado o, si no se envió, lo que había. */
export const sent = <T>(value: T | undefined, before: T): T => (value === undefined ? before : value);
