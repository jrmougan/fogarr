import { describe, expect, it } from "vitest";
import { applyPurchase, EMPTY_PURCHASE, PURCHASE_FIELDS, PURCHASE_MAX, PurchaseError, purchaseDraft, purchaseFromDraft, purchaseSearchText, sameTicket } from "./purchase";

const full = { merchantName: "Súper Ejemplo", merchantAddress: "Calle Mayor 1, Vigo", merchantTaxId: "B-00000000", receiptNumber: "0042-017-123456", purchaseTime: "18:42" };

describe("datos de la compra (RF-GAS-01 CA8)", () => {
  it("RF-GAS-01 CA8: se guardan todos, algunos o ninguno, limpios de caracteres de control e invisibles", () => {
    expect(applyPurchase(null, full)).toEqual(full);
    expect(applyPurchase(null, { merchantName: "  Súper\n\u202eEjemplo\u0000 " })).toEqual({ ...EMPTY_PURCHASE, merchantName: "Súper Ejemplo" });
    for (const nothing of [undefined, null, {}, { merchantName: " \n" }]) expect(applyPurchase(null, nothing)).toBeNull();
  });

  it("RF-GAS-04 CA7: editar cambia solo lo que se envía; null quita un dato, o todos", () => {
    const stored = applyPurchase(null, full);
    expect(applyPurchase(stored, undefined)).toBe(stored);
    expect(applyPurchase(stored, { receiptNumber: null, purchaseTime: "09:05" })).toEqual({ ...full, receiptNumber: null, purchaseTime: "09:05" });
    expect(applyPurchase(stored, null)).toBeNull();
    expect(applyPurchase(stored, EMPTY_PURCHASE)).toBeNull();
  });

  it("RF-GAS-01 CA8: un dato demasiado largo o una hora imposible se rechazan diciendo cuál, sin su contenido", () => {
    for (const field of PURCHASE_FIELDS) {
      try {
        applyPurchase(null, { [field]: "9".repeat(PURCHASE_MAX[field] + 1) });
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(PurchaseError);
        expect((error as PurchaseError).data).toEqual({ field });
        expect((error as PurchaseError).message).not.toContain("999");
      }
    }
    for (const purchaseTime of ["24:00", "9:05", "18:60", "18h42"]) expect(() => applyPurchase(null, { purchaseTime })).toThrow(PurchaseError);
  });

  it("RF-GAS-01 CA9: es el mismo ticket con el mismo NIF y número, con otros separadores; sin uno de los dos no se sabe", () => {
    expect(sameTicket(full, { merchantTaxId: "b00000000", receiptNumber: "0042 017 123456" })).toBe(true);
    expect(sameTicket(full, { ...full, receiptNumber: "0042-017-123457" })).toBe(false);
    expect(sameTicket(full, { ...full, merchantTaxId: "B00000001" })).toBe(false);
    expect(sameTicket({ ...full, receiptNumber: null }, { ...full, receiptNumber: null })).toBe(false);
    expect(sameTicket({ ...full, merchantTaxId: "-" }, { ...full, merchantTaxId: "-" })).toBe(false);
  });

  it("RF-GAS-07: se busca por comercio, dirección y número de ticket, no por NIF", () => {
    expect(purchaseSearchText(full)).toBe("super ejemplo calle mayor 1, vigo 0042-017-123456");
    expect(purchaseSearchText({ ...EMPTY_PURCHASE, merchantTaxId: "B00000000" })).toBeNull();
    expect(purchaseSearchText(null)).toBeNull();
  });

  it("RF-GAS-04 CA7: del formulario salen todos los campos, y null si están vacíos", () => {
    expect(purchaseFromDraft(purchaseDraft(full))).toEqual(full);
    expect(purchaseFromDraft({ ...purchaseDraft(full), receiptNumber: " " })).toEqual({ ...full, receiptNumber: null });
    expect(purchaseFromDraft(purchaseDraft(null))).toBeNull();
  });
});
