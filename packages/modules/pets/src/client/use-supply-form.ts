import { useState } from "react";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { daysCovered, runOutAfter, type SupplyRule } from "../domain/supply-forecast";
import { PET_RESTOCK_MODES, PET_SUPPLY_CATEGORIES, type CreateSupplyInput, type PetRestockMode, type PetSupplyCategory, type Supply, type UpdateSupplyInput } from "../domain/types";
import { amountText, parseAmount } from "./amount-text";
import { changedValues, presentValues, textOrNull } from "./form-values";
import { MAX_DAILY, packageDraft, parsePackage, parseWhole, storedUnit, type PackageUnit } from "./supply-amounts";

export type { SupplyPurchaseDetail } from "../contract/schemas";

// Formulario de un suministro (RF-MAS-91) sin interfaz, común a la web y la aplicación. Solo pide lo que
// usa el modo elegido; lo que no se pide no se envía, así que al editar no se pierde.

/** Pienso primero. La arena no se le propone a un perro: queda al final, disponible. `species`: las de sus mascotas. */
export function orderedSupplyCategories(species: readonly string[]): PetSupplyCategory[] {
  const onlyDogs = species.length > 0 && species.every((key) => key === "dog");
  return onlyDogs ? [...PET_SUPPLY_CATEGORIES.filter((category) => category !== "LITTER"), "LITTER"] : [...PET_SUPPLY_CATEGORIES];
}

export interface SupplyDraft {
  /** `null`: de todas las mascotas. */
  petId: string | null;
  name: string;
  brand: string;
  category: PetSupplyCategory;
  restockMode: PetRestockMode;
  packageText: string;
  packageUnit: PackageUnit;
  /** En gramos, mililitros o unidades al día. */
  daily: string;
  intervalDays: string;
  leadDays: string;
  price: string;
  shopContactId: string | null;
  isActive: boolean;
}
export type SupplyProblem = "name" | "package" | "daily" | "intervalDays" | "leadDays" | "price";

const DEFAULT_LEAD_DAYS = 7;

export const newSupplyDraft = (petId: string | null): SupplyDraft => ({
  petId,
  name: "",
  brand: "",
  category: "FOOD",
  restockMode: "ESTIMATED",
  packageText: "",
  packageUnit: "KILOGRAM",
  daily: "",
  intervalDays: "",
  leadDays: String(DEFAULT_LEAD_DAYS),
  price: "",
  shopContactId: null,
  isActive: true,
});
export const supplyToDraft = (supply: Supply, decimal: string): SupplyDraft => ({
  petId: supply.petId,
  name: supply.name,
  brand: supply.brand ?? "",
  category: isKnownValue(PET_SUPPLY_CATEGORIES, supply.category) ? supply.category : "OTHER",
  restockMode: isKnownValue(PET_RESTOCK_MODES, supply.restockMode) ? supply.restockMode : "MANUAL",
  ...packageDraft(supply.packageQuantity, supply.packageUnit, decimal),
  daily: supply.dailyConsumption === null ? "" : String(supply.dailyConsumption),
  intervalDays: supply.restockIntervalDays === null ? "" : String(supply.restockIntervalDays),
  leadDays: String(supply.leadDays),
  price: amountText(supply.usualPriceCents, decimal),
  shopContactId: supply.shopContactId,
  isActive: supply.isActive,
});

const packageOf = (draft: SupplyDraft) => parsePackage(draft.packageText, draft.packageUnit);
const dailyOf = (draft: SupplyDraft) => parseWhole(draft.daily, 1, MAX_DAILY);
const intervalOf = (draft: SupplyDraft) => parseWhole(draft.intervalDays, 1, 3_650);
const leadOf = (draft: SupplyDraft) => parseWhole(draft.leadDays, 0, 365);

export function supplyProblem(draft: SupplyDraft): SupplyProblem | null {
  if (draft.name.trim() === "") return "name";
  if (draft.restockMode === "ESTIMATED") {
    if (packageOf(draft) === null) return "package";
    if (dailyOf(draft) === null) return "daily";
  }
  if (draft.restockMode === "FIXED_INTERVAL" && intervalOf(draft) === null) return "intervalDays";
  if (draft.restockMode !== "MANUAL" && leadOf(draft) === null) return "leadDays";
  return draft.price.trim() !== "" && parseAmount(draft.price) === null ? "price" : null;
}

/** Lo que pide cada modo, y nada más. */
const modeFields = (draft: SupplyDraft): UpdateSupplyInput => ({
  restockMode: draft.restockMode,
  ...(draft.restockMode === "ESTIMATED" ? { packageQuantity: packageOf(draft), packageUnit: storedUnit(draft.packageUnit), dailyConsumption: dailyOf(draft) } : {}),
  ...(draft.restockMode === "FIXED_INTERVAL" ? { restockIntervalDays: intervalOf(draft) } : {}),
  ...(draft.restockMode === "MANUAL" ? {} : { leadDays: leadOf(draft) ?? DEFAULT_LEAD_DAYS }),
});
const fields = (draft: SupplyDraft): UpdateSupplyInput => ({
  petId: draft.petId,
  name: draft.name.trim(),
  brand: textOrNull(draft.brand),
  category: draft.category,
  ...modeFields(draft),
  usualPriceCents: draft.price.trim() === "" ? null : parseAmount(draft.price),
  shopContactId: draft.shopContactId,
});

export const supplyCreateInput = (draft: SupplyDraft): CreateSupplyInput => ({ ...presentValues(fields(draft)), name: draft.name.trim(), category: draft.category, restockMode: draft.restockMode, packageUnit: storedUnit(draft.packageUnit) });
/** Solo lo que cambia. Sin permiso para ver importes, el precio llega vacío y, como no se enseña, no cambia. */
export function supplyUpdateInput(draft: SupplyDraft, supply: Supply): UpdateSupplyInput {
  const saved = supplyToDraft(supply, ".");
  return changedValues<UpdateSupplyInput>({ ...fields(draft), isActive: draft.isActive }, { ...fields(saved), isActive: saved.isActive });
}

/** Lo que dura un envase y cuándo se acabaría comprándolo hoy; `null` si falta algo o no hay aviso. */
export function supplyPreview(draft: SupplyDraft, today: PlainDate): { days: number; runOutOn: PlainDate } | null {
  const rule: SupplyRule = { restockMode: draft.restockMode, packageQuantity: packageOf(draft), dailyConsumption: dailyOf(draft), restockIntervalDays: intervalOf(draft) };
  const days = daysCovered(rule, 1);
  const runOutOn = runOutAfter(rule, null, { purchasedOn: today, packages: 1 });
  return days === null || runOutOn === null ? null : { days, runOutOn };
}

export function useSupplyForm({ today, decimal, petId, supply }: { today: PlainDate; decimal: string; petId: string | null; supply?: Supply | undefined }) {
  const [draft, setDraft] = useState(() => (supply ? supplyToDraft(supply, decimal) : newSupplyDraft(petId)));
  return { draft, set: (patch: Partial<SupplyDraft>) => setDraft((current) => ({ ...current, ...patch })), problem: supplyProblem(draft), preview: supplyPreview(draft, today) };
}
export type SupplyFormState = ReturnType<typeof useSupplyForm>;

/**
 * Cuándo se acabará con una compra más (RF-MAS-92 b). `null` si no se puede saber desde aquí: una compra
 * anterior a la última cambia la cuenta entera, y esa la hace el servidor.
 */
export function runOutWithPurchase(supply: Supply, purchasedOn: PlainDate, packages: number): PlainDate | null {
  if (supply.lastPurchasedOn !== null && purchasedOn < supply.lastPurchasedOn) return null;
  const { packageQuantity, dailyConsumption, restockIntervalDays } = supply;
  if (!isKnownValue(PET_RESTOCK_MODES, supply.restockMode)) return null;
  return runOutAfter({ restockMode: supply.restockMode, packageQuantity, dailyConsumption, restockIntervalDays }, supply.estimatedRunOutDate, { purchasedOn, packages });
}
