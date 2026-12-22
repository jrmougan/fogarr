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

const WORKSHOP_KINDS: readonly string[] = ["workshop", "tyreShop", "dealer"];
const MAX_CANDIDATES = 10;

/**
 * El taller por su nombre. Uno que coincida entero gana a los que solo lo contienen; con varios,
 * devuelve los candidatos, y sin ninguno lo crea. Dentro de la transacción del registro: si éste
 * falla, no queda un contacto suelto.
 */
export async function findWorkshop(ctx: HouseholdContext, name: string): Promise<string> {
  await ctx.db.lockKey("vehicles.workshopByName");
  const { items } = await listContacts(ctx, { q: name, limit: 100 });
  const wanted = normalizeText(name);
  const exact = items.filter((contact) => normalizeText(contact.name) === wanted);
  const workshops = items.filter((contact) => contact.kinds.some((kind) => WORKSHOP_KINDS.includes(kind)));
  const found = exact.length > 0 ? exact : workshops;
  if (found.length === 1) return (found[0] as (typeof found)[number]).id;
  if (found.length > 1) {
    throw new ValidationError("Hay varios talleres que coinciden: repite con el workshopContactId de uno", {
      field: "workshop",
      candidates: found.slice(0, MAX_CANDIDATES).map(({ id, name: own, address, phone }) => ({ id, name: own, address, phone })),
    });
  }
  return (await createContact(ctx, { name, kinds: ["workshop"] })).id;
}
