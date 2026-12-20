import { exportTable, tableExporter } from "@/core/export";

// Exportación de Vehículos (RF-VEH-43, RF-NUC-134): `vehicles.json`.

export const vehiclesExporter = tableExporter({
  formatVersion: 1,
  tables: [
    exportTable({
      table: "vehicles_vehicle",
      as: "vehicles",
      entity: "vehicle",
      columns: [
        "id", "name", "type", "make", "model", "trim", "modelYear", "color", "plate", "vin", "registrationCountry", "firstRegistrationDate",
        "fuelType", "environmentalLabel", "displacementCc", "powerKw", "fiscalHorsepower", "tankCapacityMl", "batteryCapacityWh",
        "homeElectricityPriceMillis", "tracksOdometer", "tracksEnergy", "hasInspection", "hasInsurance", "hasTax", "isInspectionExempt",
        "isTaxExempt", "nextInspectionDate", "nextInspectionSource", "currentOdometerKm", "currentOdometerDate", "estimatedAnnualKm",
        "ownershipKind", "purchaseDate", "purchasePriceCents", "purchaseOdometerKm", "estimatedValueCents", "estimatedValueDate",
        "disposalDate", "salePriceCents", "quickFacts", "notes", "archivedAt", "archiveReason", "createdByMemberId", "createdAt", "updatedAt",
      ],
    }),
  ],
});
