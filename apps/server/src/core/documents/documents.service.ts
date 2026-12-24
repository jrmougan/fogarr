import type { ArchiveEntry, Attachment, Document, DocumentCreateInput, DocumentListInput, DocumentRemoveOutput, DocumentUpdateInput, Page } from "@fogarr/core/contract";
import { DEFAULT_PAGE_LIMIT } from "@fogarr/core/contract";
import {
  DOCUMENT_EXPIRING_SOON_DAYS,
  entityRefKey,
  ForbiddenError,
  isDocumentKindAllowed,
  isModuleId,
  isReminderDate,
  NotFoundError,
  roleAtLeast,
  ValidationError,
  type EntityRef,
  type ModuleId,
} from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { normalizeText } from "@fogarr/core/lib/text";
import { link, listForMany, unlink } from "@/core/attachments";
import { instantFromDb, type TenantDb } from "@/core/db";
import { canReadDocument, canReadModuleEntity, documentDeletionChanges, documentKindPermission, readableDocumentIds, whereDocumentReadable } from "@/core/document-access";
import { emit } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { matchesSearch, textMatches, toSearchQuery } from "@/core/text-search";
import { cancelDocumentExpiry, lockSeries, upsertDocumentExpiry, type ReminderSource } from "@/core/reminders";
import { documentsConfig } from "./config";

// Archivador de documentos del hogar (docs/spec/01-nucleo.md, RF-NUC-75, RF-NUC-76 y
// RF-NUC-167; 02-arquitectura-modular.md, 6.13; docs/cambios/2026-12-20-contactos-y-archivador.md).
//
//  - LEER un documento lo decide `@/core/document-access` (la misma regla para la descarga de sus
//    ficheros, su recordatorio y su actividad). Lo que no se puede leer responde 404.
//  - ESCRIBIR exige el permiso `core.document.*` y, si tiene entidad de origen, acceso de
//    ESCRITURA a su módulo: quien lo lee y no puede cambiarlo recibe 403.
//  - Sus ficheros son adjuntos enlazados a `core`/`document` con rol `document`.
//  - Con `expiresOn` (y sin archivar) lleva el recordatorio `core.document.expiry`, en la MISMA
//    transacción que guarda el documento, que antes bloquea su fila.
//  - Ni el evento ni la actividad llevan el título (decisión 1 de la propuesta).
//
// BLOQUEOS: emisor nuevo (al crear) → series de recordatorios (`lockSeries`) → documentos. La clave
// de las series va ANTES que ninguna fila de documento: quien borra una entidad ya la tiene cuando
// llega a sus documentos, porque antes cancela otros recordatorios. Es de todo el hogar, así que
// sirve también para que crear un documento de una entidad y borrar esa entidad vayan uno detrás de
// otro. Quien borra toma la fila de su entidad antes que la clave; aquí la entidad solo se lee.

const COLUMNS = [
  "id",
  "title",
  "kind",
  "subjectModule",
  "subjectType",
  "subjectId",
  "documentNumber",
  "issuerName",
  "issuerContactId",
  "issuedOn",
  "expiresOn",
  "notes",
  "archivedAt",
  "archivedWithSubject",
  "createdByMemberId",
  "createdAt",
  "updatedAt",
] as const;

interface DocumentRow {
  id: string;
  title: string;
  kind: string;
  subjectModule: string | null;
  subjectType: string | null;
  subjectId: string | null;
  documentNumber: string | null;
  issuerName: string | null;
  issuerContactId: string | null;
  issuedOn: string | null;
  expiresOn: string | null;
  notes: string | null;
  archivedAt: Date | null;
  archivedWithSubject: boolean;
  createdByMemberId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const notFound = () => new NotFoundError("Documento no encontrado");
const documentRef = (id: string): EntityRef => ({ moduleId: "core", entityType: "document", entityId: id });

function subjectOf(row: Pick<DocumentRow, "subjectModule" | "subjectType" | "subjectId">): EntityRef | null {
  if (row.subjectModule === null || row.subjectType === null || row.subjectId === null || !isModuleId(row.subjectModule)) return null;
  return { moduleId: row.subjectModule, entityType: row.subjectType, entityId: row.subjectId };
}

const searchTextOf = (row: Pick<DocumentRow, "title" | "documentNumber" | "issuerName">) =>
  normalizeText([row.title, row.documentNumber, row.issuerName].filter((value): value is string => Boolean(value)).join(" "));

// ----- Permisos ----------------------------------------------------------------------

/**
 * ¿Puede ESCRIBIR en el módulo (acceso `WRITE`, RF-NUC-36)? El contexto no lo dice directamente:
 * se pregunta por una escritura cualquiera del módulo y se mira si lo que la impide es el módulo
 * o el acceso (no el rol, que cada permiso tiene el suyo).
 */
function canWriteModule(ctx: HouseholdContext, moduleId: string): boolean {
  if (!isModuleId(moduleId) || !ctx.canAccessModule(moduleId)) return false;
  const descriptor = documentsConfig().descriptors.find((candidate) => candidate.id === moduleId);
  const write = descriptor?.permissions.find((permission) => permission.key.split(".").at(-1) !== "read");
  if (!write) return true;
  const denial = ctx.denial(write.key);
  return denial !== "module" && denial !== "access";
}

const canRead = (ctx: HouseholdContext, row: DocumentRow) => canReadDocument(ctx, row);

/** Escritura sobre un documento que el miembro YA puede leer: permiso y, con entidad, acceso de escritura a su módulo. */
function canWrite(ctx: HouseholdContext, row: DocumentRow, permission: string): boolean {
  if (!ctx.can(permission)) return false;
  return row.subjectModule === null || canWriteModule(ctx, row.subjectModule);
}

/** `core.document.delete` es `ownOnly`: por debajo de `ADMIN`, solo los que creó. */
const canDelete = (ctx: HouseholdContext, row: DocumentRow) =>
  canWrite(ctx, row, "core.document.delete") && (roleAtLeast(ctx.member.role, "ADMIN") || row.createdByMemberId === ctx.member.id);

function requireWrite(ctx: HouseholdContext, row: DocumentRow, permission: string): void {
  if (!canWrite(ctx, row, permission)) throw new ForbiddenError("Sin permiso", { permission });
}

/** Si el tipo declara un permiso propio, hace falta para crearlo o pasarlo a ese tipo. */
function requireKindPermission(ctx: HouseholdContext, kind: string): void {
  const permission = documentKindPermission(kind);
  if (permission !== undefined && !ctx.can(permission)) throw new ForbiddenError("Sin permiso", { permission });
}

function assertKind(kind: string, subjectModule: string | null): void {
  if (!isDocumentKindAllowed(kind, subjectModule, documentsConfig().descriptors)) throw new ValidationError("Tipo de documento no válido", { field: "kind" });
}

function assertDates(issuedOn: string | null, expiresOn: string | null): void {
  if (expiresOn !== null && !isReminderDate(expiresOn)) throw new ValidationError("Fecha de caducidad fuera de rango", { field: "expiresOn" });
  if (issuedOn !== null && expiresOn !== null && expiresOn < issuedOn) throw new ValidationError("Caduca antes de emitirse", { field: "expiresOn" });
}

/**
 * La entidad de origen (RF-NUC-167 a): de un tipo que admite adjuntos y ve todo el hogar (si no, 422) y que existe
 * en el hogar y el miembro ve (si no, 404, también con el módulo inactivo o sin acceso); para
 * crear, con acceso de escritura al módulo (403).
 */
async function assertSubject(ctx: HouseholdContext, subject: EntityRef): Promise<void> {
  const { descriptors, resolver } = documentsConfig();
  const entity = descriptors.find((descriptor) => descriptor.id === subject.moduleId)?.entities.find((candidate) => candidate.type === subject.entityType);
  if (!entity?.attachable || entity.memberScoped || subject.moduleId === "core") throw new ValidationError("La entidad no admite documentos", { field: "subject", reason: "NOT_ATTACHABLE" });
  const missing = () => new NotFoundError("Entidad no encontrada");
  if (!canReadModuleEntity(ctx, subject.moduleId, subject.entityType)) throw missing();
  const load = resolver(subject.moduleId, subject.entityType);
  if (!load) throw missing();
  const resolved = await (await load())(ctx, [subject.entityId]);
  if (!resolved.some((item) => item.id === subject.entityId)) throw missing();
  if (!canWriteModule(ctx, subject.moduleId)) throw new ForbiddenError("Sin acceso de escritura al módulo", { module: subject.moduleId });
}

/** El emisor, un contacto de ESTE hogar (404 si no). */
async function assertContact(db: TenantDb, contactId: string): Promise<void> {
  // `FOR KEY SHARE`: un borrado simultáneo del contacto espera a que esta escritura confirme y
  // después vacía la referencia; sin él, la clave foránea fallaría con un 500 (RF-NUC-166 e).
  const found = await db.selectFrom("core_contact").select("id").where("id", "=", contactId).forKeyShare().executeTakeFirst();
  if (!found) throw new NotFoundError("Contacto no encontrado");
}

// ----- Lectura -------------------------------------------------------------------------

function toDocument(ctx: HouseholdContext, row: DocumentRow, attachments: Attachment[]): Document {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    subject: subjectOf(row),
    documentNumber: row.documentNumber,
    issuerName: row.issuerName,
    issuerContactId: row.issuerContactId,
    issuedOn: row.issuedOn,
    expiresOn: row.expiresOn,
    notes: row.notes,
    archivedAt: instantFromDb(row.archivedAt),
    archivedWithSubject: row.archivedWithSubject,
    attachments,
    createdByMemberId: row.createdByMemberId,
    canUpdate: canWrite(ctx, row, "core.document.update"),
    canDelete: canDelete(ctx, row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Los documentos con sus ficheros, de una vez. */
async function toDocuments(ctx: HouseholdContext, rows: readonly DocumentRow[]): Promise<Document[]> {
  if (rows.length === 0) return [];
  const files = await listForMany(ctx, rows.map((row) => documentRef(row.id)), "document");
  return rows.map((row) => toDocument(ctx, row, files.get(entityRefKey(documentRef(row.id))) ?? []));
}

/** Consulta base: solo los documentos que el miembro puede leer. */
const readable = (ctx: HouseholdContext, db: TenantDb = ctx.db) =>
  db
    .selectFrom("core_document")
    .select(COLUMNS)
    .where((eb) => whereDocumentReadable(eb, ctx));

/** Lee (y, con `tx`, bloquea, detrás de las series de recordatorios) un documento que el miembro puede leer; si no, 404. */
async function findReadable(ctx: HouseholdContext, documentId: string, tx?: TenantDb): Promise<DocumentRow> {
  if (tx) await lockSeries(tx);
  const query = (tx ?? ctx.db).selectFrom("core_document").select(COLUMNS).where("id", "=", documentId);
  const row = tx ? await query.forUpdate().executeTakeFirst() : await query.executeTakeFirst();
  if (!row || !canRead(ctx, row)) throw notFound();
  return row;
}

async function loadDocument(ctx: HouseholdContext, documentId: string): Promise<Document> {
  const [document] = await toDocuments(ctx, [await findReadable(ctx, documentId)]);
  if (!document) throw notFound();
  return document;
}

/** `contract.core.documents.get`. */
export async function getDocument(ctx: HouseholdContext, documentId: string): Promise<Document> {
  requirePermission(ctx, "core.document.read");
  return loadDocument(ctx, documentId);
}

// ----- El archivador -----------------------------------------------------------------

const CURSOR = /^(\d{1,16})_([A-Za-z0-9_-]{1,64})$/;

interface Cursor {
  at: Date;
  id: string;
}

function parseCursor(value: string | undefined): Cursor | null {
  if (value === undefined) return null;
  const match = CURSOR.exec(value);
  if (!match) throw new ValidationError("Cursor no válido", { field: "cursor" });
  return { at: new Date(Number(match[1])), id: match[2] as string };
}

const cursorOf = (at: Date, id: string) => `${at.getTime()}_${id}`;

/** Lo mismo que `LIKE`, con los comodines escapados: el texto se busca literal. */

function subjectFilterOf(input: DocumentListInput): EntityRef | null {
  const { subjectModule, subjectType, subjectId } = input;
  if (subjectModule === undefined && subjectType === undefined && subjectId === undefined) return null;
  if (subjectModule === undefined || subjectType === undefined || subjectId === undefined) {
    throw new ValidationError("La entidad de origen va con sus tres datos", { field: "subjectId" });
  }
  return { moduleId: subjectModule, entityType: subjectType, entityId: subjectId };
}

type Ordered<T> = { at: Date; id: string; value: T };

/** Documentos de una página del archivador. */
async function documentPage(ctx: HouseholdContext, input: DocumentListInput, subject: EntityRef | null, cursor: Cursor | null, size: number): Promise<DocumentRow[]> {
  let query = readable(ctx);
  if (!input.includeArchived) query = query.where("archivedAt", "is", null);
  if (input.module === "core") query = query.where("subjectModule", "is", null);
  else if (input.module !== undefined) query = query.where("subjectModule", "=", input.module);
  if (subject) query = query.where("subjectModule", "=", subject.moduleId).where("subjectType", "=", subject.entityType).where("subjectId", "=", subject.entityId);
  if (input.kind !== undefined) query = query.where("kind", "=", input.kind);
  const text = toSearchQuery(input.q ?? "");
  if (text.words.length > 0) query = query.where((eb) => matchesSearch(eb, { stored: ["searchText"] }, text));
  if (input.expiresBefore !== undefined) query = query.where("expiresOn", "<", input.expiresBefore);
  if (input.expiringSoon) {
    const limit = addToPlainDate(todayIn(ctx.household.timezone, ctx.now), { days: DOCUMENT_EXPIRING_SOON_DAYS });
    query = query.where("expiresOn", "<=", limit);
  }
  if (cursor) query = query.where((eb) => eb.or([eb("createdAt", "<", cursor.at), eb.and([eb("createdAt", "=", cursor.at), eb("id", "<", cursor.id)])]));
  return query.orderBy("createdAt", "desc").orderBy("id", "desc").limit(size).execute();
}

interface FileHit {
  id: string;
  createdAt: Date;
}

const FILE_BATCH = 200;

/**
 * Adjuntos con rol `document` o `invoice` enlazados DIRECTAMENTE a entidades de módulos que el
 * miembro ve (RF-NUC-76 c): con el `readPermission` de su entidad, sin `invoice` para un
 * `LIMITED`, nunca `receipt`, y sin los que ya salen dentro de un documento que ve.
 */
async function filePage(ctx: HouseholdContext, input: DocumentListInput, subject: EntityRef | null, cursor: Cursor | null, size: number, roles: readonly ("document" | "invoice")[], matches?: (text: string) => boolean): Promise<FileHit[]> {
  const pairs = documentsConfig().descriptors.flatMap((descriptor) =>
    descriptor.entities.filter((entity) => canReadModuleEntity(ctx, descriptor.id, entity.type)).map((entity) => [descriptor.id, entity.type] as const),
  );
  if (pairs.length === 0) return [];
  const moduleFilter = input.module;
  const shownDocuments = (() => {
    const query = readableDocumentIds(ctx.db, ctx);
    return input.includeArchived ? query : query.where("core_document.archivedAt", "is", null);
  })();
  const text = toSearchQuery(input.q ?? "");
  const accepts = matches ?? (text.words.length === 0 ? null : (value: string) => textMatches(value, text));

  const base = ctx.db
    .selectFrom("core_attachment")
    .select(["core_attachment.id", "core_attachment.createdAt", "core_attachment.title", "core_attachment.originalName"])
    .where("core_attachment.deletedAt", "is", null)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("core_attachment_link as entry")
          .select("entry.id")
          .whereRef("entry.attachmentId", "=", "core_attachment.id")
          .where("entry.role", "in", [...roles])
          .where((inner) => inner.or(pairs.map(([moduleId, entityType]) => inner.and([inner("entry.refModule", "=", moduleId), inner("entry.refType", "=", entityType)]))))
          .where((inner) =>
            inner.and([
              ...(moduleFilter !== undefined ? [inner("entry.refModule", "=", moduleFilter)] : []),
              ...(subject
                ? [inner("entry.refModule", "=", subject.moduleId), inner("entry.refType", "=", subject.entityType), inner("entry.refId", "=", subject.entityId)]
                : []),
            ]),
          ),
      ),
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("core_attachment_link as inside")
            .select("inside.id")
            .whereRef("inside.attachmentId", "=", "core_attachment.id")
            .where("inside.refModule", "=", "core")
            .where("inside.refType", "=", "document")
            .where("inside.refId", "in", shownDocuments),
        ),
      ),
    );

  // El texto se compara normalizado (sin tildes): se lee por tandas hasta llenar la página.
  const hits: FileHit[] = [];
  let after = cursor;
  for (;;) {
    const from = after;
    const query = from
      ? base.where((eb) => eb.or([eb("core_attachment.createdAt", "<", from.at), eb.and([eb("core_attachment.createdAt", "=", from.at), eb("core_attachment.id", "<", from.id)])]))
      : base;
    const batchSize = accepts === null ? size : FILE_BATCH;
    const rows = await query.orderBy("core_attachment.createdAt", "desc").orderBy("core_attachment.id", "desc").limit(batchSize).execute();
    for (const row of rows) {
      if (accepts === null || accepts(`${row.title ?? ""} ${row.originalName}`)) hits.push({ id: row.id, createdAt: row.createdAt });
      if (hits.length >= size) return hits;
    }
    const last = rows.at(-1);
    if (rows.length < batchSize || !last) return hits;
    after = { at: last.createdAt, id: last.id };
  }
}

/** Para cada adjunto de la página, la entidad (visible) por la que sale y su papel, y su ficha. */
async function fileEntries(ctx: HouseholdContext, hits: readonly FileHit[], input: DocumentListInput, subject: EntityRef | null, roles: readonly string[]): Promise<Map<string, ArchiveEntry>> {
  const entries = new Map<string, ArchiveEntry>();
  if (hits.length === 0) return entries;
  const links = await ctx.db
    .selectFrom("core_attachment_link")
    .select(["attachmentId", "refModule", "refType", "refId", "role"])
    .where("attachmentId", "in", hits.map((hit) => hit.id))
    .where("role", "in", [...roles])
    .where("refModule", "<>", "core")
    .orderBy("position")
    .orderBy("id")
    .execute();
  const chosen = new Map<string, { ref: EntityRef; role: "document" | "invoice" }>();
  for (const item of links) {
    if (chosen.has(item.attachmentId) || !isModuleId(item.refModule) || !canReadModuleEntity(ctx, item.refModule, item.refType)) continue;
    if (input.module !== undefined && item.refModule !== input.module) continue;
    if (subject && (item.refModule !== subject.moduleId || item.refType !== subject.entityType || item.refId !== subject.entityId)) continue;
    if (item.role !== "document" && item.role !== "invoice") continue;
    chosen.set(item.attachmentId, { ref: { moduleId: item.refModule, entityType: item.refType, entityId: item.refId }, role: item.role });
  }
  const files = await listForMany(ctx, [...chosen.values()].map((item) => item.ref));
  for (const [attachmentId, { ref, role }] of chosen) {
    const attachment = files.get(entityRefKey(ref))?.find((candidate) => candidate.id === attachmentId);
    if (attachment) entries.set(attachmentId, { type: "attachment", attachment, role, ref });
  }
  return entries;
}

/** Las facturas muestran importes: no salen en el archivador de un `LIMITED` (RF-NUC-76 c). */
const archiveRoles = (ctx: HouseholdContext) => (roleAtLeast(ctx.member.role, "MEMBER") ? (["document", "invoice"] as const) : (["document"] as const));

/**
 * Búsqueda global (RF-NUC-120): lo mismo que enseña el archivador sin archivados, documentos
 * primero y después los ficheros de las entidades de los módulos, que llevan a su entidad. Las
 * consultas van una detrás de otra: quien llama está en una transacción.
 */
export async function searchDocuments(ctx: HouseholdContext, matches: (text: string) => boolean, limit: number): Promise<Array<{ ref: EntityRef; title: string }>> {
  if (!ctx.can("core.document.read")) return [];
  const rows = await readable(ctx).where("archivedAt", "is", null).orderBy("createdAt", "desc").orderBy("id", "desc").execute();
  const found = rows.filter((row) => matches(searchTextOf(row))).slice(0, limit).map((row) => ({ ref: documentRef(row.id), title: row.title }));
  if (found.length >= limit) return found;
  const roles = archiveRoles(ctx);
  const hits = await filePage(ctx, {}, null, null, limit - found.length, roles, matches);
  const entries = await fileEntries(ctx, hits, {}, null, roles);
  for (const hit of hits) {
    const entry = entries.get(hit.id);
    if (entry?.type === "attachment") found.push({ ref: entry.ref as EntityRef, title: entry.attachment.title ?? entry.attachment.originalName });
  }
  return found;
}

/**
 * `contract.core.documents.list` (RF-NUC-76): documentos que el miembro puede leer y ficheros de
 * las entidades de los módulos, de lo más reciente a lo más antiguo, con un cursor común a las
 * dos fuentes (`<epochms>_<id>`). `kind`, `expiresBefore` y `expiringSoon` dejan solo documentos;
 * `module=core`, solo los generales.
 */
export async function listDocuments(ctx: HouseholdContext, input: DocumentListInput): Promise<Page<ArchiveEntry>> {
  requirePermission(ctx, "core.document.read");
  const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
  const cursor = parseCursor(input.cursor);
  const subject = subjectFilterOf(input);
  const onlyDocuments = input.kind !== undefined || input.expiresBefore !== undefined || input.expiringSoon === true || input.module === "core";
  const roles = archiveRoles(ctx);

  const [rows, hits] = await Promise.all([
    documentPage(ctx, input, subject, cursor, limit + 1),
    onlyDocuments ? Promise.resolve([]) : filePage(ctx, input, subject, cursor, limit + 1, roles),
  ]);
  const merged: Ordered<{ document: DocumentRow } | { file: FileHit }>[] = [
    ...rows.map((row) => ({ at: row.createdAt, id: row.id, value: { document: row } })),
    ...hits.map((hit) => ({ at: hit.createdAt, id: hit.id, value: { file: hit } })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const page = merged.slice(0, limit);
  const last = page.at(-1);

  const documents = new Map((await toDocuments(ctx, page.flatMap((item) => ("document" in item.value ? [item.value.document] : [])))).map((document) => [document.id, document]));
  const files = await fileEntries(ctx, page.flatMap((item) => ("file" in item.value ? [item.value.file] : [])), input, subject, roles);
  const items = page.flatMap((item): ArchiveEntry[] => {
    if ("document" in item.value) {
      const document = documents.get(item.value.document.id);
      return document ? [{ type: "document", document }] : [];
    }
    const entry = files.get(item.value.file.id);
    return entry ? [entry] : [];
  });
  return { items, nextCursor: merged.length > limit && last ? cursorOf(last.at, last.id) : null };
}

/** Para los módulos: los documentos (sin archivar) de una entidad que el miembro puede leer. */
export async function listDocumentsFor(ctx: HouseholdContext, ref: EntityRef): Promise<Document[]> {
  const rows = await readable(ctx)
    .where("subjectModule", "=", ref.moduleId)
    .where("subjectType", "=", ref.entityType)
    .where("subjectId", "=", ref.entityId)
    .where("archivedAt", "is", null)
    .orderBy("createdAt", "desc")
    .orderBy("id", "desc")
    .execute();
  return toDocuments(ctx, rows);
}

/** Para la pantalla de inicio de un módulo: los que caducan antes de `before`, de todas sus entidades. */
export async function listExpiringDocuments(ctx: HouseholdContext, opts: { moduleId: ModuleId; before: string }): Promise<Document[]> {
  const rows = await readable(ctx)
    .where("subjectModule", "=", opts.moduleId)
    .where("archivedAt", "is", null)
    .where("expiresOn", "is not", null)
    .where("expiresOn", "<", opts.before)
    .orderBy("expiresOn", "asc")
    .orderBy("id", "asc")
    .execute();
  return toDocuments(ctx, rows);
}

/** Resolutor de `core`/`document` para `resolveEntities`: solo los que el miembro puede leer. */
export async function resolveDocuments(ctx: HouseholdContext, ids: string[]): Promise<Array<{ id: string; title: string; subtitle?: string; href: string }>> {
  if (ids.length === 0 || !ctx.can("core.document.read")) return [];
  const rows = await readable(ctx).where("id", "in", ids).execute();
  return rows.map((row) => ({ id: row.id, title: row.title, href: `/documents?open=${row.id}` }));
}

// ----- Escritura -----------------------------------------------------------------------

const reminderSource = (ctx: HouseholdContext, db: TenantDb): ReminderSource => ({
  householdId: ctx.householdId,
  db,
  actor: { kind: ctx.actor.kind, memberId: ctx.member.id },
  now: ctx.now,
});

/** Deja el recordatorio de caducidad como dice la fila: con fecha y sin archivar, pendiente; si no, cancelado. */
async function syncExpiry(ctx: HouseholdContext, tx: TenantDb, row: Pick<DocumentRow, "id" | "title" | "expiresOn" | "archivedAt">): Promise<void> {
  const source = reminderSource(ctx, tx);
  if (row.expiresOn !== null && row.archivedAt === null) await upsertDocumentExpiry(source, { documentId: row.id, expiresOn: row.expiresOn, title: row.title });
  else await cancelDocumentExpiry(source, [row.id]);
}

const eventPayload = (row: Pick<DocumentRow, "id" | "kind" | "subjectModule" | "subjectType" | "subjectId">) => ({ documentId: row.id, kind: row.kind, subject: subjectOf(row) });

/** Crea un documento con ficheros ya subidos (RF-NUC-76, RF-NUC-167). */
export async function createDocument(ctx: HouseholdContext, input: DocumentCreateInput): Promise<Document> {
  requirePermission(ctx, "core.document.create");
  const subject: EntityRef | null = input.subject ?? null;
  assertKind(input.kind, subject?.moduleId ?? null);
  if (subject) await assertSubject(ctx, subject);
  requireKindPermission(ctx, input.kind);
  const issuedOn = input.issuedOn ?? null;
  const expiresOn = input.expiresOn ?? null;
  assertDates(issuedOn, expiresOn);

  const id = createId();
  await ctx.db.transaction(async (tx) => {
    if (input.issuerContactId !== undefined) await assertContact(tx, input.issuerContactId);
    if (subject) {
      // Otra vez, ya con la clave: si la entidad se acaba de borrar, 404; si se borra ahora, quien la
      // borra espera en `removeDocumentsFor` y encuentra este documento.
      await lockSeries(tx);
      await assertSubject({ ...ctx, db: tx }, subject);
    }
    const row = {
      id,
      title: input.title,
      kind: input.kind,
      subjectModule: subject?.moduleId ?? null,
      subjectType: subject?.entityType ?? null,
      subjectId: subject?.entityId ?? null,
      documentNumber: input.documentNumber ?? null,
      issuerName: input.issuerName ?? null,
      issuerContactId: input.issuerContactId ?? null,
      issuedOn,
      expiresOn,
      notes: input.notes ?? null,
      archivedAt: null,
      createdByMemberId: ctx.member.id,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    };
    await tx.insertInto("core_document").values({ ...row, searchText: searchTextOf(row) }).execute();
    const inside = { ...ctx, db: tx };
    // `link` responde 404 si el adjunto no es del hogar o el miembro no puede verlo.
    for (const attachmentId of new Set(input.attachmentIds ?? [])) await link(inside, attachmentId, documentRef(id), "document");
    await syncExpiry(ctx, tx, row);
    await emit(ctx, "core.document.created", eventPayload(row), { tx, ref: documentRef(id) });
  });
  return loadDocument(ctx, id);
}

/**
 * Cambia un documento (RF-NUC-76): lo no enviado no cambia; `null` vacía. `attachmentIds`
 * sustituye el conjunto de ficheros. `archived` archiva o desarchiva a mano (deja
 * `archivedWithSubject` en `false`). La fila se bloquea antes de tocar el recordatorio: dos
 * cambios de fecha simultáneos dejan uno solo pendiente.
 */
export async function updateDocument(ctx: HouseholdContext, input: DocumentUpdateInput & { documentId: string }): Promise<Document> {
  requirePermission(ctx, "core.document.update");
  await ctx.db.transaction(async (tx) => {
    const current = await findReadable(ctx, input.documentId, tx);
    requireWrite(ctx, current, "core.document.update");
    const kind = input.kind ?? current.kind;
    if (kind !== current.kind) {
      assertKind(kind, current.subjectModule);
      requireKindPermission(ctx, kind);
    }
    const pick = <K extends keyof DocumentUpdateInput & keyof DocumentRow>(key: K): DocumentRow[K] =>
      (input[key] === undefined ? current[key] : (input[key] as DocumentRow[K]));
    const issuedOn = pick("issuedOn");
    const expiresOn = pick("expiresOn");
    assertDates(issuedOn, expiresOn);
    // El emisor que ya tenía no se comprueba: lo garantiza la clave foránea y, con el documento
    // bloqueado, un borrado simultáneo del contacto espera para vaciarlo. Bloquear además el
    // contacto sería tomarlos en el orden contrario al del borrado.
    if (input.issuerContactId && input.issuerContactId !== current.issuerContactId) await assertContact(tx, input.issuerContactId);
    const archivedAt = input.archived === undefined ? current.archivedAt : input.archived ? (current.archivedAt ?? ctx.now) : null;
    const next = {
      title: input.title ?? current.title,
      kind,
      documentNumber: pick("documentNumber"),
      issuerName: pick("issuerName"),
      issuerContactId: pick("issuerContactId"),
      issuedOn,
      expiresOn,
      notes: pick("notes"),
      archivedAt,
      // Archivar o desarchivar a mano: ya no vuelve con su entidad.
      archivedWithSubject: input.archived === undefined ? current.archivedWithSubject : false,
      updatedAt: ctx.now,
    };
    await tx
      .updateTable("core_document")
      .set({ ...next, searchText: searchTextOf(next) })
      .where("id", "=", current.id)
      .execute();

    if (input.attachmentIds !== undefined) {
      const ref = documentRef(current.id);
      const inside = { ...ctx, db: tx };
      const linked = await tx
        .selectFrom("core_attachment_link")
        .select("attachmentId")
        .where("refModule", "=", "core")
        .where("refType", "=", "document")
        .where("refId", "=", current.id)
        .execute();
      const before = new Set(linked.map((row) => row.attachmentId));
      const wanted = new Set(input.attachmentIds);
      // Un fichero quitado se desenlaza; si no le queda ningún enlace, lo recoge la purga (RF-NUC-74).
      for (const attachmentId of before) if (!wanted.has(attachmentId)) await unlink(inside, attachmentId, ref);
      for (const attachmentId of wanted) if (!before.has(attachmentId)) await link(inside, attachmentId, ref, "document");
      // En el orden en que llegan.
      for (const [position, attachmentId] of [...wanted].entries()) {
        await tx
          .updateTable("core_attachment_link")
          .set({ position })
          .where("refModule", "=", "core")
          .where("refType", "=", "document")
          .where("refId", "=", current.id)
          .where("attachmentId", "=", attachmentId)
          .execute();
      }
    }
    await syncExpiry(ctx, tx, { id: current.id, title: next.title, expiresOn: next.expiresOn, archivedAt: next.archivedAt });
    await emit(ctx, "core.document.updated", eventPayload({ ...current, kind }), { tx, ref: documentRef(current.id) });
  });
  return loadDocument(ctx, input.documentId);
}

/** Quita los enlaces de los ficheros de unos documentos (los que no tengan otro, los recoge la purga). */
async function unlinkFiles(tx: TenantDb, documentIds: readonly string[]): Promise<void> {
  if (documentIds.length === 0) return;
  await tx
    .deleteFrom("core_attachment_link")
    .where("refModule", "=", "core")
    .where("refType", "=", "document")
    .where("refId", "in", [...documentIds])
    .execute();
}

/** Borra filas ya bloqueadas: enlaces, recordatorio, fila y evento (con lo que decide quién ve su actividad). */
async function deleteRows(ctx: HouseholdContext, tx: TenantDb, rows: readonly DocumentRow[]): Promise<void> {
  if (rows.length === 0) return;
  const ids = rows.map((row) => row.id);
  await unlinkFiles(tx, ids);
  await cancelDocumentExpiry(reminderSource(ctx, tx), ids);
  await tx.deleteFrom("core_document").where("id", "in", ids).execute();
  for (const row of rows) {
    await emit(ctx, "core.document.deleted", eventPayload(row), { tx, ref: documentRef(row.id), changes: documentDeletionChanges(row) });
  }
}

/**
 * Borra un documento (RF-NUC-76 g): cancela su recordatorio y quita los enlaces de sus ficheros;
 * uno enlazado además a otra entidad se conserva. `ADMIN`, o un `MEMBER` los que creó.
 */
export async function removeDocument(ctx: HouseholdContext, documentId: string): Promise<DocumentRemoveOutput> {
  requirePermission(ctx, "core.document.delete");
  await ctx.db.transaction(async (tx) => {
    const current = await findReadable(ctx, documentId, tx);
    if (!canDelete(ctx, current)) throw new ForbiddenError("Solo quien lo creó o un administrador puede borrarlo", { permission: "core.document.delete" });
    await deleteRows(ctx, tx, [current]);
  });
  return { id: documentId, removed: true };
}

// ----- Para los módulos (sin `core.document.*`: ya han comprobado su permiso) ------------
//
// Las tres toman la clave de las series de recordatorios, haya documentos o no: se llaman cuando el
// módulo ya ha bloqueado TODAS las filas suyas que vaya a tocar.

/** Lee y bloquea los documentos de unas entidades, incluidos los que se estuvieran creando. */
async function lockFor(tx: TenantDb, refs: readonly EntityRef[]): Promise<DocumentRow[]> {
  if (refs.length === 0) return [];
  await lockSeries(tx);
  const wanted = new Map<string, EntityRef[]>();
  for (const ref of refs) {
    const key = `${ref.moduleId}.${ref.entityType}`;
    wanted.set(key, [...(wanted.get(key) ?? []), ref]);
  }
  const rows: DocumentRow[] = [];
  for (const [first, ...rest] of wanted.values()) {
    if (!first) continue;
    rows.push(
      ...(await tx
        .selectFrom("core_document")
        .select(COLUMNS)
        .where("subjectModule", "=", first.moduleId)
        .where("subjectType", "=", first.entityType)
        .where("subjectId", "in", [first, ...rest].map((ref) => ref.entityId))
        .orderBy("id")
        .forUpdate()
        .execute()),
    );
  }
  return rows;
}

/**
 * Cuántos documentos tiene cada entidad (de un mismo tipo), los pueda leer o no quien pregunta: para
 * avisar antes de borrarla sin decir cuáles son. Las que no tienen ninguno no salen.
 */
export async function countDocumentsOf(db: TenantDb, { moduleId, entityType }: Pick<EntityRef, "moduleId" | "entityType">, ids: readonly string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .selectFrom("core_document")
    .select(["subjectId", (eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")])
    .where("subjectModule", "=", moduleId)
    .where("subjectType", "=", entityType)
    .where("subjectId", "in", ids)
    .groupBy("subjectId")
    .execute();
  return new Map(rows.map((row) => [String(row.subjectId), row.count]));
}

/** El módulo archiva su entidad: archiva sus documentos con `archivedWithSubject` y cancela sus avisos. */
export async function archiveDocumentsFor(ctx: HouseholdContext, ref: EntityRef, opts: { tx?: TenantDb } = {}): Promise<void> {
  await (opts.tx ?? ctx.db).transaction(async (tx) => {
    const rows = (await lockFor(tx, [ref])).filter((row) => row.archivedAt === null);
    if (rows.length === 0) return;
    const ids = rows.map((row) => row.id);
    await tx.updateTable("core_document").set({ archivedAt: ctx.now, archivedWithSubject: true, updatedAt: ctx.now }).where("id", "in", ids).execute();
    await cancelDocumentExpiry(reminderSource(ctx, tx), ids);
  });
}

/** El módulo recupera su entidad: vuelven SOLO los que archivó `archiveDocumentsFor`, con su aviso. */
export async function restoreDocumentsFor(ctx: HouseholdContext, ref: EntityRef, opts: { tx?: TenantDb } = {}): Promise<void> {
  await (opts.tx ?? ctx.db).transaction(async (tx) => {
    const rows = (await lockFor(tx, [ref])).filter((row) => row.archivedWithSubject);
    if (rows.length === 0) return;
    await tx
      .updateTable("core_document")
      .set({ archivedAt: null, archivedWithSubject: false, updatedAt: ctx.now })
      .where("id", "in", rows.map((row) => row.id))
      .execute();
    for (const row of rows) await syncExpiry(ctx, tx, { ...row, archivedAt: null });
  });
}

/**
 * El módulo borra su entidad: borra sus documentos, sus enlaces y sus recordatorios. En la MISMA
 * transacción que borra la fila, y con esa fila ya bloqueada: así ninguno que se cree a la vez queda sin dueño.
 * Lo que se va con ella en cascada (los registros de un vehículo, los recibos de un contrato) va en `refs`.
 * Toda entidad `attachable` que se pueda borrar la llama: lo recorre `documents-subjects.int.test.ts`.
 */
export async function removeDocumentsFor(ctx: HouseholdContext, refs: EntityRef | readonly EntityRef[], opts: { tx?: TenantDb } = {}): Promise<void> {
  await (opts.tx ?? ctx.db).transaction(async (tx) => {
    await deleteRows(ctx, tx, await lockFor(tx, "entityId" in refs ? [refs] : refs));
  });
}
