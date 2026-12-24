import { isAllocatedCost } from "@fogarr/core/kernel";
import type { HouseholdExportScope } from "@/core/kernel";
import type { WritableTable } from "@/core/db";
import { whereActivityVisible } from "@/core/activity";
import { loadVisibilityRules } from "@/core/entity-visibility";
import { attachmentsForExport, type AttachmentReference } from "@/core/attachments";
import type { JsonDocument } from "./json";
import { exportTable, readTable, type TableExport } from "./tables";

// `core.json` (RF-NUC-134): hogar, miembros, módulos, contactos, documentos, recordatorios,
// turnos, costes, propuestas a listas, actividad y la ficha de los adjuntos. Se escribe DESPUÉS
// de los módulos, porque lo que cuelga de una entidad solo sale si el módulo que la posee la ha exportado.

export const CORE_FORMAT_VERSION = 1;

const members = exportTable({
  table: "core_member",
  as: "members",
  columns: ["id", "displayName", "role", "status", "avatar", "color", "joinedAt", "leftAt", "createdAt", "updatedAt"],
  omit: {
    userId: "identificador de una cuenta de la instancia, que no es del hogar",
    guestTokenHash: "credencial",
    preferences: "preferencias personales de cada miembro",
    syncFloorRevision: "marca interna de la sincronización: no vale fuera de esta instancia",
  },
});

const modules = exportTable({
  table: "core_household_module",
  as: "modules",
  columns: ["moduleId", "enabled", "settings", "enabledAt", "disabledAt"],
});

const moduleAccess = exportTable({
  table: "core_member_module_access",
  as: "memberModuleAccess",
  columns: ["memberId", "moduleId", "access"],
});

const reminders = exportTable({
  table: "core_reminder",
  as: "reminders",
  columns: [
    "id", "refModule", "refType", "refId", "kind", "title", "titleKey", "titleParams", "notes", "dueDate", "dueAt", "recurrence", "seriesId", "anchorDate",
    "anchorTime", "leadTimes", "status", "snoozedUntil", "completedAt", "completedOn", "completedByMemberId", "createdByMemberId", "rotationId", "missedPolicy", "showInCalendar", "overdueNotifyMinutes", "createdAt", "updatedAt",
  ],
  omit: { dedupeKey: "clave interna", noticedUntil: "marca interna de los avisos ya enviados" },
});

const reminderAssignees = exportTable({ table: "core_reminder_assignee", as: "reminderAssignees", columns: ["reminderId", "memberId"] });

// Turnos (RF-NUC-168): de una entidad de un módulo o, sin `ref…`, de un recordatorio manual.
const rotations = exportTable({
  table: "core_rotation",
  as: "rotations",
  columns: ["id", "refModule", "refType", "refId", "mode", "anchorDate", "currentMemberId", "createdByMemberId", "createdAt", "updatedAt"],
});

const rotationMembers = exportTable({ table: "core_rotation_member", as: "rotationMembers", columns: ["rotationId", "memberId", "position"] });

const costs = exportTable({
  table: "core_cost",
  as: "costs",
  columns: [
    "id", "sourceModule", "sourceType", "sourceId", "subjectModule", "subjectType", "subjectId", "providerModule", "providerRefId",
    "amountCents", "currency", "date", "description", "categoryHint", "paidByMemberId", "createdByMemberId", "status", "createdAt", "updatedAt",
  ],
});

const listProposals = exportTable({
  table: "core_list_proposal",
  as: "listProposals",
  columns: [
    "id", "sourceModule", "sourceType", "sourceId", "text", "quantity", "note", "status", "itemModule", "itemType", "itemId",
    "createdByMemberId", "decidedByMemberId", "decidedAt", "createdAt",
  ],
  omit: { dedupeKey: "clave interna" },
});

const contacts = exportTable({
  table: "core_contact",
  as: "contacts",
  columns: [
    "id", "name", "kinds", "contactName", "phone", "phoneAlt", "emergencyPhone", "email", "website", "address", "taxId", "openingHours", "notes", "rating",
    "isFavorite", "archivedAt", "createdByMemberId", "createdAt", "updatedAt",
  ],
  omit: { searchText: "columna derivada para buscar" },
});

const documents = exportTable({
  table: "core_document",
  as: "documents",
  columns: [
    "id", "title", "kind", "subjectModule", "subjectType", "subjectId", "documentNumber", "issuerName", "issuerContactId", "issuedOn", "expiresOn", "notes",
    "archivedAt", "archivedWithSubject", "createdByMemberId", "createdAt", "updatedAt",
  ],
  omit: { searchText: "columna derivada para buscar" },
});

const activity = exportTable({
  table: "core_activity",
  as: "activity",
  columns: ["id", "event", "actorKind", "actorMemberId", "refModule", "refType", "refId", "summaryKey", "summaryParams", "changes", "createdAt"],
});

/** Tablas de hogar del núcleo que no salen, con el motivo. `export.test.ts` comprueba que están todas. */
export const CORE_OMITTED_TABLES: Readonly<Partial<Record<WritableTable, string>>> = {
  core_household_invite: "lleva el hash del token; una invitación no vale fuera de esta instancia",
  core_household_export: "peticiones de exportación",
  core_notification: "bandeja personal de cada miembro",
  core_notification_preference: "preferencias personales de cada miembro",
  core_event_outbox: "entregas internas pendientes",
  core_sync_change: "registro interno de la sincronización",
  core_idempotency_key: "respuestas guardadas para los reintentos, que pueden ser de otra persona",
};

export const CORE_EXPORTED_TABLES: readonly WritableTable[] = [
  ...[members, modules, moduleAccess, contacts, documents, reminders, reminderAssignees, rotations, rotationMembers, costs, listProposals, activity].map((definition) => definition.table),
  "core_attachment",
  "core_attachment_link",
];

/** ¿Está esta entidad en la exportación? La respuesta es «no» también si no se sabe. */
export type IsExported = (moduleId: string, entityType: string, entityId: string) => boolean;

/** Lo que hace falta para copiar el fichero de un adjunto, ya fuera de la transacción. */
export interface AttachmentFile {
  id: string;
  storageKey: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
}

async function* filter<T>(rows: AsyncIterable<T>, keep: (row: T) => boolean): AsyncGenerator<T> {
  for await (const row of rows) if (keep(row)) yield row;
}

async function* map<T, U>(rows: AsyncIterable<T>, transform: (row: T) => U | null): AsyncGenerator<U> {
  for await (const row of rows) {
    const mapped = transform(row);
    if (mapped !== null) yield mapped;
  }
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export interface CoreEntities {
  isExported: IsExported;
  /** Módulos que han fallado: el ZIP está incompleto, así que su actividad tampoco sale. */
  skipped: ReadonlySet<string>;
}

export async function writeCore(scope: HouseholdExportScope, document: JsonDocument, entities: CoreEntities): Promise<AttachmentFile[]> {
  // `attachmentQuotaMb` no sale: es un ajuste de quien administra esta instancia, no del hogar.
  // Tampoco `lastArchivedAt` ni `lastReopenedAt`: solo sirven para no crear avisos atrasados.
  const household = await scope.db
    .selectFrom("core_household")
    .select(["id", "name", "type", "status", "timezone", "currency", "locale", "icon", "archivedAt", "createdAt", "updatedAt"])
    .executeTakeFirstOrThrow();
  await document.field("household", household);

  const memberIds = new Set<string>();
  await document.collection(
    members.as,
    filter(readTable(members, scope), (row) => {
      memberIds.add(text(row["id"]));
      return true;
    }),
  );
  await document.collection(modules.as, readTable(modules, scope));
  await document.collection(moduleAccess.as, readTable(moduleAccess, scope));

  // La agenda es del hogar: sale entera. Un documento con entidad de origen, solo si esa entidad
  // se ha exportado (como lo demás que cuelga de una); los generales, siempre. Lo que cuelga de
  // un documento (sus ficheros y su recordatorio) sale con él.
  await document.collection(contacts.as, readTable(contacts, scope));
  const documentIds = new Set<string>();
  const unexportedDocumentIds = new Set<string>();
  await document.collection(
    documents.as,
    filter(readTable(documents, scope), (row) => {
      if (row["subjectModule"] !== null && !entities.isExported(text(row["subjectModule"]), text(row["subjectType"]), text(row["subjectId"]))) {
        unexportedDocumentIds.add(text(row["id"]));
        return false;
      }
      documentIds.add(text(row["id"]));
      return true;
    }),
  );

  const visible: IsExported = (moduleId, entityType, entityId) =>
    moduleId === "core"
      ? (entityType === "member" && memberIds.has(entityId)) || (entityType === "household" && entityId === scope.householdId) || (entityType === "document" && documentIds.has(entityId))
      : entities.isExported(moduleId, entityType, entityId);

  const reminderIds = new Set<string>();
  await document.collection(
    reminders.as,
    filter(readTable(reminders, scope), (row) => {
      if (row["refModule"] !== null && !visible(text(row["refModule"]), text(row["refType"]), text(row["refId"]))) return false;
      reminderIds.add(text(row["id"]));
      return true;
    }),
  );
  await document.collection(
    reminderAssignees.as,
    filter(readTable(reminderAssignees, scope), (row) => reminderIds.has(text(row["reminderId"]))),
  );
  const rotationIds = new Set<string>();
  await document.collection(
    rotations.as,
    filter(readTable(rotations, scope), (row) => {
      if (row["refModule"] !== null && !visible(text(row["refModule"]), text(row["refType"]), text(row["refId"]))) return false;
      rotationIds.add(text(row["id"]));
      return true;
    }),
  );
  await document.collection(
    rotationMembers.as,
    filter(readTable(rotationMembers, scope), (row) => rotationIds.has(text(row["rotationId"]))),
  );
  await document.collection(
    costs.as,
    filter(
      readTable(costs, scope),
      (row) =>
        // El de un gasto imputado sale con su entidad, aunque Gastos no se exporte (RF-NUC-174).
        (isAllocatedCost({ source: { moduleId: text(row["sourceModule"]) } }) || visible(text(row["sourceModule"]), text(row["sourceType"]), text(row["sourceId"]))) &&
        visible(text(row["subjectModule"]), text(row["subjectType"]), text(row["subjectId"])),
    ),
  );
  // Propuestas a listas: como los costes, solo las de una entidad de origen exportada. El elemento
  // creado al aceptarla puede estar en una lista privada ajena: entonces la propuesta sale sin él.
  await document.collection(
    listProposals.as,
    map(readTable(listProposals, scope), (row) => {
      if (!visible(text(row["sourceModule"]), text(row["sourceType"]), text(row["sourceId"]))) return null;
      if (row["itemId"] === null || visible(text(row["itemModule"]), text(row["itemType"]), text(row["itemId"]))) return row;
      return { ...row, itemModule: null, itemType: null, itemId: null };
    }),
  );
  // La misma regla que `core.activity.list`: ni lo anotado de una lista que pasó a privada, ni lo
  // de una borrada siendo privada; lo de una borrada a la vista de todos se conserva.
  const rules = await loadVisibilityRules();
  const visibleActivity: TableExport = { ...activity, where: (eb, { memberId }) => whereActivityVisible(eb, rules, memberId) };
  await document.collection(
    activity.as,
    filter(readTable(visibleActivity, scope), (row) => {
      const refModule = text(row["refModule"]);
      const owner = text(row["event"]).split(".", 1)[0] ?? "";
      // Lo anotado de un documento que no sale (su entidad no se ha exportado), tampoco.
      if (refModule === "core" && row["refType"] === "document" && unexportedDocumentIds.has(text(row["refId"]))) return false;
      return !entities.skipped.has(owner) && !entities.skipped.has(refModule);
    }),
  );

  const files: AttachmentFile[] = [];
  // La imagen de perfil está enlazada a la CUENTA (`core/user`), en el hogar personal: sale como
  // imagen de su miembro, sin publicar el identificador de la cuenta.
  const accounts = await scope.db.selectFrom("core_member").select(["id", "userId"]).where("userId", "is not", null).execute();
  const memberOf = new Map(accounts.map((row) => [row.userId, row.id]));
  const reference = (link: AttachmentReference): AttachmentReference | null => {
    if (link.moduleId === "core" && link.entityType === "user") {
      const memberId = memberOf.get(link.entityId);
      return memberId === undefined ? null : { ...link, entityType: "member", entityId: memberId };
    }
    return visible(link.moduleId, link.entityType, link.entityId) ? link : null;
  };
  await document.collection(
    "attachments",
    (async function* () {
      for await (const { record, storageKey } of attachmentsForExport(scope, reference)) {
        files.push({ id: record.id, storageKey, path: record.path, mimeType: record.mimeType, sizeBytes: record.sizeBytes });
        yield record;
      }
    })(),
  );
  return files;
}
