import { normalizePlate } from "@fogarr/module-vehicles/domain/plate";
import { ValidationError } from "@fogarr/core/kernel";
import { normalizeText } from "@fogarr/core/lib/text";
import { createContact, listContacts } from "@/core/contacts";
import type { HouseholdContext } from "@/core/kernel";
import { notFound } from "../server/errors";

// Un agente conoce las cosas por su nombre: aquí se encuentra de cuál habla. Nunca se elige por él
// entre varias.

/** El vehículo por su id, su matrícula o su nombre. Los archivados, solo por id. */
export async function findVehicle(ctx: HouseholdContext, given: string): Promise<string> {
  const rows = await ctx.db.selectFrom("vehicles_vehicle").select(["id", "name", "plate", "archivedAt"]).orderBy("name").orderBy("id").execute();
  if (rows.some((row) => row.id === given)) return given;
  const active = rows.filter((row) => row.archivedAt === null);
  const plate = normalizePlate(given);
  const wanted = normalizeText(given);
  const byPlate = active.filter((row) => plate !== null && row.plate === plate);
  const byName = active.filter((row) => normalizeText(row.name) === wanted);
  const exact = byPlate.length > 0 ? byPlate : byName;
  const found = exact.length > 0 ? exact : active.filter((row) => normalizeText(row.name).includes(wanted));
  if (found.length === 0) throw notFound("Vehículo");
  if (found.length > 1) {
    throw new ValidationError("Hay varios vehículos que coinciden: repite con el id de uno", { field: "vehicle", candidates: found.map(({ id, name, plate: own }) => ({ id, name, plate: own })) });
  }
  return (found[0] as (typeof found)[number]).id;
}

/** Para qué se busca un contacto: los tipos que valen (el primero, el del que se crea) y el campo por el que se elige entre varios. */
const CONTACT_USES = {
  workshop: { kinds: ["workshop", "tyreShop", "dealer"], idField: "workshopContactId", many: "Hay varios talleres que coinciden: repite con el workshopContactId de uno" },
  station: { kinds: ["inspectionStation"], idField: "stationContactId", many: "Hay varias estaciones que coinciden: repite con el stationContactId de una" },
  insurer: { kinds: ["insurer"], idField: "insurerContactId", many: "Hay varias aseguradoras que coinciden: repite con el insurerContactId de una" },
} as const;
export type ContactUse = keyof typeof CONTACT_USES;
const MAX_CANDIDATES = 10;

/**
 * Un contacto por su nombre. Uno que coincida entero gana a los que solo lo contienen; con varios,
 * devuelve los candidatos, y sin ninguno lo crea. Dentro de la transacción del registro: si éste
 * falla, no queda un contacto suelto.
 */
async function findContact(ctx: HouseholdContext, use: ContactUse, name: string): Promise<string> {
  const { kinds, many } = CONTACT_USES[use];
  await ctx.db.lockKey(`vehicles.${use}ByName`);
  const { items } = await listContacts(ctx, { q: name, limit: 100 });
  const wanted = normalizeText(name);
  const exact = items.filter((contact) => normalizeText(contact.name) === wanted);
  const ofKind = items.filter((contact) => contact.kinds.some((kind) => (kinds as readonly string[]).includes(kind)));
  const found = exact.length > 0 ? exact : ofKind;
  if (found.length === 1) return (found[0] as (typeof found)[number]).id;
  if (found.length > 1) {
    throw new ValidationError(many, { field: use, candidates: found.slice(0, MAX_CANDIDATES).map(({ id, name: own, address, phone }) => ({ id, name: own, address, phone })) });
  }
  return (await createContact(ctx, { name, kinds: [kinds[0]] })).id;
}

/** Ejecuta `write` con el id del contacto que se ha dado por su nombre o por su id, en una transacción. `undefined`: ninguno. */
export async function withContact<T>(ctx: HouseholdContext, use: ContactUse, given: { name: string | undefined; id: string | undefined }, write: (ctx: HouseholdContext, contactId: string | undefined) => Promise<T>): Promise<T> {
  const { name, id } = given;
  if (name === undefined) return write(ctx, id);
  if (id !== undefined) throw new ValidationError(`Envía ${use} o ${CONTACT_USES[use].idField}, no los dos`, { field: use });
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    return write(inside, await findContact(inside, use, name));
  });
}
