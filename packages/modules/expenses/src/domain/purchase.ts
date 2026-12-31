import { searchText } from "./categories";

// Datos de la compra de un gasto: comercio y ticket (docs/spec/02-gastos.md, RF-GAS-01 CA8). Puro.
// Son textos NO fiables (los lee un modelo de una foto o los teclea alguien): se limpian aquí, y
// no van ni a la actividad, ni a los avisos, ni al registro.

export const PURCHASE_FIELDS = ["merchantName", "merchantAddress", "merchantTaxId", "receiptNumber", "purchaseTime"] as const;
export type PurchaseField = (typeof PURCHASE_FIELDS)[number];

/** Longitud máxima de cada dato, en caracteres; los CHECK de la tabla dicen lo mismo. */
export const PURCHASE_MAX: Readonly<Record<PurchaseField, number>> = { merchantName: 120, merchantAddress: 200, merchantTaxId: 32, receiptNumber: 64, purchaseTime: 5 };

/** Hora local impresa en el ticket, `HH:MM`. */
export const PURCHASE_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export type Purchase = Record<PurchaseField, string | null>;
/** Lo que llega en una petición: `undefined` no toca ese dato; `null` o vacío lo quita. */
export type PurchaseInput = Partial<Record<PurchaseField, string | null | undefined>>;
/** Lo que hay en el formulario: siempre texto. */
export type PurchaseDraft = Record<PurchaseField, string>;

/** Un dato que no se admite. `data.field` dice cuál, nunca su contenido. */
export class PurchaseError extends Error {
  readonly code = "INVALID_PURCHASE";
  readonly data: { field: PurchaseField };

  constructor(field: PurchaseField) {
    super("Un dato de la compra no es válido");
    this.name = "PurchaseError";
    this.data = { field };
  }
}

export const EMPTY_PURCHASE: Purchase = { merchantName: null, merchantAddress: null, merchantTaxId: null, receiptNumber: null, purchaseTime: null };

/** Sin caracteres de control ni invisibles, en una línea y sin espacios de más; vacío es «no hay». */
function clean(value: string | null | undefined): string | null {
  return value?.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim() || null;
}

/** Aplica la petición sobre lo guardado. `null` entero lo quita todo; sin ningún dato devuelve `null`. */
export function applyPurchase(current: Purchase | null, input: PurchaseInput | null | undefined): Purchase | null {
  if (input === undefined) return current;
  if (input === null) return null;
  const next: Purchase = { ...(current ?? EMPTY_PURCHASE) };
  for (const field of PURCHASE_FIELDS) {
    if (input[field] === undefined) continue;
    const value = clean(input[field]);
    if (value !== null && (Array.from(value).length > PURCHASE_MAX[field] || (field === "purchaseTime" && !PURCHASE_TIME.test(value)))) throw new PurchaseError(field);
    next[field] = value;
  }
  return PURCHASE_FIELDS.some((field) => next[field] !== null) ? next : null;
}

export const samePurchase = (a: Purchase | null, b: Purchase | null): boolean => PURCHASE_FIELDS.every((field) => (a?.[field] ?? null) === (b?.[field] ?? null));

/** Lo que encuentra el filtro de texto (RF-GAS-07): comercio, dirección y número de ticket; el NIF, no. */
export function purchaseSearchText(purchase: Purchase | null): string | null {
  return searchText([purchase?.merchantName, purchase?.merchantAddress, purchase?.receiptNumber].filter(Boolean).join(" ")) || null;
}

const identifier = (value: string | null): string => (value ?? "").toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * ¿Es el mismo ticket? Mismo NIF y mismo número, se escriban con los separadores que se escriban. Sin uno
 * de los dos no se puede saber. La fecha y el importe los compara quien busca los candidatos.
 */
export function sameTicket(a: Pick<Purchase, "merchantTaxId" | "receiptNumber">, b: Pick<Purchase, "merchantTaxId" | "receiptNumber">): boolean {
  const [taxId, number] = [identifier(a.merchantTaxId), identifier(a.receiptNumber)];
  return taxId !== "" && number !== "" && taxId === identifier(b.merchantTaxId) && number === identifier(b.receiptNumber);
}

export const purchaseDraft = (purchase: Purchase | null | undefined): PurchaseDraft =>
  Object.fromEntries(PURCHASE_FIELDS.map((field) => [field, purchase?.[field] ?? ""])) as PurchaseDraft;

/** Del formulario a la API: todos los campos, o `null` si no queda ninguno. */
export const purchaseFromDraft = (draft: PurchaseDraft): Purchase | null => {
  const fields = Object.fromEntries(PURCHASE_FIELDS.map((field) => [field, clean(draft[field])])) as Purchase;
  return PURCHASE_FIELDS.some((field) => fields[field] !== null) ? fields : null;
};
