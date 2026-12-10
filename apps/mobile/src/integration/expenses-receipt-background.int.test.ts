import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import type { Notification } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { lineDraftOf, receiptSubmission, summarizeDraft } from "@fogarr/module-expenses/domain/receipt-draft";
import { inboxTarget } from "@/core/notifications/inbox";
import { CREATE_EXPENSE_PROCEDURE } from "@/modules/expenses/data/pending-expenses";
import { RECEIPT_PURPOSE } from "@/modules/expenses/data/pending-receipts";
import { receiptPurpose } from "@/modules/expenses/data/receipt-purpose";
import { DATABASE_URL, realServer } from "./support";

// El ticket fotografiado SIN conexión, contra el SERVIDOR REAL compilado con los trabajos en el
// mismo proceso (`FOGARR_WORKER=inline`): al volver la red, la cola de la aplicación (el mismo
// código, sin React Native) envía el gasto y la foto con `scanInBackground`; el servidor la lee
// en un trabajo de pg-boss contra un proveedor FALSO (un servidor HTTP de esta prueba que habla
// «chat completions»: nunca un proveedor real), guarda la lectura y avisa a quien hizo la foto
// («Ticket listo para revisar»). La revisión abre la lectura guardada sin volver a leer
// (RF-GAS-75 CA2; docs/cambios/2026-12-10-gastos-ocr-al-volver.md).
jest.mock("expo-sqlite", () => ({}));

const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));

const TICKET = {
  store: "ULTRAMARINOS PACA",
  date: "2026-12-07",
  category: "food",
  items: [
    { description: "ANCHOAS CANTABRICO", quantity: 2, unitPrice: 4.25, total: 8.5 },
    { description: "VERMUT ROJO", quantity: 1, unitPrice: 6.95, total: 6.95 },
    { description: "DTO SOCIO", quantity: 1, unitPrice: -1.2, total: -1.2 },
  ],
  total: 14.25,
};

const extraEnv: Record<string, string> = {};
const server = realServer("receipt-background", extraEnv);
type Phone = Awaited<ReturnType<typeof server.pairedPhone>>;

/** Espera a que `probe` devuelva algo (el trabajo va por la cola: tarda unos segundos). */
async function eventually<T>(probe: () => Promise<T | null | undefined>, label: string, timeoutMs = 40_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`No ha llegado a tiempo: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

(DATABASE_URL ? describe : describe.skip)("Ticket sin conexión leído en segundo plano (servidor real con la cola en marcha)", () => {
  let provider: Server;
  const hits: string[] = [];
  let householdId = "";
  let categoryId = "";
  let ana: Phone;
  let bea: Phone;
  const ids = { ana: "", bea: "" };

  beforeAll(async () => {
    provider = createServer((request, response) => {
      request.resume();
      request.on("end", () => {
        hits.push(request.url ?? "");
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(TICKET) } }] }));
      });
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    Object.assign(extraEnv, {
      FOGARR_WORKER: "inline",
      FOGARR_OCR_PROVIDER: "openai-compatible",
      FOGARR_OCR_BASE_URL: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
      FOGARR_OCR_API_KEY: "clave-del-ocr-falso",
      FOGARR_OCR_MODEL: "modelo-falso",
    });
    await server.start();
    const anaWeb = await server.newWebUser("Ana");
    const created = await server.json<{ id: string }>(await server.web("POST", "/api/v1/households", { name: "Casa del ticket al volver", type: "HOME" }, anaWeb.cookie), 201);
    householdId = created.id;
    const invite = await server.json<{ token: string }>(
      await server.web("POST", `/api/v1/households/${householdId}/invites`, { expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, anaWeb.cookie),
      201,
    );
    const beaWeb = await server.newWebUser("Bea");
    await server.json(await server.web("POST", "/api/v1/invites/claim", { token: invite.token }, beaWeb.cookie), 200);
    ana = await server.pairedPhone(anaWeb);
    bea = await server.pairedPhone(beaWeb);
    ids.ana = (await ana.api.core.households.get({ householdId })).member.id;
    ids.bea = (await bea.api.core.households.get({ householdId })).member.id;
    categoryId = (await ana.api.expenses.categories.list({ householdId })).items.find((category) => category.key === "other")?.id ?? "";
  });

  afterAll(async () => {
    await server.stop();
    await new Promise((resolve) => provider.close(resolve));
  });

  const notices = async (phone: Phone, type: string): Promise<Notification[]> =>
    (await phone.api.core.notifications.list({ householdId })).items.filter((item: Notification) => item.type === type);

  it("RF-GAS-75 CA2, RF-GAS-60: gasto + ticket sin conexión → al volver, lectura en segundo plano y UN aviso a quien hizo la foto, que abre la revisión con la lectura guardada; guardar con ella la cierra", async () => {
    const queue = server.phoneUploadOutbox(ana, { [RECEIPT_PURPOSE]: receiptPurpose });
    const expenseId = createId();

    // Sin cobertura: el gasto y la foto (sin leer), con la marca de la lectura en segundo plano.
    ana.network.online = false;
    await queue.outbox.enqueue({
      householdId,
      procedure: CREATE_EXPENSE_PROCEDURE,
      input: { householdId, id: expenseId, description: "Súper sin cobertura", amountCents: 1425, date: "2026-12-10", categoryId, paidByMemberId: ids.ana },
    });
    await queue.enqueuePhoto(householdId, PNG, { purpose: RECEIPT_PURPOSE, target: { expenseId, replacesAttachmentId: null, scanInBackground: true } });
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 0, waiting: 2 });
    expect(hits).toEqual([]);

    // Vuelve la red: la cola envía el gasto y después la foto; la respuesta llega sin esperar al OCR.
    ana.network.online = true;
    await queue.outbox.flush({ force: true });
    await queue.outbox.flush({ force: true });
    expect(queue.outbox.snapshot().entries).toEqual([]);

    // El trabajo de la cola lee el ticket y avisa a Ana (no a Bea).
    const [ready] = await eventually(async () => {
      const found = await notices(ana, "expenses.receiptScan.ready");
      return found.length > 0 ? found : null;
    }, "el aviso «Ticket listo para revisar»");
    expect(ready).toMatchObject({ title: "Ticket listo para revisar", path: `/h/${householdId}/expenses/${expenseId}/review` });
    expect(ready?.body).toContain("Súper sin cobertura");
    expect(ready?.body).not.toContain("ULTRAMARINOS");
    // La bandeja de la aplicación lo abre en su ruta (la pantalla de revisión).
    expect(inboxTarget(ready as Notification, householdId)).toBe(`/h/${householdId}/expenses/${expenseId}/review`);
    expect(hits).toEqual(["/v1/chat/completions"]);
    expect(await notices(bea, "expenses.receiptScan.ready")).toEqual([]);

    // La revisión: el gasto dice qué lectura revisar y se abre SIN volver a llamar al proveedor.
    const detail = await ana.api.expenses.expenses.get({ householdId, expenseId });
    expect(detail).toMatchObject({ amountCents: 1425, receiptLineCount: 0, pendingReceiptReview: { status: "SUCCEEDED" } });
    expect((await bea.api.expenses.expenses.get({ householdId, expenseId })).pendingReceiptReview).toBeNull();
    const scanId = detail.pendingReceiptReview?.scanId as string;
    const scan = await ana.api.expenses.receipts.getScan({ householdId, scanId });
    expect(scan).toMatchObject({ attachmentId: detail.receiptAttachmentId, store: "ULTRAMARINOS PACA", totalCents: 1425 });
    expect(hits).toHaveLength(1);

    // «Usar estos datos» y guardar (con `expectedUpdatedAt`): reparto por líneas y revisión cerrada.
    const review = summarizeDraft(scan.lines.map((line, index) => lineDraftOf(line, `k${index}`)));
    const receipt = receiptSubmission({ editing: true, attachmentId: detail.receiptAttachmentId ?? null, initialAttachmentId: detail.receiptAttachmentId ?? null, scanId, lines: review.inputs, dirty: true });
    const saved = await ana.api.expenses.expenses.update({
      householdId,
      expenseId,
      expectedUpdatedAt: detail.updatedAt,
      amountCents: scan.totalCents,
      split: { strategy: "ITEMIZED", participants: [{ memberId: ids.ana }, { memberId: ids.bea }] },
      ...(receipt ? { receipt } : {}),
    });
    expect(saved).toMatchObject({ splitStrategy: "ITEMIZED", receiptLineCount: 3, pendingReceiptReview: null });

    // Repetir el envío de la foto (otra vez `setReceipt` con el mismo adjunto) no lanza otra lectura ni otro aviso.
    await ana.api.expenses.expenses.setReceipt({ householdId, expenseId, attachmentId: detail.receiptAttachmentId as string, replacesAttachmentId: null, scanInBackground: true });
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(hits).toHaveLength(1);
    expect(await notices(ana, "expenses.receiptScan.ready")).toHaveLength(1);
  });

  it("RF-GAS-75 CA2: «Descartar» la lectura desde la aplicación deja de pedir revisión", async () => {
    const queue = server.phoneUploadOutbox(ana, { [RECEIPT_PURPOSE]: receiptPurpose });
    const expenseId = createId();
    ana.network.online = false;
    await queue.outbox.enqueue({
      householdId,
      procedure: CREATE_EXPENSE_PROCEDURE,
      input: { householdId, id: expenseId, description: "Para descartar", amountCents: 500, date: "2026-12-10", categoryId, paidByMemberId: ids.ana },
    });
    await queue.enqueuePhoto(householdId, PNG, { purpose: RECEIPT_PURPOSE, target: { expenseId, replacesAttachmentId: null, scanInBackground: true } });
    ana.network.online = true;
    await queue.outbox.flush({ force: true });
    await queue.outbox.flush({ force: true });
    const scanId = await eventually(async () => (await ana.api.expenses.expenses.get({ householdId, expenseId })).pendingReceiptReview?.scanId ?? null, "la lectura en segundo plano");
    await expect(bea.api.expenses.receipts.dismissReview({ householdId, scanId })).rejects.toMatchObject({ status: 404 });
    await ana.api.expenses.receipts.dismissReview({ householdId, scanId });
    expect((await ana.api.expenses.expenses.get({ householdId, expenseId })).pendingReceiptReview).toBeNull();
  });
});
