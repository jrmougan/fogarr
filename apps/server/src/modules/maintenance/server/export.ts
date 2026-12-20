import { exportTable, tableExporter } from "@/core/export";

// Exportación de Mantenimiento (RF-MAN-53, RF-NUC-134): `maintenance.json`.

export const maintenanceExporter = tableExporter({
  formatVersion: 1,
  tables: [
    exportTable({
      table: "maintenance_property",
      as: "properties",
      entity: "property",
      columns: [
        "id", "name", "kind", "tenure", "isDefault", "addressLine", "postalCode", "city", "country", "surfaceM2", "builtYear", "cadastralRef",
        "notes", "sortOrder", "archivedAt", "createdByMemberId", "createdAt", "updatedAt",
      ],
    }),
  ],
});
