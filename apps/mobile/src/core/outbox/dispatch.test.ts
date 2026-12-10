import { describe, expect, it, jest } from "@jest/globals";
import type { ApiClient } from "@fogarr/api/client";
import type { Attachment } from "@fogarr/core/contract";
import type { OutboxEntry } from "@/core/db";
import { CORE_PURPOSES, createOutboxDispatcher, type PurposeHandler, type UploadEntry } from "./dispatch";

const ATTACHMENT: Attachment = {
  id: "att_1",
  mimeType: "image/webp",
  sizeBytes: 10,
  width: 1,
  height: 1,
  hasThumb: true,
  originalName: "foto.jpg",
  title: null,
  uploadedByMemberId: "m1",
  createdAt: "2026-12-10T10:00:00.000Z",
};

function entry(overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    id: "o_1",
    householdId: "h1",
    procedure: "core.attachments.upload",
    input: { householdId: "h1" },
    idempotencyKey: "clave-1",
    attachmentLocalUri: "file:///pending/o_1.jpg",
    attachmentMimeType: "image/jpeg",
    attachmentName: "foto.jpg",
    purpose: null,
    display: null,
    status: "SENDING",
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

describe("RF-NUC-162: envío de cada escritura de la cola", () => {
  it("RF-NUC-160: un procedimiento offline va por el cliente tipado con su clave en el contexto de la llamada", async () => {
    const check = jest.fn(async (_input: unknown, _options: unknown) => ({ changed: true }));
    const client = { lists: { items: { check } } } as unknown as ApiClient;
    const dispatch = createOutboxDispatcher({ client, upload: jest.fn<UploadEntry>(), purposes: {} });
    const input = { householdId: "h1", listId: "l1", itemId: "i1" };
    await dispatch(entry({ procedure: "lists.items.check", input, attachmentLocalUri: null }), () => {});
    expect(check).toHaveBeenCalledWith(input, { context: { idempotencyKey: "clave-1" } });
  });

  it("una subida sube el fichero local y, si tiene destino, lo aplica con el adjunto confirmado", async () => {
    const upload = jest.fn<UploadEntry>(async () => ATTACHMENT);
    const handler = jest.fn<PurposeHandler>(async () => {});
    const client = {} as ApiClient;
    const dispatch = createOutboxDispatcher({ client, upload, purposes: { "test.purpose": handler } });
    const progress = () => {};
    const queued = entry({ purpose: "test.purpose" });
    await dispatch(queued, progress);
    expect(upload).toHaveBeenCalledWith(queued, { uri: "file:///pending/o_1.jpg", mimeType: "image/jpeg", name: "foto.jpg" }, progress);
    expect(handler).toHaveBeenCalledWith({ attachment: ATTACHMENT, entry: queued, client });
  });

  it("un destino desconocido o un fichero que falta no se envían (fallo local)", async () => {
    const upload = jest.fn<UploadEntry>(async () => ATTACHMENT);
    const dispatch = createOutboxDispatcher({ client: {} as ApiClient, upload, purposes: {} });
    await expect(dispatch(entry({ purpose: "otro.destino" }), () => {})).rejects.toMatchObject({ code: "UNKNOWN_PURPOSE" });
    await expect(dispatch(entry({ attachmentLocalUri: null }), () => {})).rejects.toMatchObject({ code: "LOCAL_FILE_MISSING" });
    expect(upload).not.toHaveBeenCalled();
  });

  it("RF-NUC-12: la imagen de perfil pone el adjunto confirmado de avatar", async () => {
    const update = jest.fn(async (_input: unknown) => ({}));
    const client = { core: { me: { update } } } as unknown as ApiClient;
    await CORE_PURPOSES["core.profileImage"]?.({ attachment: ATTACHMENT, entry: entry(), client });
    expect(update).toHaveBeenCalledWith({ imageAttachmentId: "att_1" });
  });
});
