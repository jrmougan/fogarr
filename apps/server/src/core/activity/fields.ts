// Cómo se enseña cada campo de `core_activity.changes` (RF-NUC-112). La clave es
// `<propietario>.<entidad>`, los dos primeros segmentos del evento, y el orden es el de la lista.
//
// El nombre del campo sale de `<propietario>.activity.field.<campo>`. Lo que no está aquí NO se
// enseña; `details.test.ts` recorre los servicios y falla si uno emite un campo que falta. Un
// identificador que el núcleo no sabe nombrar (un contacto, una categoría) y un texto largo van
// como `changed`: se dice que cambió, sin su valor.

export type FieldFormat =
  | "text"
  | "number"
  | "cents"
  | "date"
  | "instant"
  | "boolean"
  | "member"
  | "members"
  /** Un emoji se enseña; el nombre de un icono, no. */
  | "icon"
  /** Céntimos por miembro: una línea por cada uno. */
  | "centsByMember"
  /** Solo que ha cambiado. */
  | "changed"
  /** Ni se nombra: es información interna. */
  | "hidden"
  /** Prefijo i18n de las etiquetas de sus valores. */
  | { labels: string };

export const ACTIVITY_FIELDS: Readonly<Record<string, Readonly<Record<string, FieldFormat>>>> = {
  "core.household": { name: "text", icon: "icon", timezone: "text", locale: { labels: "core.activity.locale" } },
  // Sirven para decidir quién ve la entrada de un documento ya borrado.
  "core.document": { kind: "hidden", subject: "hidden" },

  "expenses.expense": {
    description: "text",
    amountCents: "cents",
    date: "date",
    paidByMemberId: "member",
    categoryId: "changed",
    splitStrategy: { labels: "expenses.strategy" },
    hasReceiptImage: "boolean",
    receiptLineCount: "number",
    balanceByMember: "centsByMember",
  },
  "expenses.settlement": {
    status: { labels: "expenses.status" },
    amountCents: "cents",
    date: "date",
    method: { labels: "expenses.method" },
    note: "text",
    rejectionReason: "text",
  },
  "expenses.memberProfile": { guardians: "members" },
  "expenses.budget": { amountCents: "cents" },
  "expenses.recurringSeries": {
    status: { labels: "expenses.recurring.status" },
    description: "text",
    amountCents: "cents",
    paidByMemberId: "member",
    categoryId: "changed",
    splitStrategy: { labels: "expenses.strategy" },
    every: "number",
    unit: { labels: "expenses.activity.unit" },
    endDate: "date",
    nextRunDate: "date",
  },

  "lists.list": { name: "text", description: "changed", icon: "icon", color: "changed", visibility: { labels: "lists.activity.visibility" } },

  "maintenance.task": {
    title: "text",
    description: "changed",
    propertyId: "changed",
    assetId: "changed",
    roomId: "changed",
    priority: { labels: "maintenance.priority" },
    nextDueDate: "date",
    recurrenceEvery: "number",
    recurrenceUnit: { labels: "maintenance.activity.unit" },
    recurrenceAnchor: { labels: "maintenance.activity.anchor" },
    leadTimes: "changed",
    assigneeMode: { labels: "maintenance.assigneeMode" },
    assigneeMemberIds: "members",
    rotationMemberIds: "members",
    estimatedMinutes: "number",
    requiresProfessional: "boolean",
    contactId: "changed",
    supplyCount: "number",
    checklistCount: "number",
    reason: "text",
  },
  "maintenance.intervention": { title: "text", kind: { labels: "maintenance.interventionKind" }, performedOn: "date", performedByMemberId: "member" },
  "maintenance.issue": {
    title: "text",
    description: "changed",
    status: { labels: "maintenance.issueStatus" },
    severity: { labels: "maintenance.issueSeverity" },
    propertyId: "changed",
    assetId: "changed",
    roomId: "changed",
    assignedToMemberId: "member",
    contactId: "changed",
    appointmentAt: "instant",
    isUnderWarranty: "boolean",
  },
  "maintenance.contract": {
    kind: { labels: "maintenance.contractKind" },
    startDate: "date",
    renewalDate: "date",
    autoRenews: "boolean",
    termMonths: "number",
    noticeDays: "number",
    commitmentEndDate: "date",
    billingPeriod: { labels: "maintenance.billingPeriod" },
  },

  "vehicles.vehicle": { name: "text", type: { labels: "vehicles.type" }, fuelType: { labels: "vehicles.fuel" }, nextInspectionDate: "date" },
  "vehicles.issue": { status: { labels: "vehicles.issueStatus" } },
};
