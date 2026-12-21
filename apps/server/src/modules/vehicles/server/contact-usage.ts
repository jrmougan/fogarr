import type { EntityRef } from "@fogarr/core/kernel";
import type { TenantDb } from "@/core/db";
import type { ContactUsageProvider } from "@/core/kernel";
import { refOf } from "./common";

// Qué registros usan un contacto (apartado 8.6, RF-NUC-166). Aquí no se mira el permiso: el núcleo
// resuelve cada referencia con el suyo. Una póliza que lo tiene en los dos papeles cuenta una vez.

const records = (db: TenantDb, contactId: string) => db.selectFrom("vehicles_service_record").where("workshopContactId", "=", contactId);
const inspections = (db: TenantDb, contactId: string) => db.selectFrom("vehicles_inspection").where("stationContactId", "=", contactId);
const policies = (db: TenantDb, contactId: string) => db.selectFrom("vehicles_insurance_policy").where((eb) => eb.or([eb("insurerContactId", "=", contactId), eb("assistanceContactId", "=", contactId)]));

export const vehiclesContactUsage: ContactUsageProvider = {
  async count(ctx, contactId) {
    const counts = await Promise.all([
      records(ctx.db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
      inspections(ctx.db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
      policies(ctx.db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
    ]);
    return counts.reduce((sum, row) => sum + row.count, 0);
  },
  async list(ctx, contactId, page) {
    const [a, b, c] = await Promise.all([
      records(ctx.db, contactId).select("id").orderBy("serviceDate", "desc").orderBy("id", "desc").limit(page.limit).execute(),
      inspections(ctx.db, contactId).select("id").orderBy("inspectionDate", "desc").orderBy("id", "desc").limit(page.limit).execute(),
      policies(ctx.db, contactId).select("id").orderBy("endDate", "desc").orderBy("id", "desc").limit(page.limit).execute(),
    ]);
    const refs: EntityRef[] = [...a.map((row) => refOf("serviceRecord", row.id)), ...b.map((row) => refOf("inspection", row.id)), ...c.map((row) => refOf("insurancePolicy", row.id))];
    return refs.slice(0, page.limit);
  },
};
