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
    exportTable({ table: "pets_weight_entry", as: "weights", columns: ["id", "petId", "measuredOn", "weightGrams", "visitId", "notes", "recordedByMemberId", "createdAt", "updatedAt"] }),
    exportTable({
      table: "pets_care_plan",
      as: "carePlans",
      entity: "carePlan",
      columns: [
        "id", "petId", "kind", "name", "templateKey", "intervalValue", "intervalUnit", "isRequired", "baselineDoneOn", "manualDueDate", "lastDoneOn", "nextDueDate",
        "leadTimeDays", "isActive", "notes", "createdByMemberId", "createdAt", "updatedAt",
      ],
    }),
    exportTable({
      table: "pets_vaccination",
      as: "vaccinations",
      entity: "vaccination",
      columns: [
        "id", "petId", "administeredOn", "name", "targets", "productName", "manufacturer", "batchNumber", "validUntilDate", "carePlanId", "visitId", "contactId",
        "administeredBy", "notes", "createdByMemberId", "createdAt", "updatedAt",
      ],
    }),
    exportTable({
      table: "pets_deworming",
      as: "dewormings",
      entity: "deworming",
      columns: ["id", "petId", "administeredOn", "type", "productName", "form", "weightGrams", "protectedUntilDate", "carePlanId", "visitId", "contactId", "notes", "createdByMemberId", "createdAt", "updatedAt"],
    }),
    exportTable({
      table: "pets_vet_visit",
      as: "vetVisits",
      entity: "vetVisit",
      columns: [
        "id", "petId", "status", "visitDate", "startsAt", "reason", "reasonText", "contactId", "vetName", "diagnosis", "notes", "followUpDate", "carePlanId",
        "createdByMemberId", "createdAt", "updatedAt",
      ],
    }),
    exportTable({
      table: "pets_medication",
      as: "medications",
      entity: "medication",
      columns: [
        "id", "petId", "name", "reason", "dose", "route", "schedule", "timesOfDay", "intervalHours", "intervalDays", "startDate", "firstDoseAt", "endDate", "withFood",
        "instructions", "status", "visitId", "createdByMemberId", "createdAt", "updatedAt",
      ],
      omit: { nextDoseAt: "copia interna de la hora del próximo recordatorio" },
    }),
    exportTable({ table: "pets_medication_dose", as: "medicationDoses", columns: ["id", "petId", "medicationId", "scheduledAt", "status", "loggedAt", "loggedByMemberId", "notes", "createdAt", "updatedAt"] }),
    exportTable({
      table: "pets_care_task",
      as: "careTasks",
      entity: "careTask",
      columns: ["id", "petId", "kind", "title", "daysOfWeek", "timesOfDay", "assignment", "notifyAfterMinutes", "showInCalendar", "isActive", "createdByMemberId", "createdAt", "updatedAt"],
    }),
    exportTable({ table: "pets_care_task_assignee", as: "careTaskAssignees", columns: ["id", "careTaskId", "memberId", "createdAt", "updatedAt"] }),
    exportTable({ table: "pets_care_log", as: "careLogs", columns: ["id", "petId", "careTaskId", "kind", "title", "forDate", "slot", "status", "loggedAt", "loggedByMemberId", "notes", "undoneAt", "createdAt", "updatedAt"] }),
    exportTable({
      table: "pets_insurance_policy",
      as: "insurancePolicies",
      entity: "insurancePolicy",
      columns: ["id", "insurerName", "insurerContactId", "policyNumber", "type", "startDate", "renewalDate", "premiumCents", "paymentFrequency", "coverageLimitCents", "deductibleCents", "claimsPhone", "autoRenews", "status", "notes", "createdByMemberId", "createdAt", "updatedAt"],
    }),
    exportTable({
      table: "pets_insurance_policy_pet",
      as: "insurancePolicyPets",
      columns: ["id", "policyId", "petId", "createdAt", "updatedAt"],
    }),
    exportTable({
      table: "pets_diet",
      as: "diets",
      columns: ["id", "petId", "foodName", "brand", "foodType", "dailyAmountGrams", "mealsPerDay", "mealTimes", "supplyId", "startDate", "endDate", "notes", "createdByMemberId", "createdAt", "updatedAt"],
    }),
    exportTable({
      table: "pets_supply",
      as: "supplies",
      entity: "supply",
      columns: ["id", "petId", "name", "brand", "category", "packageQuantity", "packageUnit", "dailyConsumption", "restockMode", "restockIntervalDays", "leadDays", "lastPurchasedOn", "estimatedRunOutDate", "usualPriceCents", "shopContactId", "isActive", "createdByMemberId", "createdAt", "updatedAt"],
      omit: { restockRequestedAt: "estado interno de la propuesta de compra" },
    }),
    exportTable({
      table: "pets_supply_purchase",
      as: "supplyPurchases",
      entity: "supplyPurchase",
      columns: ["id", "supplyId", "purchasedOn", "packages", "coverageDays", "notes", "createdByMemberId", "createdAt", "updatedAt"],
    }),
    exportTable({
      table: "pets_service_record",
      as: "serviceRecords",
      entity: "serviceRecord",
      columns: ["id", "petId", "policyId", "kind", "title", "startDate", "endDate", "cancelledOn", "contactId", "notes", "createdByMemberId", "createdAt", "updatedAt"],
    }),
  ],
});
