import type { EntityRef } from "@fogarr/core/kernel";
import type { TenantDb } from "@/core/db";
import type { ContactUsageProvider } from "@/core/kernel";
import { refOf } from "./common";

// Qué registros usan un contacto (RF-MAS-62, RF-NUC-166). Aquí no se mira el permiso: el núcleo resuelve
// cada referencia con el suyo.

const pets = (db: TenantDb, contactId: string) => db.selectFrom("pets_pet").where("primaryVetContactId", "=", contactId);
const visits = (db: TenantDb, contactId: string) => db.selectFrom("pets_vet_visit").where("contactId", "=", contactId);
const vaccinations = (db: TenantDb, contactId: string) => db.selectFrom("pets_vaccination").where("contactId", "=", contactId);
const dewormings = (db: TenantDb, contactId: string) => db.selectFrom("pets_deworming").where("contactId", "=", contactId);

export const petsContactUsage: ContactUsageProvider = {
  async count(ctx, contactId) {
    const counts = await Promise.all([
      pets(ctx.db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
      visits(ctx.db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
      vaccinations(ctx.db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
      dewormings(ctx.db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
    ]);
    return counts.reduce((sum, row) => sum + row.count, 0);
  },
  async list(ctx, contactId, page) {
    const [a, b, c, d] = await Promise.all([
      pets(ctx.db, contactId).select("id").orderBy("name").orderBy("id").limit(page.limit).execute(),
      visits(ctx.db, contactId).select("id").orderBy("visitDate", "desc").orderBy("id", "desc").limit(page.limit).execute(),
      vaccinations(ctx.db, contactId).select("id").orderBy("administeredOn", "desc").orderBy("id", "desc").limit(page.limit).execute(),
      dewormings(ctx.db, contactId).select("id").orderBy("administeredOn", "desc").orderBy("id", "desc").limit(page.limit).execute(),
    ]);
    const refs: EntityRef[] = [...a.map((row) => refOf("pet", row.id)), ...b.map((row) => refOf("vetVisit", row.id)), ...c.map((row) => refOf("vaccination", row.id)), ...d.map((row) => refOf("deworming", row.id))];
    return refs.slice(0, page.limit);
  },
};
