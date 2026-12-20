import {
  DOCUMENT_EXPIRY_LEAD_DAYS,
  DOCUMENT_EXPIRY_REMINDER_KIND,
  documentExpiryDedupeKey,
  type EntityRef,
} from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import {
  applyFields,
  assertFields,
  dueOf,
  householdTimezone,
  insertReminder,
  lockReminder,
  lockSeries,
  sameDue,
  type ReminderFields,
  type ReminderSource,
} from "./store";

// Recordatorio de caducidad de un documento del archivador (docs/spec/01-nucleo.md, RF-NUC-75):
// el ÚNICO recordatorio que el núcleo declara para una entidad suya. Vía INTERNA para
// `@/core/documents`: el puerto de los módulos (`port.ts`) no admite entidades del núcleo. Lo
// mismo que `upsertFrom` y `cancelForFrom`, con la entidad `core`/`document` fija, sin asignados
// (lo ve y lo recibe quien pueda leer el documento: `@/core/document-access`) y avisos 30 y 7
// días antes. Quien llama ya ha comprobado su permiso sobre el documento y lo tiene bloqueado.

const DAY_MINUTES = 24 * 60;
export const DOCUMENT_EXPIRY_TITLE_KEY = "core.documents.expiry.reminder";

const documentRef = (documentId: string): EntityRef => ({ moduleId: "core", entityType: "document", entityId: documentId });

/**
 * Crea o mueve el recordatorio de caducidad de un documento. Cambiar la fecha lo mueve sin
 * duplicarlo; uno cancelado (al archivar o quitar la fecha) vuelve a estar pendiente; uno ya
 * completado solo vuelve con otra fecha (es el siguiente ciclo: completar no renueva).
 */
export async function upsertDocumentExpiry(source: ReminderSource, input: { documentId: string; expiresOn: PlainDate; title: string }): Promise<void> {
  const ref = documentRef(input.documentId);
  const dedupeKey = documentExpiryDedupeKey(input.documentId);
  await source.db.transaction(async (tx) => {
    const { now } = source;
    await lockSeries(tx);
    const timeZone = await householdTimezone(tx);
    const fields: ReminderFields = {
      heading: { titleKey: DOCUMENT_EXPIRY_TITLE_KEY, titleParams: { title: input.title } },
      notes: null,
      due: { dueDate: input.expiresOn, dueAt: null },
      recurrence: null,
      leadTimes: DOCUMENT_EXPIRY_LEAD_DAYS.map((days) => days * DAY_MINUTES),
      assigneeMemberIds: [],
    };
    await assertFields(tx, fields, timeZone);
    const current = await lockReminder(tx, { dedupeKey });
    if (current && (current.status === "PENDING" || current.status === "CANCELLED")) {
      await applyFields(tx, current, fields, { timeZone, now, kind: DOCUMENT_EXPIRY_REMINDER_KIND, ref });
      return;
    }
    if (current) {
      if (sameDue(dueOf(current), fields.due)) return;
      await tx.updateTable("core_reminder").set({ dedupeKey: null, updatedAt: now }).where("id", "=", current.id).execute();
    }
    await insertReminder(tx, fields, { kind: DOCUMENT_EXPIRY_REMINDER_KIND, ref, dedupeKey, createdByMemberId: source.actor?.memberId ?? null }, { timeZone, now });
  });
}

/** Cancela el recordatorio pendiente de caducidad de estos documentos (al archivarlos, quitar la fecha o borrarlos). */
export async function cancelDocumentExpiry(source: ReminderSource, documentIds: readonly string[]): Promise<void> {
  if (documentIds.length === 0) return;
  await source.db.transaction(async (tx) => {
    await lockSeries(tx);
    await tx
      .updateTable("core_reminder")
      .set({ status: "CANCELLED", completedAt: source.now, snoozedUntil: null, updatedAt: source.now })
      .where("status", "=", "PENDING")
      .where("kind", "=", DOCUMENT_EXPIRY_REMINDER_KIND)
      .where("refModule", "=", "core")
      .where("refType", "=", "document")
      .where("refId", "in", [...documentIds])
      .execute();
  });
}
