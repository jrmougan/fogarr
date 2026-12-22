import type { SupplyPurchaseDetail } from "@fogarr/module-pets/client/use-supply-form";
import type { Diet, Supply } from "@fogarr/module-pets/domain/types";
import { TODAY } from "./fixtures";

// Suministros, compras y dietas de las pruebas de las pantallas.

const audit = { createdByMemberId: "m1", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", canUpdate: true, canDelete: true, documentCount: 0, expenseDocumentCount: 0 };

/** Un saco de 12 kg del que se gastan 400 g al día: dura 30. */
export const supply = (overrides: Partial<Supply> = {}): Supply => ({
  id: "s1",
  petId: "p1",
  petName: "Nube",
  name: "Pienso A",
  brand: null,
  category: "FOOD",
  packageQuantity: 12_000,
  packageUnit: "GRAM",
  dailyConsumption: 400,
  restockMode: "ESTIMATED",
  restockIntervalDays: null,
  leadDays: 7,
  lastPurchasedOn: null,
  estimatedRunOutDate: null,
  restockOn: null,
  usualPriceCents: null,
  shopContactId: null,
  shopContact: null,
  isActive: true,
  pendingProposalId: null,
  canRequestRestock: true,
  ...audit,
  ...overrides,
});

export const purchase = (overrides: Partial<SupplyPurchaseDetail> = {}): SupplyPurchaseDetail => ({ id: "sp1", supplyId: "s1", supplyName: "Pienso A", petId: "p1", purchasedOn: TODAY, packages: 1, notes: null, receiptAttachmentIds: [], cost: null, ...audit, ...overrides });

export const diet = (overrides: Partial<Diet> = {}): Diet => ({ id: "d1", petId: "p1", foodName: "Pienso A", brand: null, foodType: "DRY", dailyAmountGrams: 400, mealsPerDay: 2, mealTimes: ["08:00", "20:00"], supplyId: null, supplyName: null, startDate: "2026-11-01", endDate: null, notes: null, ...audit, ...overrides });

export const proposal = (overrides: Record<string, unknown> = {}) => ({ id: "lp1", source: { moduleId: "pets", entityType: "supply", entityId: "s1" }, text: "Pienso A", quantity: null, note: null, status: "PENDING", item: null, createdByMemberId: null, decidedByMemberId: null, decidedAt: null, createdAt: "2026-12-20T04:00:00.000Z", ...overrides });
export const targets = [
  { listId: "l1", name: "Compra", isDefault: true },
  { listId: "l2", name: "Farmacia", isDefault: false },
];
