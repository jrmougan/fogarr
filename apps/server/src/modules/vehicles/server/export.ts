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
    exportTable({ table: "vehicles_driver", as: "drivers", columns: ["id", "vehicleId", "memberId", "isPrimary", "createdAt", "updatedAt"] }),
    exportTable({
      table: "vehicles_odometer_reading",
      as: "odometerReadings",
      columns: ["id", "vehicleId", "readingDate", "odometerKm", "source", "sourceType", "sourceId", "previousFinalKm", "note", "createdByMemberId", "createdAt", "updatedAt"],
      omit: { clientInputHash: "huella interna para reconocer reenvíos" },
    }),
    exportTable({
      table: "vehicles_refuel",
      as: "refuels",
      entity: "refuel",
      columns: ["id", "vehicleId", "refuelDate", "energyKind", "quantityMilli", "amountCents", "unitPriceMillis", "odometerKm", "isFullTank", "missedPrevious", "chargeKind", "station", "notes", "createdByMemberId", "createdAt", "updatedAt"],
      omit: { clientInputHash: "huella interna para reconocer reenvíos" },
    }),
    exportTable({
      table: "vehicles_service_plan",
      as: "servicePlans",
      entity: "servicePlan",
      columns: ["id", "vehicleId", "title", "intervalKm", "intervalMonths", "baselineDate", "baselineOdometerKm", "isBaselineEstimated", "lastDoneDate", "lastDoneOdometerKm", "isActive", "notes", "createdByMemberId", "createdAt", "updatedAt"],
      omit: { cycleNumber: "contador interno de los recordatorios", reminderDueDate: "copia interna de la fecha del recordatorio" },
    }),
    exportTable({
      table: "vehicles_service_record",
      as: "serviceRecords",
      entity: "serviceRecord",
      columns: ["id", "vehicleId", "kind", "serviceDate", "odometerKm", "title", "issueId", "workshopContactId", "isSelfService", "description", "amountCents", "warrantyUntilDate", "warrantyUntilKm", "needsReview", "createdByMemberId", "createdAt", "updatedAt"],
      omit: { sourceReminderId: "referencia interna al recordatorio que la creó" },
    }),
    exportTable({ table: "vehicles_service_record_plan", as: "serviceRecordPlans", columns: ["id", "serviceRecordId", "servicePlanId", "createdAt", "updatedAt"] }),
    exportTable({
      table: "vehicles_inspection",
      as: "inspections",
      entity: "inspection",
      columns: ["id", "vehicleId", "inspectionDate", "result", "validUntilDate", "recheckByDate", "stationContactId", "reportNumber", "odometerKm", "defects", "amountCents", "createdByMemberId", "createdAt", "updatedAt"],
    }),
    exportTable({
      table: "vehicles_insurance_policy",
      as: "insurancePolicies",
      entity: "insurancePolicy",
      columns: ["id", "vehicleId", "insurerContactId", "policyNumber", "coverage", "excessCents", "paidOn", "startDate", "endDate", "amountCents", "paymentFrequency", "autoRenews", "policyholderMemberId", "assistanceContactId", "previousPolicyId", "notes", "createdByMemberId", "createdAt", "updatedAt"],
    }),
    exportTable({
      table: "vehicles_issue",
      as: "issues",
      entity: "issue",
      columns: ["id", "vehicleId", "title", "description", "occurredDate", "odometerKm", "severity", "status", "resolvedDate", "createdByMemberId", "createdAt", "updatedAt"],
      omit: { clientInputHash: "huella interna para reconocer reenvíos" },
    }),
    exportTable({
      table: "vehicles_tax_payment",
      as: "taxPayments",
      entity: "taxPayment",
      columns: ["id", "vehicleId", "taxKey", "year", "amountCents", "isAmountEstimated", "dueDate", "paidOn", "municipality", "notes", "createdByMemberId", "createdAt", "updatedAt"],
    }),
    exportTable({
      table: "vehicles_fine",
      as: "fines",
      entity: "fine",
      columns: ["id", "vehicleId", "offenseDate", "notifiedOn", "authority", "referenceNumber", "description", "location", "fullAmountCents", "reducedAmountCents", "reducedUntilDate", "pointsDeducted", "driverMemberId", "status", "paidOn", "amountCents", "notes", "createdByMemberId", "createdAt", "updatedAt"],
    }),
    exportTable({
      table: "vehicles_other_cost",
      as: "otherCosts",
      entity: "otherCost",
      columns: ["id", "vehicleId", "kind", "costDate", "description", "amountCents", "odometerKm", "createdByMemberId", "createdAt", "updatedAt"],
    }),
  ],
});
