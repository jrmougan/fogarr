import { normalizeMicrochip } from "@fogarr/module-pets/domain/microchip";
import type { SearchProvider } from "@/core/kernel";
import { matchesSearch, startsWithRank } from "@/core/search";

// Búsqueda del módulo (RF-MAS-123): mascotas por nombre o microchip y NADA MÁS. Lo que tomen, lo que
// les pase y lo que se les compre no sale fuera de su ficha.

const HEALTH = { omitted: "dato de salud: solo se ve en la ficha de la mascota" };

export const petsSearch: SearchProvider = {
  entities: {
    pet: "searched",
    vetVisit: HEALTH,
    medication: HEALTH,
    carePlan: HEALTH,
    vaccination: HEALTH,
    deworming: HEALTH,
    careTask: { omitted: "puede nombrar un cuidado de salud, y sus recordatorios son privados" },
    insurancePolicy: { omitted: "tiene su propia pantalla y solo la ve quien puede leer los seguros" },
    supply: { omitted: "puede ser un medicamento o una dieta: dato de salud" },
    supplyPurchase: { omitted: "puede nombrar un medicamento, y es ante todo un importe" },
    serviceRecord: { omitted: "puede nombrar un tratamiento, y es ante todo un importe" },
  },

  async search(ctx, query, limit) {
    if (!ctx.can("pets.pet.read")) return [];
    // Se guarda sin espacios ni guiones: «941 000 012» y «941-000-012» lo encuentran igual.
    const microchip = normalizeMicrochip(query.text)?.toLowerCase();
    const rows = await ctx.db
      .selectFrom("pets_pet")
      .select(["id", "name", "breed"])
      // Las que enseña el listado: no las que murieron o ya no viven en casa.
      .where("status", "in", ["ACTIVE", "LOST"])
      .where((eb) =>
        eb.or([
          matchesSearch(eb, { raw: ["name"] }, query),
          ...(microchip ? [matchesSearch(eb, { raw: ["microchipNumber"] }, { text: microchip, words: [microchip] })] : []),
        ]),
      )
      .orderBy((eb) => startsWithRank(eb, "name", query))
      .orderBy("name")
      .orderBy("id")
      .limit(limit)
      .execute();
    return rows.map((row) => ({ ref: { moduleId: "pets", entityType: "pet", entityId: row.id }, title: row.name, ...(row.breed ? { subtitle: row.breed } : {}) }));
  },
  // Sin `moreHref`: el listado de mascotas no tiene buscador.
};
