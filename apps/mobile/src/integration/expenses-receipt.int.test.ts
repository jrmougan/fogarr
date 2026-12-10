import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { createId } from "@fogarr/core/lib/ids";
import { assignLines, lineDraftOf, receiptSubmission, summarizeDraft } from "@fogarr/module-expenses/domain/receipt-draft";
import type { Expense } from "@fogarr/module-expenses/domain/types";
import { loadAttachmentImage } from "@/core/attachments/image-cache";
import { CREATE_EXPENSE_PROCEDURE } from "@/modules/expenses/data/pending-expenses";
import { pendingReceiptsFor, RECEIPT_PURPOSE } from "@/modules/expenses/data/pending-receipts";
import { receiptPurpose } from "@/modules/expenses/data/receipt-purpose";
import { DATABASE_URL, realServer } from "./support";

// El TICKET de un gasto en la APLICACIÓN contra el SERVIDOR REAL compilado (RF-GAS-75 CA2): el
// gasto y su foto en la cola de escrituras de la aplicación (el mismo código, sin React
// Native), la subida multipart con su `Idempotency-Key`, el destino `expenses.receipt` que
// llama a `setReceipt`, la lectura por OCR contra un proveedor FALSO (un servidor HTTP de esta
// prueba que habla «chat completions»: nunca un proveedor real) y la imagen pedida con la
// credencial en la cabecera. La «red» se corta en el móvil y el servidor se apaga a mitad.
jest.mock("expo-sqlite", () => ({}));

const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
const PNG_B = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"));

/** El ticket que «lee» el proveedor falso (el mismo que el de la e2e de la web). */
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

const ocrEnv: Record<string, string> = {};
const server = realServer("receipts", ocrEnv);
type Phone = Awaited<ReturnType<typeof server.pairedPhone>>;

(DATABASE_URL ? describe : describe.skip)("Ticket de un gasto en la aplicación contra el servidor real", () => {
  let provider: Server;
  const hits: string[] = [];
  let householdId = "";
  let categoryId = "";
  let ana: Phone;
  let bea: Phone;
  let beaPersonal = "";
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
    Object.assign(ocrEnv, {
      FOGARR_OCR_PROVIDER: "openai-compatible",
      FOGARR_OCR_BASE_URL: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
      FOGARR_OCR_API_KEY: "clave-del-ocr-falso",
      FOGARR_OCR_MODEL: "modelo-falso",
    });
    await server.start();
    const anaWeb = await server.newWebUser("Ana");
    const created = await server.json<{ id: string }>(await server.web("POST", "/api/v1/households", { name: "Casa del ticket", type: "HOME" }, anaWeb.cookie), 201);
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
    const households = await bea.api.core.households.list({});
    beaPersonal = households.items.find((household) => household.type === "PERSONAL")?.id ?? "";
    expect(beaPersonal).not.toBe("");
    const categories = await ana.api.expenses.categories.list({ householdId });
    categoryId = categories.items.find((category) => category.key === "other")?.id ?? "";
  });

  afterAll(async () => {
    await server.stop();
    await new Promise((resolve) => provider.close(resolve));
  });

  const createWrite = (id: string, description: string, amountCents: number, extra: Record<string, unknown> = {}) => ({
    householdId,
    procedure: CREATE_EXPENSE_PROCEDURE,
    input: { householdId, id, description, amountCents, date: "2026-12-10", categoryId, paidByMemberId: ids.ana, ...extra },
  });
  const listAll = async () => (await ana.api.expenses.expenses.list({ householdId, limit: 100 })).items as Expense[];

  it("RF-GAS-75 CA2: gasto y ticket sin conexión llegan en orden, una sola vez cada uno y vinculados, aunque se pierdan respuestas y el servidor se apague a mitad", async () => {
    const queue = server.phoneUploadOutbox(ana, { [RECEIPT_PURPOSE]: receiptPurpose });
    const expenseId = createId();

    // Sin cobertura: el gasto y después la foto del ticket, con su destino.
    ana.network.online = false;
    await queue.outbox.enqueue(createWrite(expenseId, "Súper con ticket", 1425));
    const photo = await queue.enqueuePhoto(householdId, PNG, { purpose: RECEIPT_PURPOSE, target: { expenseId, replacesAttachmentId: null } });
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 0, waiting: 2 });
    expect(pendingReceiptsFor(queue.outbox.snapshot().entries, householdId).get(expenseId)).toMatchObject({ entryId: photo.id, failed: false });

    // Vuelve la red, pero se pierde la respuesta del alta (el servidor SÍ la creó): el ticket
    // no adelanta al gasto.
    ana.network.online = true;
    ana.network.loseNext = 1;
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 0 });
    expect(queue.uploads).toEqual([]);
    expect((await listAll()).filter((item) => item.id === expenseId)).toHaveLength(1);

    // El servidor se apaga: nada sale y nada se pierde.
    await server.stop({ keepData: true });
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 0 });
    expect(queue.outbox.snapshot().entries).toHaveLength(2);
    await server.start();

    // Vuelve: el alta se repite con su clave (respuesta guardada) y la subida pierde su
    // respuesta una vez; al reintentar, la MISMA clave devuelve el MISMO adjunto.
    queue.control.loseUploads = 1;
    await queue.outbox.flush({ force: true });
    expect(queue.outbox.snapshot().entries.map((entry) => entry.id)).toEqual([photo.id]);
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 1, failed: 0 });
    expect(queue.outbox.snapshot().entries).toEqual([]);
    expect(queue.uploads.map((upload) => upload.replayed)).toEqual([false, true]);

    const items = (await listAll()).filter((item) => item.id === expenseId);
    expect(items).toHaveLength(1);
    const saved = await ana.api.expenses.expenses.get({ householdId, expenseId });
    expect(saved.receiptAttachmentId).toEqual(expect.any(String));
    const attachments = await ana.api.core.attachments.list({ householdId, refModule: "expenses", refType: "expense", refId: expenseId, role: "receipt" });
    expect(attachments.items.map((item) => item.id)).toEqual([saved.receiptAttachmentId]);

    // La miniatura, con la credencial en la cabecera.
    const stored = new Map<string, Uint8Array>();
    const uri = await loadAttachmentImage({
      serverUrl: server.origin,
      householdId,
      attachmentId: saved.receiptAttachmentId as string,
      variant: "thumb",
      authorized: ana.auth.authorized,
      fetch: (request) => fetch(request),
      files: { find: () => null, save: (name, bytes) => (stored.set(name, bytes), `mem://${name}`) },
    });
    expect(uri).toMatch(/-thumb\.img$/);
    expect(stored.size).toBe(1);

    // Otra foto desde el detalle (compara con el ticket guardado) la sustituye; una foto que
    // compara con un ticket que ya no es el actual queda FALLIDA y visible, sin pisar nada.
    await queue.enqueuePhoto(householdId, PNG_B, { purpose: RECEIPT_PURPOSE, target: { expenseId, replacesAttachmentId: saved.receiptAttachmentId as string } });
    const stale = await queue.enqueuePhoto(householdId, PNG, { purpose: RECEIPT_PURPOSE, target: { expenseId, replacesAttachmentId: saved.receiptAttachmentId as string } });
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 1, failed: 1 });
    const replaced = await ana.api.expenses.expenses.get({ householdId, expenseId });
    expect(replaced.receiptAttachmentId).not.toBe(saved.receiptAttachmentId);
    expect(queue.outbox.snapshot().entries).toEqual([expect.objectContaining({ id: stale.id, status: "FAILED", lastErrorCode: "RECEIPT_CONFLICT" })]);
  });

  it("RF-GAS-75 CA2: una foto cuyo gasto no llegó al servidor queda FALLIDA y visible (no se pierde en silencio)", async () => {
    const queue = server.phoneUploadOutbox(ana, { [RECEIPT_PURPOSE]: receiptPurpose });
    const entry = await queue.enqueuePhoto(householdId, PNG, { purpose: RECEIPT_PURPOSE, target: { expenseId: createId(), replacesAttachmentId: null } });
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ failed: 1 });
    expect(queue.outbox.snapshot().entries).toEqual([expect.objectContaining({ id: entry.id, status: "FAILED", lastErrorCode: "RECEIPT_EXPENSE_MISSING" })]);
  });

  it("RF-GAS-24, RF-GAS-25 y RF-GAS-26: con conexión, «Leer ticket» contra el OCR falso y alta «Por líneas» con las líneas asignadas, en céntimos", async () => {
    const queue = server.phoneUploadOutbox(ana);
    expect(await ana.api.expenses.receipts.ocrStatus({ householdId })).toMatchObject({ enabled: true });
    // «Leer ticket»: la foto se sube (como `uploadNow`) y se lee.
    queue.disk.set("mem://ticket", PNG);
    const attachment = await queue.upload({ uri: "mem://ticket", mimeType: "image/png", name: "ticket.png" }, householdId, createId());
    hits.length = 0;
    const scan = await ana.api.expenses.receipts.scan({ householdId, attachmentId: attachment.id });
    expect(hits).toEqual(["/v1/chat/completions"]);
    expect(scan).toMatchObject({ status: "SUCCEEDED", store: "ULTRAMARINOS PACA", totalCents: 1425, linesTotalCents: 1425 });
    expect(scan.lines.map((line) => line.totalCents)).toEqual([850, 695, -120]);

    // La revisión con el dominio compartido: las anchoas, solo para Bea; el resto, común.
    const drafts = scan.lines.map((line, index) => lineDraftOf(line, `k${index}`));
    const review = summarizeDraft(assignLines(drafts, ["k0"], [ids.bea]));
    const receipt = receiptSubmission({ editing: false, attachmentId: attachment.id, initialAttachmentId: null, scanId: scan.id, lines: review.inputs, dirty: true });
    const expenseId = createId();
    await queue.outbox.enqueue(
      createWrite(expenseId, scan.store ?? "Ticket", scan.totalCents, {
        receipt,
        split: { strategy: "ITEMIZED", participants: [{ memberId: ids.ana }, { memberId: ids.bea }] },
      }),
    );
    expect(await queue.outbox.flush({ force: true })).toMatchObject({ sent: 1, failed: 0 });
    const saved = await ana.api.expenses.expenses.get({ householdId, expenseId });
    expect(saved).toMatchObject({ splitStrategy: "ITEMIZED", amountCents: 1425, receiptAttachmentId: attachment.id });
    // Común: 6,95 − 1,20 = 5,75 → 2,88 + 2,87. Bea: 8,50 + 2,87 = 11,37; Ana: 2,88.
    const parts = Object.fromEntries(saved.splits.map((split) => [split.memberId, split.amountCents]));
    expect(parts[ids.ana]! + parts[ids.bea]!).toBe(1425);
    expect([parts[ids.ana], parts[ids.bea]].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([288, 1137]);
    expect(saved.receiptLines?.map((line) => line.assigneeMemberIds)).toEqual([[ids.bea], [], []]);
  });

  it("RNF-NUC-01 (ticket de otro hogar): la imagen de un adjunto ajeno responde 404, también con el hogar propio en la ruta", async () => {
    const beaQueue = server.phoneUploadOutbox(bea);
    beaQueue.disk.set("mem://bea", PNG);
    const foreign = await beaQueue.upload({ uri: "mem://bea", mimeType: "image/png", name: "bea.png" }, beaPersonal, createId());
    const load = (target: string) =>
      loadAttachmentImage({
        serverUrl: server.origin,
        householdId: target,
        attachmentId: foreign.id,
        variant: "original",
        authorized: ana.auth.authorized,
        fetch: (request) => fetch(request),
        files: { find: () => null, save: () => "mem://nunca" },
      });
    await expect(load(beaPersonal)).rejects.toMatchObject({ status: 404 });
    await expect(load(householdId)).rejects.toMatchObject({ status: 404 });
    // Y vincularlo a un gasto del hogar compartido tampoco: 422 (no es un adjunto del hogar).
    const expense = (await listAll())[0] as Expense;
    await expect(
      ana.api.expenses.expenses.setReceipt({ householdId, expenseId: expense.id, attachmentId: foreign.id, replacesAttachmentId: expense.receiptAttachmentId ?? null }),
    ).rejects.toMatchObject({ status: 422 });
  });
});
