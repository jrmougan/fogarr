import { describe, expect, it, jest } from "@jest/globals";
import type { Attachment } from "@fogarr/core/contract";
import type { OutboxEntry } from "@/core/db";
import { createOutboxDispatcher, type PurposeContext } from "@/core/outbox";
import { pendingReceiptsFor, RECEIPT_PURPOSE, receiptTargetOf, setReceiptInput } from "./pending-receipts";
import { receiptPurpose } from "./receipt-purpose";

jest.mock("expo-sqlite", () => ({}));
jest.mock("expo-sqlite/kv-store", () => ({}));
jest.mock("expo-file-system", () => ({}));

const ATTACHMENT: Attachment = {
  id: "att_1",
  mimeType: "image/webp",
  sizeBytes: 10,
  width: 1,
  height: 1,
  hasThumb: true,
  originalName: "ticket.jpg",
  title: null,
  uploadedByMemberId: "m1",
  createdAt: "2026-12-10T10:00:00.000Z",
};

function receiptEntry(overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    id: "o_1",
    householdId: "h1",
    procedure: "core.attachments.upload",
    input: { householdId: "h1", target: { expenseId: "e1", replacesAttachmentId: null } },
    idempotencyKey: "clave-1",
    attachmentLocalUri: "file:///pending/o_1.jpg",
    attachmentMimeType: "image/jpeg",
    attachmentName: "ticket.jpg",
    purpose: RECEIPT_PURPOSE,
    display: null,
    status: "PENDING",
    attempts: 0,
    lastErrorCode: null,
    lastErrorStatus: null,
    nextAttemptAt: null,
    waited: false,
    createdAt: "2026-12-10T10:00:00.000Z",
    updatedAt: null,
    ...overrides,
  };
}

const apiError = (status: number, code: string) => Object.assign(new Error(code), { status, code, data: {} });

describe("RF-GAS-75 (CA2): el ticket en la cola", () => {
  it("lee el gasto y el ticket esperado del destino; lo que no es un ticket no cuenta", () => {
    expect(receiptTargetOf(receiptEntry())).toEqual({ expenseId: "e1", replacesAttachmentId: null });
    expect(receiptTargetOf(receiptEntry({ purpose: "core.profileImage" }))).toBeNull();
    expect(receiptTargetOf(receiptEntry({ input: { householdId: "h1" } }))).toBeNull();
    expect(receiptTargetOf(receiptEntry({ input: { householdId: "h1", target: { expenseId: "", replacesAttachmentId: null } } }))).toBeNull();
    expect(receiptTargetOf(receiptEntry({ procedure: "expenses.expenses.create" }))).toBeNull();
    expect(setReceiptInput(receiptEntry({ input: { householdId: "h1", target: { expenseId: "e1", replacesAttachmentId: "att_0" } } }), "att_2")).toEqual({
      householdId: "h1",
      expenseId: "e1",
      attachmentId: "att_2",
      replacesAttachmentId: "att_0",
    });
  });

  it("la foto hecha sin conexión lleva `scanInBackground` hasta `setReceipt`; lo encolado antes, no", () => {
    const offline = receiptEntry({ input: { householdId: "h1", target: { expenseId: "e1", replacesAttachmentId: null, scanInBackground: true } } });
    expect(receiptTargetOf(offline)).toEqual({ expenseId: "e1", replacesAttachmentId: null, scanInBackground: true });
    expect(setReceiptInput(offline, "att_3")).toEqual({ householdId: "h1", expenseId: "e1", attachmentId: "att_3", replacesAttachmentId: null, scanInBackground: true });
    // Un valor que no es `true` no cuenta.
    const odd = receiptEntry({ input: { householdId: "h1", target: { expenseId: "e1", replacesAttachmentId: null, scanInBackground: "sí" } } });
    expect(setReceiptInput(odd, "att_3")).not.toHaveProperty("scanInBackground");
    expect(setReceiptInput(receiptEntry(), "att_3")).not.toHaveProperty("scanInBackground");
  });

  it("con conexión según el sistema (`scanIfDelayed`), se pide la lectura solo si el envío tuvo que esperar", () => {
    const online = (waited: boolean) => receiptEntry({ waited, input: { householdId: "h1", target: { expenseId: "e1", replacesAttachmentId: null, scanIfDelayed: true } } });
    expect(receiptTargetOf(online(false))).toEqual({ expenseId: "e1", replacesAttachmentId: null, scanIfDelayed: true });
    // Salió a la primera: el flujo de siempre, sin lectura automática.
    expect(setReceiptInput(online(false), "att_3")).not.toHaveProperty("scanInBackground");
    // Servidor inalcanzable con la red «conectada»: esperó en la cola, así que se lee al llegar.
    expect(setReceiptInput(online(true), "att_3")).toMatchObject({ scanInBackground: true });
    // Sin ninguna marca (servidor anterior a la revisión 20 o foto ya leída), nunca.
    expect(setReceiptInput(receiptEntry({ waited: true }), "att_3")).not.toHaveProperty("scanInBackground");
  });

  it("pinta por gasto el último ticket encolado de su hogar, con su foto local y si falló o espera", () => {
    const pending = pendingReceiptsFor(
      [
        receiptEntry({ id: "o_1" }),
        receiptEntry({ id: "o_2", attachmentLocalUri: "file:///pending/o_2.jpg", attempts: 1 }),
        receiptEntry({ id: "o_3", householdId: "h2", input: { householdId: "h2", target: { expenseId: "e9", replacesAttachmentId: null } } }),
        receiptEntry({ id: "o_4", status: "FAILED", input: { householdId: "h1", target: { expenseId: "e2", replacesAttachmentId: null } } }),
        receiptEntry({ id: "o_5", purpose: null }),
      ],
      "h1",
    );
    expect([...pending.keys()]).toEqual(["e1", "e2"]);
    expect(pending.get("e1")).toEqual({ entryId: "o_2", expenseId: "e1", localUri: "file:///pending/o_2.jpg", failed: false, waiting: true });
    expect(pending.get("e2")).toMatchObject({ entryId: "o_4", failed: true });
  });

  it("al confirmarse la subida, vincula el adjunto con `setReceipt` comparando con el ticket esperado", async () => {
    const setReceipt = jest.fn(async (_input: unknown) => ({}));
    const client = { expenses: { expenses: { setReceipt } } } as unknown as PurposeContext["client"];
    const upload = jest.fn(async () => ATTACHMENT);
    const dispatch = createOutboxDispatcher({ client, upload, purposes: { [RECEIPT_PURPOSE]: receiptPurpose } });
    await expect(dispatch(receiptEntry(), () => {})).resolves.toBe(ATTACHMENT);
    expect(setReceipt).toHaveBeenCalledWith({ householdId: "h1", expenseId: "e1", attachmentId: "att_1", replacesAttachmentId: null });
  });

  it("un 404 (el gasto no llegó) se vuelve un fallo visible; los demás errores siguen su curso", async () => {
    const upload = jest.fn(async () => ATTACHMENT);
    const missing = { expenses: { expenses: { setReceipt: async () => Promise.reject(apiError(404, "NOT_FOUND")) } } } as unknown as PurposeContext["client"];
    await expect(receiptPurpose({ attachment: ATTACHMENT, entry: receiptEntry(), client: missing })).rejects.toMatchObject({ code: "RECEIPT_EXPENSE_MISSING" });
    const conflict = { expenses: { expenses: { setReceipt: async () => Promise.reject(apiError(409, "RECEIPT_CONFLICT")) } } } as unknown as PurposeContext["client"];
    await expect(receiptPurpose({ attachment: ATTACHMENT, entry: receiptEntry(), client: conflict })).rejects.toMatchObject({ status: 409, code: "RECEIPT_CONFLICT" });
    await expect(receiptPurpose({ attachment: ATTACHMENT, entry: receiptEntry({ input: { householdId: "h1" } }), client: conflict })).rejects.toMatchObject({
      code: "RECEIPT_TARGET_INVALID",
    });
    expect(upload).not.toHaveBeenCalled();
  });
});
