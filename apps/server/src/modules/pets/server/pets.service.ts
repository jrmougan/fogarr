import { isValidMicrochip, normalizeMicrochip } from "@fogarr/module-pets/domain/microchip";
import type { PetsSettings } from "@fogarr/module-pets/domain/settings";
import { MAX_ACTIVE_PETS, type Pet, type PetDetail, type UpcomingItem, type UpdatePetInput } from "@fogarr/module-pets/domain/types";
import type { PageQuery } from "@fogarr/core/contract";
import { entityRefKey } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { listForMany } from "@/core/attachments";
import { assertContact } from "@/core/contacts";
import { toPage, type TenantDb } from "@/core/db";
import { archiveDocumentsFor, listDocumentsFor, restoreDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { setAttachments } from "./attachment-links";
import { changedFields, contactRefs, doneDay, isCurrent, lockPet, petQuery, readPet, refOf, sourceOf, todayOf, type PetRow } from "./common";
import type { In, Out } from "./contract-types";
import { invalid, isUniqueViolation, microchipDuplicated } from "./errors";
import { readSettings } from "./read-settings";
import { REMINDER } from "./reminder-keys";
import { lockCare } from "./care-reminders";
import { documentsLostWithPet } from "./pet-removal.service";
import { refreshPet, stopPet } from "./reminders-sync";
import { stopSuppliesOf } from "./supply-reminders";
import { loadUpcoming } from "./upcoming.service";
import { latestWeights } from "./weights.service";

// Fichas de las mascotas (RF-MAS-01 a RF-MAS-08).

// ---------------------------------------------------------------------------------------
// Lecturas

interface Loaded {
  settings: PetsSettings;
  weights: Awaited<ReturnType<typeof latestWeights>>;
  photo(petId: string): string | null;
  upcoming: Map<string, UpcomingItem[]>;
}

/** Lo que acompaña a cada mascota, con una lectura por tabla sean las que sean (RNF-MAS-06). */
async function load(ctx: HouseholdContext, rows: readonly PetRow[], t: Translate): Promise<Loaded> {
  const ids = rows.map((row) => row.id);
  const [settings, weights, photos, items] = await Promise.all([readSettings(ctx.db), latestWeights(ctx.db, ids), listForMany(ctx, ids.map((id) => refOf("pet", id)), "avatar"), loadUpcoming(ctx, rows, t)]);
  const upcoming = new Map<string, UpcomingItem[]>(ids.map((id) => [id, []]));
  for (const { item, petIds } of items) for (const id of petIds) upcoming.get(id)?.push(item);
  return { settings, weights, upcoming, photo: (id) => photos.get(entityRefKey(refOf("pet", id)))?.[0]?.id ?? null };
}

function toPet(row: PetRow, loaded: Loaded, t: Translate): Pet {
  const weight = loaded.weights.get(row.id);
  const upcoming = loaded.upcoming.get(row.id) ?? [];
  return {
    id: row.id,
    name: row.name,
    speciesKey: row.speciesKey,
    speciesCustom: row.speciesCustom,
    speciesName: row.speciesCustom ?? t(`pets.species.${row.speciesKey}`),
    breed: row.breed,
    sex: row.sex,
    status: row.status,
    statusDate: row.statusDate,
    birthDate: row.birthDate,
    isBirthDateApproximate: row.isBirthDateApproximate,
    photoAttachmentId: loaded.photo(row.id),
    weightGrams: weight?.weightGrams ?? null,
    weighedOn: weight?.measuredOn ?? null,
    nextCare: upcoming[0] ?? null,
    overdueCount: upcoming.filter((item) => item.status === "OVERDUE").length,
    missingIdentification: isCurrent(row) && row.microchipNumber === null && loaded.settings.identificationRequiredSpecies.includes(row.speciesKey),
  };
}

/** Por nombre, como lo ordena el idioma del hogar. Son pocas: se ordenan en memoria y se corta la página después. */
export async function listPets(ctx: HouseholdContext, input: In["pets"]["list"] & PageQuery, t: Translate): Promise<Out["pets"]["list"]> {
  requirePermission(ctx, "pets.pet.read");
  const scope = input.scope ?? "CURRENT";
  let query = petQuery(ctx.db);
  if (scope !== "ALL") query = query.where("status", "in", scope === "CURRENT" ? ["ACTIVE", "LOST"] : ["DECEASED", "REHOMED"]);
  const { compare } = new Intl.Collator(ctx.household.locale, { sensitivity: "base", numeric: true });
  const rows = (await query.execute()).sort((a, b) => Number(isCurrent(b)) - Number(isCurrent(a)) || compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
  // Un cursor que ya no está no trae nada más.
  const start = input.cursor === undefined ? 0 : rows.findIndex((row) => row.id === input.cursor) + 1;
  const page = toPage(input.cursor !== undefined && start === 0 ? [] : rows.slice(start), input, (row) => row);
  const loaded = await load(ctx, page.items, t);
  return { items: page.items.map((row) => toPet(row, loaded, t)), nextCursor: page.nextCursor };
}

/** Tratamientos en curso o en pausa, con su próxima toma y las que faltan por confirmar. */
async function activeMedications(ctx: HouseholdContext, petId: string): Promise<PetDetail["activeMedications"]> {
  if (!ctx.can("pets.health.read")) return [];
  const rows = await ctx.db.selectFrom("pets_medication").select(["id", "name", "dose", "status"]).where("petId", "=", petId).where("status", "in", ["ACTIVE", "PAUSED"]).orderBy("name").orderBy("id").execute();
  if (rows.length === 0) return [];
  const doses = await ctx.db
    .selectFrom("core_reminder")
    .select(["refId", "status", "dueAt"])
    .where("refModule", "=", "pets")
    .where("refType", "=", "medication")
    .where("kind", "=", REMINDER.dose)
    .where("refId", "in", rows.map((row) => row.id))
    .where("status", "in", ["PENDING", "UNCONFIRMED"])
    .orderBy("dueAt")
    .execute();
  return rows.map((row) => {
    const own = doses.filter((dose) => dose.refId === row.id);
    return { ...row, nextDoseAt: own.find((dose) => dose.status === "PENDING")?.dueAt?.toISOString() ?? null, unconfirmedCount: own.filter((dose) => dose.status === "UNCONFIRMED").length };
  });
}

async function detail(ctx: HouseholdContext, row: PetRow, t: Translate): Promise<PetDetail> {
  const [loaded, vet, medications, documents, lost] = await Promise.all([
    load(ctx, [row], t),
    contactRefs(ctx, [row.primaryVetContactId]),
    activeMedications(ctx, row.id),
    ctx.can("core.document.read") ? listDocumentsFor(ctx, refOf("pet", row.id)) : [],
    documentsLostWithPet(ctx, row.id),
  ]);
  const documentOf = (kind: string) => documents.find((document) => document.kind === kind)?.id ?? null;
  return {
    ...toPet(row, loaded, t),
    isNeutered: row.isNeutered,
    arrivalDate: row.arrivalDate,
    description: row.description,
    microchipNumber: row.microchipNumber,
    microchipDate: row.microchipDate,
    microchipLocation: row.microchipLocation,
    passportNumber: row.passportNumber,
    registryName: row.registryName,
    registryNumber: row.registryNumber,
    allergies: row.allergies,
    chronicConditions: row.chronicConditions,
    notes: row.notes,
    primaryCarerMemberId: row.primaryCarerMemberId,
    primaryVetContactId: row.primaryVetContactId,
    primaryVetContact: vet(row.primaryVetContactId),
    upcoming: (loaded.upcoming.get(row.id) ?? []).filter((item) => item.status !== "OK"),
    activeMedications: medications,
    passportDocumentId: documentOf("pets.passport"),
    healthBookletDocumentId: documentOf("pets.healthBooklet"),
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: ctx.can("pets.pet.update"),
    canDelete: ctx.can("pets.pet.delete"),
    ...lost,
  };
}

export async function getPet(ctx: HouseholdContext, input: In["pets"]["get"], t: Translate): Promise<Out["pets"]["get"]> {
  requirePermission(ctx, "pets.pet.read");
  return detail(ctx, await readPet(ctx, input.petId), t);
}

// ---------------------------------------------------------------------------------------
// Escrituras

/** Se guardan como llegan; lo demás (especie, microchip, fechas, responsable, veterinario y foto) tiene su regla. */
const PLAIN_FIELDS = [
  "name", "breed", "sex", "isNeutered", "isBirthDateApproximate", "arrivalDate", "description", "microchipLocation", "passportNumber", "registryName", "registryNumber", "allergies",
  "chronicConditions", "notes",
] as const;

/** `null` se guarda; lo que no cumple, 422. */
function microchipOf(value: string | null | undefined): string | null | undefined {
  if (value === undefined || value === null) return value;
  const normalized = normalizeMicrochip(value);
  if (normalized !== null && !isValidMicrochip(normalized)) throw invalid("microchipNumber", "El microchip tiene entre 9 y 20 letras y números");
  return normalized;
}

function notFuture(ctx: HouseholdContext, date: PlainDate | null | undefined, field: string): PlainDate | null | undefined {
  if (date && date > todayOf(ctx)) throw invalid(field, "La fecha no puede ser futura");
  return date;
}

/** Los campos que se van a guardar, ya comprobados. `current` es la ficha que se cambia; `null`, un alta. */
async function fieldsOf(ctx: HouseholdContext, tx: TenantDb, input: UpdatePetInput, current: PetRow | null) {
  const speciesKey = input.speciesKey ?? current?.speciesKey;
  const custom = input.speciesCustom === undefined ? (current?.speciesCustom ?? null) : input.speciesCustom;
  if (speciesKey === "other" && custom === null) throw invalid("speciesCustom", "Falta decir qué especie es");
  if (input.primaryCarerMemberId && input.primaryCarerMemberId !== current?.primaryCarerMemberId) {
    // Congela la pertenencia hasta el final: una baja simultánea espera.
    await tx.selectFrom("core_household").select("id").forKeyShare().execute();
    const member = await tx.selectFrom("core_member").select("id").where("id", "=", input.primaryCarerMemberId).where("status", "=", "ACTIVE").executeTakeFirst();
    if (!member) throw invalid("primaryCarerMemberId", "El responsable no es un miembro activo del hogar");
  }
  const plain = Object.fromEntries(PLAIN_FIELDS.map((key) => [key, input[key]])) as Pick<UpdatePetInput, (typeof PLAIN_FIELDS)[number]>;
  return {
    ...plain,
    speciesKey: input.speciesKey,
    speciesCustom: speciesKey === "other" ? custom : null,
    birthDate: notFuture(ctx, input.birthDate, "birthDate"),
    microchipNumber: microchipOf(input.microchipNumber),
    microchipDate: notFuture(ctx, input.microchipDate, "microchipDate"),
    primaryCarerMemberId: input.primaryCarerMemberId,
    primaryVetContactId: input.primaryVetContactId,
  };
}

/** Dos altas a la vez con el mismo microchip: la segunda choca con la restricción. */
async function withUniqueMicrochip<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isUniqueViolation(error, "pets_pet_householdId_microchipNumber_key")) throw microchipDuplicated();
    throw error;
  }
}

/** Máximo de mascotas en casa (RNF-MAS-13), de una en una: dos altas simultáneas no lo pasan. */
async function requireRoom(tx: TenantDb): Promise<void> {
  const { count } = await tx.selectFrom("pets_pet").select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).where("status", "in", ["ACTIVE", "LOST"]).executeTakeFirstOrThrow();
  if (count >= MAX_ACTIVE_PETS) throw invalid("status", `No caben más de ${MAX_ACTIVE_PETS} mascotas en casa`);
}

/** La actividad dice qué mascota, nunca qué se cambió: podría ser una alergia o el microchip. */
const announce = (ctx: HouseholdContext, tx: TenantDb, event: "created" | "updated", pet: Pick<PetRow, "id" | "name">) =>
  emit(ctx, `pets.pet.${event}`, { petId: pet.id }, { tx, ref: refOf("pet", pet.id), summaryParams: { pet: pet.name } });

/** Alta (RF-MAS-01): con nombre y especie vale. */
export async function createPet(ctx: HouseholdContext, input: In["pets"]["create"], t: Translate): Promise<Out["pets"]["create"]> {
  requirePermission(ctx, "pets.pet.create");
  return withUniqueMicrochip(() =>
    ctx.db.transaction(async (tx) => {
      const inside = { ...ctx, db: tx };
      await tx.lockKey("pets.pet");
      await requireRoom(tx);
      if (input.primaryVetContactId) await assertContact(inside, input.primaryVetContactId);
      const row = await tx
        .insertInto("pets_pet")
        .values({ ...(await fieldsOf(ctx, tx, input, null)), id: createId(), name: input.name, speciesKey: input.speciesKey, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now })
        .returningAll()
        .executeTakeFirstOrThrow();
      if (input.photoAttachmentId) await setAttachments(ctx, tx, refOf("pet", row.id), { avatar: [input.photoAttachmentId] });
      await announce(ctx, tx, "created", row);
      // Con la primera mascota vuelven a avisar las rutinas de todas.
      await refreshPet(sourceOf(ctx, tx), row.id);
      return detail(inside, row, t);
    }),
  );
}

/** Cambia lo enviado de la ficha, también la de una mascota que ya no está. */
export async function updatePet(ctx: HouseholdContext, input: In["pets"]["update"], t: Translate): Promise<Out["pets"]["update"]> {
  requirePermission(ctx, "pets.pet.update");
  return withUniqueMicrochip(() =>
    ctx.db.transaction(async (tx) => {
      const inside = { ...ctx, db: tx };
      const row = await lockPet(tx, input.petId);
      if (input.primaryVetContactId && input.primaryVetContactId !== row.primaryVetContactId) await assertContact(inside, input.primaryVetContactId);
      const changes = changedFields(row, await fieldsOf(ctx, tx, input, row));
      const photo = input.photoAttachmentId !== undefined && (await setAttachments(ctx, tx, refOf("pet", row.id), { avatar: input.photoAttachmentId === null ? [] : [input.photoAttachmentId] }));
      if (!photo && Object.keys(changes).length === 0) return detail(inside, row, t);
      const next = await tx.updateTable("pets_pet").set({ ...changes, updatedAt: ctx.now }).where("id", "=", row.id).returningAll().executeTakeFirstOrThrow();
      await announce(ctx, tx, "updated", next);
      // Los avisos llevan su nombre y van a su responsable.
      if (isCurrent(next) && (next.primaryCarerMemberId !== row.primaryCarerMemberId || next.name !== row.name)) await refreshPet(sourceOf(ctx, tx), row.id);
      return detail(inside, next, t);
    }),
  );
}

/**
 * Estado vital (RF-MAS-07). Fallecida o cedida: se retiran sus avisos, se cierran sus pautas, medicaciones y
 * rutinas y se archivan sus documentos. Al volver, vuelven los documentos y nada más: las pautas las revisa
 * una persona. Una perdida sigue siendo de casa y no cambia nada.
 */
export async function setPetStatus(ctx: HouseholdContext, input: In["pets"]["setStatus"], t: Translate): Promise<Out["pets"]["setStatus"]> {
  requirePermission(ctx, "pets.pet.update");
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    // Antes que la mascota, como un alta: volver a casa cuenta para el máximo.
    await tx.lockKey("pets.pet");
    const row = await lockPet(tx, input.petId);
    // Archivar o recuperar sus documentos ya toma el turno de los recordatorios: las rutinas van antes.
    await lockCare(tx, row.id);
    const same = row.status === input.status;
    if (same && (input.statusDate === undefined || input.statusDate === row.statusDate)) return detail(inside, row, t);
    const [before, after] = [isCurrent(row), isCurrent(input)];
    if (after && !before) await requireRoom(tx);
    const next = await tx
      .updateTable("pets_pet")
      .set({ status: input.status, statusDate: doneDay(ctx, input.statusDate, "statusDate"), archivedAt: after ? null : (row.archivedAt ?? ctx.now), updatedAt: ctx.now })
      .where("id", "=", row.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const ref = refOf("pet", row.id);
    if (before && !after) {
      // Antes que nada que toque recordatorios: retirar una propuesta de compra bloquea el hogar.
      await stopSuppliesOf(sourceOf(ctx, tx), row.id);
      await stopPet(sourceOf(ctx, tx), row.id);
      await archiveDocumentsFor(ctx, ref, { tx });
    }
    if (after && !before) {
      // Lo suyo sigue desactivado; las rutinas de todas, calladas si era la última, vuelven a avisar.
      await refreshPet(sourceOf(ctx, tx), row.id);
      await restoreDocumentsFor(ctx, ref, { tx });
    }
    if (!same) await emit(ctx, "pets.pet.statusChanged", { petId: row.id, from: row.status, to: next.status }, { tx, ref, summaryParams: { pet: next.name } });
    return detail(inside, next, t);
  });
}
