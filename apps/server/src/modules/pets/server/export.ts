import { exportTable, tableExporter } from "@/core/export";

// Exportación de Mascotas (RF-MAS-125, RF-NUC-134): `pets.json`.

export const petsExporter = tableExporter({
  formatVersion: 1,
  tables: [
    exportTable({
      table: "pets_pet",
      as: "pets",
      entity: "pet",
      columns: [
        "id", "name", "speciesKey", "speciesCustom", "breed", "sex", "isNeutered", "birthDate", "isBirthDateApproximate", "arrivalDate",
        "description", "status", "statusDate", "microchipNumber", "microchipDate", "microchipLocation", "passportNumber", "registryName",
        "registryNumber", "allergies", "chronicConditions", "notes", "targetWeightGrams", "primaryCarerMemberId", "primaryVetContactId", "archivedAt",
        "createdByMemberId", "createdAt", "updatedAt",
      ],
    }),
  ],
});
