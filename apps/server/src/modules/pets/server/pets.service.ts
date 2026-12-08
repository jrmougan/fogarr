import type { Page, PageQuery } from "@fogarr/core/contract";
import type { Pet } from "@fogarr/module-pets/domain/types";
import { plainDateFromDb, toPage } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { findPets } from "./pets.repo";

// Servicios del módulo: funciones públicas `(ctx, input) → resultado` que devuelven los
// tipos de salida del contrato (`domain/types.ts`), nunca filas de Prisma. No conocen
// `Request`, cookies ni cabeceras. Toda escritura empieza por `requirePermission(ctx, …)`.
//
// TODO(pets): resto de servicios de docs/spec/04-mascotas.md.

function toPet(row: Awaited<ReturnType<typeof findPets>>[number]): Pet {
  return {
    id: row.id,
    name: row.name,
    speciesKey: row.speciesKey,
    breed: row.breed,
    sex: row.sex,
    status: row.status,
    birthDate: plainDateFromDb(row.birthDate),
    isBirthDateApproximate: row.isBirthDateApproximate,
  };
}

export async function listPets(ctx: HouseholdContext, input: PageQuery): Promise<Page<Pet>> {
  const rows = await findPets(ctx.db, input);
  return toPage(rows, input, toPet);
}
