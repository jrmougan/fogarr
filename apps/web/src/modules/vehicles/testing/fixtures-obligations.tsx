import type { FineDetail, OtherCostDetail, TaxPaymentDetail } from "@fogarr/module-vehicles/contract";
import type { Issue } from "@fogarr/module-vehicles/domain/types";
import { daysFromToday, TODAY } from "./fixtures";

// Muestras de averías, impuesto, multas y otros costes.

const audit = { createdByMemberId: "m1", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", canUpdate: true, canDelete: true };

export const issue = (overrides: Partial<Issue> = {}): Issue => ({
  id: "a1",
  vehicleId: "v1",
  title: "No enciende el faro",
  description: null,
  occurredDate: daysFromToday(-3),
  odometerKm: null,
  severity: "MEDIUM",
  status: "OPEN",
  resolvedDate: null,
  repairs: [],
  photoAttachmentIds: [],
  ...audit,
  ...overrides,
});

export const tax = (overrides: Partial<TaxPaymentDetail> = {}): TaxPaymentDetail => ({
  id: "t1",
  vehicleId: "v1",
  year: 2026,
  amountCents: 12_000,
  isAmountEstimated: false,
  dueDate: daysFromToday(10),
  paidOn: null,
  municipality: null,
  notes: null,
  receiptAttachmentIds: [],
  ...audit,
  cost: null,
  warnings: [],
  ...overrides,
});

export const fine = (overrides: Partial<FineDetail> = {}): FineDetail => ({
  id: "f1",
  vehicleId: "v1",
  offenseDate: daysFromToday(-12),
  notifiedOn: daysFromToday(-5),
  authority: null,
  referenceNumber: null,
  description: "Exceso de velocidad",
  location: null,
  fullAmountCents: 10_000,
  reducedAmountCents: 5_000,
  reducedUntilDate: daysFromToday(-2),
  pointsDeducted: 0,
  driverMemberId: null,
  status: "PENDING",
  paidOn: null,
  amountCents: null,
  notes: null,
  documentAttachmentIds: [],
  ...audit,
  cost: null,
  warnings: [],
  ...overrides,
});

export const otherCost = (overrides: Partial<OtherCostDetail> = {}): OtherCostDetail => ({ id: "o9", vehicleId: "v1", kind: "PARKING", costDate: TODAY, description: "Aparcamiento", amountCents: 450, odometerKm: null, receiptAttachmentIds: [], ...audit, cost: null, warnings: [], ...overrides });
