import type { EntityRef } from "@fogarr/core/kernel";
import type { TenantDb } from "@/core/db";
import type { ContactUsageProvider } from "@/core/kernel";

// Qué enlaza un contacto de la agenda (RF-MAN-43, RF-NUC-166): elementos, garantías, tareas,
// intervenciones, incidencias y contratos. Aquí no se mira el permiso: el núcleo resuelve cada referencia con el suyo.

const LINKED = [
  { table: "maintenance_asset", entityType: "asset" },
  { table: "maintenance_warranty", entityType: "warranty" },
  { table: "maintenance_task", entityType: "task" },
  { table: "maintenance_intervention", entityType: "intervention" },
  { table: "maintenance_issue", entityType: "issue" },
  { table: "maintenance_contract", entityType: "contract" },
] as const;

const linkedTo = (db: TenantDb, table: (typeof LINKED)[number]["table"], contactId: string) => db.selectFrom(table).where("contactId", "=", contactId);

export const maintenanceContactUsage: ContactUsageProvider = {
  async count(ctx, contactId) {
    const counts = await Promise.all(
      LINKED.map(({ table }) =>
        linkedTo(ctx.db, table, contactId)
          .select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count"))
          .executeTakeFirstOrThrow(),
      ),
    );
    return counts.reduce((sum, row) => sum + row.count, 0);
  },
  async list(ctx, contactId, page) {
    const groups = await Promise.all(
      LINKED.map(async ({ table, entityType }) => {
        const rows = await linkedTo(ctx.db, table, contactId).select("id").orderBy("createdAt", "desc").orderBy("id", "desc").limit(page.limit).execute();
        return rows.map((row): EntityRef => ({ moduleId: "maintenance", entityType, entityId: row.id }));
      }),
    );
    return groups.flat().slice(0, page.limit);
  },
};
