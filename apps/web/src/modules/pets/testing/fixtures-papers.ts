import type { ServiceRecordDetail } from "@fogarr/module-pets/client/use-service-form";
import type { CareSheet, CostSummary, HealthRecord, InsurancePolicy } from "@fogarr/module-pets/domain/types";
import { daysFromToday, pet, visitCost } from "./fixtures";

// Datos de los seguros, los servicios y los imprimibles.

const audit = { createdByMemberId: "m1", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", canUpdate: true, canDelete: true, documentCount: 0, expenseDocumentCount: 0 };

export const policy = (overrides: Partial<InsurancePolicy> = {}): InsurancePolicy => ({
  id: "po1",
  insurerName: "Seguros Sol",
  insurerContactId: null,
  insurerContact: null,
  policyNumber: "A-1",
  type: "LIABILITY",
  startDate: null,
  renewalDate: daysFromToday(40),
  premiumCents: 2_550,
  paymentFrequency: "MONTHLY",
  coverageLimitCents: null,
  deductibleCents: null,
  claimsPhone: "900 111 222",
  autoRenews: true,
  status: "ACTIVE",
  notes: null,
  pets: [{ id: "p1", name: "Nube" }],
  documentAttachmentIds: [],
  ...audit,
  ...overrides,
});

export const service = (overrides: Partial<ServiceRecordDetail> = {}): ServiceRecordDetail => ({
  id: "se1",
  petId: "p1",
  petName: "Nube",
  policyId: null,
  kind: "GROOMING",
  title: "Peluquería",
  startDate: "2026-12-01",
  endDate: null,
  cancelledOn: null,
  canCancel: false,
  contactId: null,
  contact: null,
  notes: null,
  receiptAttachmentIds: [],
  cost: null,
  ...audit,
  ...overrides,
});
export const linkedCost = () =>
  visitCost({ source: { moduleId: "pets", entityType: "serviceRecord", entityId: "se1" }, status: "LINKED", link: { moduleId: "expenses", entityType: "expense", entityId: "e1", href: "/h/h1/expenses/e1", editHref: "/h/h1/expenses/e1/edit", splitSummary: "A partes iguales" } as never });

export const costSummary = (overrides: Partial<CostSummary> = {}): CostSummary => ({ currency: "EUR", from: null, to: null, totalCents: 0, pets: [], sharedCents: 0, otherCents: 0, ...overrides });
export const healthRecord = (overrides: Partial<HealthRecord> = {}): HealthRecord => ({ pet: pet(), vaccinations: [], dewormings: [], medications: [], truncated: false, ...overrides });
export const careSheet = (overrides: Partial<CareSheet> = {}): CareSheet => ({ pet: pet(), diet: null, careTasks: [], medications: [], insurance: [], ...overrides });
