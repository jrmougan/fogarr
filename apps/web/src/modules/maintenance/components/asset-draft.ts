import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { toCents } from "@fogarr/core/lib/money";
import { suggestCategory } from "@fogarr/module-maintenance/domain/catalogs";
import type { Asset, CreateAssetInput, UpdateAssetInput } from "@fogarr/module-maintenance/domain/types";
import { proposeLegalWarranty } from "@fogarr/module-maintenance/domain/warranty";
import { changedFields, newLine, wholeNumber } from "./task-draft";

// Formulario de un elemento del inventario: del borrador a la entrada de la API.

export interface SpecLine {
  key: string;
  label: string;
  value: string;
}
export const newSpec = (label = "", value = ""): SpecLine => ({ key: newLine().key, label, value });

export interface AssetDraft {
  name: string;
  categoryKey: string;
  /** Elegida a mano: escribir el nombre ya no la cambia (F-01). */
  categoryTouched: boolean;
  propertyId: string;
  roomId: string;
  brand: string;
  model: string;
  serialNumber: string;
  purchaseDate: string;
  priceText: string;
  purchasedFrom: string;
  contactId: string | null;
  installedOn: string;
  expectedLife: string;
  manualUrl: string;
  specs: readonly SpecLine[];
  notes: string;
  /** Guardar también la garantía legal propuesta (RF-MAN-13 b). */
  legalWarranty: boolean;
  warrantyEnd: string;
  warrantyEndTouched: boolean;
}

export const newAssetDraft = (preset: { propertyId?: string | undefined; categoryKey?: string | undefined; roomId?: string | null | undefined } = {}): AssetDraft => ({
  name: "",
  categoryKey: preset.categoryKey ?? "other",
  categoryTouched: preset.categoryKey !== undefined,
  propertyId: preset.propertyId ?? "",
  roomId: preset.roomId ?? "",
  brand: "",
  model: "",
  serialNumber: "",
  purchaseDate: "",
  priceText: "",
  purchasedFrom: "",
  contactId: null,
  installedOn: "",
  expectedLife: "",
  manualUrl: "",
  specs: [],
  notes: "",
  legalWarranty: true,
  warrantyEnd: "",
  warrantyEndTouched: false,
});

export function assetToDraft(asset: Asset, decimal: string): AssetDraft {
  return {
    name: asset.name,
    categoryKey: asset.categoryKey,
    categoryTouched: true,
    propertyId: asset.propertyId,
    roomId: asset.roomId ?? "",
    brand: asset.brand ?? "",
    model: asset.model ?? "",
    serialNumber: asset.serialNumber ?? "",
    purchaseDate: asset.purchaseDate ?? "",
    priceText: asset.purchasePriceCents === null ? "" : `${Math.trunc(asset.purchasePriceCents / 100)}${decimal}${String(asset.purchasePriceCents % 100).padStart(2, "0")}`,
    purchasedFrom: asset.purchasedFrom ?? "",
    contactId: asset.contactId,
    installedOn: asset.installedOn ?? "",
    expectedLife: asset.expectedLifeYears === null ? "" : String(asset.expectedLifeYears),
    manualUrl: asset.manualUrl ?? "",
    specs: asset.specs.map((spec) => newSpec(spec.label, spec.value)),
    notes: asset.notes ?? "",
    legalWarranty: false,
    warrantyEnd: "",
    warrantyEndTouched: true,
  };
}

/** Escribir el nombre preselecciona la categoría mientras nadie la haya elegido. */
export function withName(draft: AssetDraft, name: string, labels: ReadonlyArray<{ key: string; label: string }>): AssetDraft {
  return draft.categoryTouched ? { ...draft, name } : { ...draft, name, categoryKey: suggestCategory(name, labels) ?? "other" };
}

/** Garantía legal que se guardaría: la propuesta, con el fin que se haya corregido. */
export function warrantyOf(draft: AssetDraft, legalMonths: number): { startDate: PlainDate; endDate: string } | null {
  if (!isPlainDate(draft.purchaseDate)) return null;
  const proposal = proposeLegalWarranty(draft.purchaseDate, legalMonths);
  return proposal && { ...proposal, ...(draft.warrantyEndTouched ? { endDate: draft.warrantyEnd } : {}) };
}

/** Precio tecleado, en céntimos; `null` si no es un importe válido. */
export function priceCents(text: string): number | null {
  try {
    const cents = toCents(text.trim());
    return cents >= 0 && cents <= 2_147_483_647 ? cents : null;
  } catch {
    return null;
  }
}

export type AssetDraftError = "name" | "purchaseDate" | "installedOn" | "price" | "life" | "manualUrl" | "specs" | "warranty";

const optionalDate = (value: string) => value === "" || isPlainDate(value);

export function assetDraftError(draft: AssetDraft, legalMonths: number): AssetDraftError | null {
  if (draft.name.trim() === "") return "name";
  if (!optionalDate(draft.purchaseDate)) return "purchaseDate";
  if (!optionalDate(draft.installedOn)) return "installedOn";
  if (draft.priceText.trim() !== "" && priceCents(draft.priceText) === null) return "price";
  if (draft.expectedLife.trim() !== "" && wholeNumber(draft.expectedLife, 1, 200) === null) return "life";
  if (draft.manualUrl.trim() !== "" && !/^https?:\/\/\S+$/i.test(draft.manualUrl.trim())) return "manualUrl";
  if (draft.specs.some((spec) => (spec.label.trim() === "") !== (spec.value.trim() === ""))) return "specs";
  const warranty = draft.legalWarranty ? warrantyOf(draft, legalMonths) : null;
  return warranty && (!isPlainDate(warranty.endDate) || warranty.endDate < warranty.startDate) ? "warranty" : null;
}

/** `withPrice`: sin permiso para ver importes no se envía el precio, que el servidor rechazaría. */
function fields(draft: AssetDraft, withPrice: boolean) {
  return {
    name: draft.name.trim(),
    ...(draft.propertyId ? { propertyId: draft.propertyId } : {}),
    roomId: draft.roomId || null,
    categoryKey: draft.categoryKey,
    brand: draft.brand.trim() || null,
    model: draft.model.trim() || null,
    serialNumber: draft.serialNumber.trim() || null,
    purchaseDate: draft.purchaseDate || null,
    ...(withPrice ? { purchasePriceCents: draft.priceText.trim() === "" ? null : priceCents(draft.priceText) } : {}),
    purchasedFrom: draft.purchasedFrom.trim() || null,
    contactId: draft.contactId,
    installedOn: draft.installedOn || null,
    expectedLifeYears: draft.expectedLife.trim() === "" ? null : Number(draft.expectedLife),
    manualUrl: draft.manualUrl.trim() || null,
    specs: draft.specs.filter((spec) => spec.label.trim() !== "").map((spec) => ({ label: spec.label.trim(), value: spec.value.trim() })),
    notes: draft.notes.trim() || null,
  };
}

export function assetCreateInput(draft: AssetDraft, options: { legalMonths: number; withPrice: boolean }): CreateAssetInput {
  const warranty = draft.legalWarranty ? warrantyOf(draft, options.legalMonths) : null;
  return { ...fields(draft, options.withPrice), ...(warranty ? { warranty: { kind: "LEGAL" as const, ...warranty } } : {}) };
}

export const assetUpdateInput = (draft: AssetDraft, original: AssetDraft, withPrice: boolean): UpdateAssetInput => changedFields(fields(draft, withPrice), fields(original, withPrice));
