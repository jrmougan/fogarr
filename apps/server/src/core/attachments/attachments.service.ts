import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import type { Attachment } from "@fogarr/core/contract";
import {
  entityRefKey,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  RateLimitedError,
  roleAtLeast,
  UnsupportedFileTypeError,
  ValidationError,
  type EntityRef,
  isModuleId,
} from "@fogarr/core/kernel";
import {
  ATTACHMENT_ROLES,
  ATTACHMENT_TITLE_MAX_LENGTH,
  downloadFileName,
  sanitizeFileName,
  type AttachmentRole,
  type AttachmentStoredType,
} from "@fogarr/core/lib/attachments";
import { createId } from "@fogarr/core/lib/ids";
import { cleanText, truncate } from "@fogarr/core/lib/text";
import { instantFromDb, type TenantDb } from "@/core/db";
import { readableDocumentsAmong } from "@/core/document-access";
import { emit } from "@/core/events";
import { logger, type HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ATTACHMENT_GUEST_UPLOAD_RULE, ATTACHMENT_UPLOAD_RULE, consumeRateLimit } from "@/core/rate-limit";
import { attachmentsConfig } from "./config";
import { detectAcceptedType } from "./detect";
import { assertAttachable, isDocumentRef, isHiddenFromMember, seenEntities } from "./entities";
import { ImageRejectedError, normalizeImage } from "./normalize";
import { insertWithinQuota } from "./quota";
import { storageKeyFor, thumbKeyOf, type StorageDriver } from "./storage";

// Servicio de adjuntos del núcleo (docs/spec/01-nucleo.md, apartado 3.8; firmas de
// docs/arquitectura/02-arquitectura-modular.md, apartado 6.3; almacenamiento y límites de
// docs/arquitectura/03-tenancy-y-seguridad.md, apartado 7).
//
// Todo se lee y se escribe con `ctx.db`: un `attachmentId` de otro hogar no encuentra fila y
// responde 404. La ruta en disco la compone el servidor con el `householdId` del contexto y
// un identificador propio; el nombre que dijo el cliente solo se guarda, saneado, para enseñarlo.
//
// El borrado emite `core.attachment.deleted` (docs/spec/01-nucleo.md, apartado 9.1).

const COLUMNS = [
  "id",
  "uploadedByMemberId",
  "storageKey",
  "originalName",
  "mimeType",
  "sizeBytes",
  "sha256",
  "width",
  "height",
  "title",
  "createdAt",
] as const;

interface AttachmentRow {
  id: string;
  uploadedByMemberId: string | null;
  storageKey: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
  title: string | null;
  createdAt: Date;
}

const IMAGE_TYPE = "image/webp" satisfies AttachmentStoredType;
const PDF_TYPE = "application/pdf" satisfies AttachmentStoredType;

/** El tipo almacenado solo puede ser uno de los dos; cualquier otra cosa en la fila es un error. */
export function storedTypeOf(row: Pick<AttachmentRow, "mimeType">): AttachmentStoredType {
  if (row.mimeType === IMAGE_TYPE || row.mimeType === PDF_TYPE) return row.mimeType;
  throw new Error("Adjunto con un tipo almacenado que no está en la lista cerrada");
}

function toAttachment(row: AttachmentRow): Attachment {
  return {
    id: row.id,
    mimeType: storedTypeOf(row),
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    hasThumb: row.mimeType === IMAGE_TYPE,
    // Se sanea también al devolverlo: lo guardado pudo llegar por otra vía (importación).
    originalName: sanitizeFileName(row.originalName),
    title: row.title,
    uploadedByMemberId: row.uploadedByMemberId,
    createdAt: instantFromDb(row.createdAt),
  };
}

export interface UploadOptions {
  title?: string | undefined;
}

/**
 * Sube un fichero al hogar (RF-NUC-70). Valida, normaliza y guarda:
 *
 *  1. Permiso `core.attachment.upload` (y hogar no archivado) y límite de subidas: 30 por
 *     minuto y usuario; los `GUEST` comparten además 50 al día por hogar.
 *  2. Tamaño: como mucho `FOGARR_MAX_UPLOAD_MB` (antes lo ha cortado `bodyLimit`).
 *  3. Tipo, por el CONTENIDO: JPEG, PNG, WebP o PDF. Lo demás, 422 `UNSUPPORTED_FILE_TYPE`.
 *  4. Las imágenes se recodifican (orientación, sin metadatos, 2560 px, WebP) con miniatura;
 *     los PDF se guardan tal cual.
 *  5. El fichero se escribe en el área temporal del almacén y solo se coloca en su sitio
 *     cuando está completo; si algo falla, no queda nada en disco.
 *  6. Cuota del hogar (RF-NUC-77), con el tamaño del fichero ya normalizado: 413 `QUOTA_EXCEEDED`.
 *
 * El adjunto nace sin enlaces: lo enlaza después el servicio que lo usa (`link`).
 *
 * La cabecera `Idempotency-Key` la atiende la cadena de guardas de `@/core/http`
 * (RF-NUC-160): un reenvío con la misma clave no llega aquí.
 */
export async function upload(ctx: HouseholdContext, file: File, options: UploadOptions = {}): Promise<Attachment> {
  requirePermission(ctx, "core.attachment.upload");
  const { storage, maxUploadBytes } = attachmentsConfig();
  await consumeUploadLimits(ctx);

  if (file.size > maxUploadBytes) throw new PayloadTooLargeError("El fichero es demasiado grande", { maxBytes: maxUploadBytes });
  if (file.size === 0) throw new UnsupportedFileTypeError("El fichero está vacío", { reason: "empty" });

  const id = createId();
  const temporary: string[] = [];
  const stored: string[] = [];
  const newTemporary = async () => {
    const path = await storage.temporaryPath();
    temporary.push(path);
    return path;
  };
  try {
    const received = await newTemporary();
    const { sha256, sizeBytes: receivedBytes } = await writeToDisk(file, received, maxUploadBytes);
    const detected = await detectAcceptedType(received);
    if (!detected) throw new UnsupportedFileTypeError("Tipo de fichero no admitido", { reason: "type" });

    let row: AttachmentRow;
    const base = {
      id,
      uploadedByMemberId: ctx.member.id,
      originalName: sanitizeFileName(file.name),
      sha256,
      title: cleanTitle(options.title),
      createdAt: ctx.now,
    };
    if (detected === PDF_TYPE) {
      const storageKey = storageKeyFor(ctx.householdId, id, "pdf", ctx.now);
      await storage.put(storageKey, received);
      stored.push(storageKey);
      row = { ...base, storageKey, mimeType: PDF_TYPE, sizeBytes: receivedBytes, width: null, height: null };
    } else {
      const [normalized, thumb] = [await newTemporary(), await newTemporary()];
      let image;
      try {
        image = await normalizeImage(received, normalized, thumb);
      } catch (error) {
        if (error instanceof ImageRejectedError) throw new UnsupportedFileTypeError(error.message, { reason: error.reason });
        throw error;
      }
      const storageKey = storageKeyFor(ctx.householdId, id, "webp", ctx.now);
      await storage.put(storageKey, normalized);
      stored.push(storageKey);
      await storage.put(thumbKeyOf(storageKey), thumb);
      stored.push(thumbKeyOf(storageKey));
      row = { ...base, storageKey, mimeType: IMAGE_TYPE, sizeBytes: image.sizeBytes, width: image.width, height: image.height };
    }

    const attachment = toAttachment(row);
    await insertWithinQuota(ctx.db, row);
    stored.length = 0; // guardado: ya no hay nada que deshacer
    return attachment;
  } catch (error) {
    await removeFromStorage(storage, stored);
    throw error;
  } finally {
    for (const path of temporary) await storage.discard(path).catch(() => undefined);
  }
}

async function consumeUploadLimits(ctx: HouseholdContext): Promise<void> {
  const who = ctx.actor.userId ?? `member:${ctx.member.id}`;
  const verdict = await consumeRateLimit(`attachment-upload:${who}`, ATTACHMENT_UPLOAD_RULE, ctx.now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiadas subidas", { retryAfterSeconds: verdict.retryAfterSeconds });
  if (ctx.member.role !== "GUEST") return;
  const guests = await consumeRateLimit(`attachment-upload-guests:${ctx.householdId}`, ATTACHMENT_GUEST_UPLOAD_RULE, ctx.now);
  if (!guests.allowed) throw new RateLimitedError("Demasiadas subidas", { retryAfterSeconds: guests.retryAfterSeconds });
}

function cleanTitle(title: string | undefined): string | null {
  const cleaned = title === undefined ? "" : cleanText(title.replace(/\p{Cc}/gu, " "));
  return cleaned.length === 0 ? null : truncate(cleaned, ATTACHMENT_TITLE_MAX_LENGTH);
}

/**
 * Vuelca el fichero recibido al área temporal, en flujo, calculando su sha256. Si pasase
 * del máximo (un `File` que mintiera sobre su tamaño), corta la escritura.
 */
async function writeToDisk(file: File, path: string, maxBytes: number): Promise<{ sha256: string; sizeBytes: number }> {
  const hash = createHash("sha256");
  let sizeBytes = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      sizeBytes += chunk.length;
      if (sizeBytes > maxBytes) return done(new PayloadTooLargeError("El fichero es demasiado grande", { maxBytes }));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(file.stream() as unknown as NodeReadableStream), meter, createWriteStream(path, { flags: "wx", mode: 0o600 }));
  return { sha256: hash.digest("hex"), sizeBytes };
}

async function removeFromStorage(storage: StorageDriver, keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    await storage.delete(key).catch((error: unknown) => logger.error({ err: error }, "no se ha podido borrar un fichero de adjunto"));
  }
}

async function findRow(ctx: HouseholdContext, attachmentId: string): Promise<AttachmentRow | null> {
  const row = await ctx.db.selectFrom("core_attachment").select(COLUMNS).where("id", "=", attachmentId).where("deletedAt", "is", null).executeTakeFirst();
  return row ?? null;
}

/**
 * ¿Puede este miembro VER el adjunto? (RF-NUC-71)
 *
 *  - Con enlaces: si ve alguna de las entidades a las que está enlazado (las del núcleo,
 *    siempre, salvo un documento del archivador, que exige poder leerlo; las de un módulo, con
 *    el módulo activo y accesible, el `readPermission` de la entidad si lo declara y, si no la ve
 *    todo el hogar, viéndola: `seenEntities`).
 *  - Sin enlaces (recién subido, o ya desenlazado): solo quien lo subió y `ADMIN` o superior.
 */
async function canSee(ctx: HouseholdContext, row: AttachmentRow): Promise<boolean> {
  const links = await ctx.db.selectFrom("core_attachment_link").select(["refModule", "refType", "refId"]).where("attachmentId", "=", row.id).execute();
  if (links.length === 0) return row.uploadedByMemberId === ctx.member.id || roleAtLeast(ctx.member.role, "ADMIN");
  const entities = links.filter((item) => !isDocumentRef(item.refModule, item.refType));
  if ((await seenEntities(ctx, entities.map((item) => ({ moduleId: item.refModule as EntityRef["moduleId"], entityType: item.refType, entityId: item.refId })))).length > 0) return true;
  const documentIds = links.filter((item) => isDocumentRef(item.refModule, item.refType)).map((item) => item.refId);
  return (await readableDocumentsAmong(ctx.db, ctx, documentIds)).size > 0;
}

/** De estas entidades, las que el miembro ve (y de las que, por tanto, ve los adjuntos). */
async function visibleRefs(ctx: HouseholdContext, refs: readonly EntityRef[]): Promise<EntityRef[]> {
  const documentIds = refs.filter((ref) => isDocumentRef(ref.moduleId, ref.entityType)).map((ref) => ref.entityId);
  const readable = await readableDocumentsAmong(ctx.db, ctx, documentIds);
  const seen = new Set(await seenEntities(ctx, refs.filter((ref) => !isDocumentRef(ref.moduleId, ref.entityType))));
  return refs.filter((ref) => (isDocumentRef(ref.moduleId, ref.entityType) ? readable.has(ref.entityId) : seen.has(ref)));
}

/** El adjunto, si existe en ESTE hogar y el miembro puede verlo; si no, 404 en los dos casos. */
async function requireVisible(ctx: HouseholdContext, attachmentId: string): Promise<AttachmentRow> {
  const row = await findRow(ctx, attachmentId);
  if (!row || !(await canSee(ctx, row))) throw new NotFoundError("Adjunto no encontrado");
  return row;
}

/** Un adjunto de este hogar que el miembro puede ver (404 si no). Para los servicios que van a enlazarlo. */
export async function getAttachment(ctx: HouseholdContext, attachmentId: string): Promise<Attachment> {
  return toAttachment(await requireVisible(ctx, attachmentId));
}

function assertRole(role: string): AttachmentRole {
  if (!(ATTACHMENT_ROLES as readonly string[]).includes(role)) throw new ValidationError("Papel de adjunto no válido", { field: "role" });
  return role as AttachmentRole;
}

/**
 * Enlaza un adjunto a una entidad del hogar (RF-NUC-72). Falla con 422 si la entidad no
 * declara `attachable: true` o no pertenece a este hogar, y con 404 si el adjunto no es de
 * este hogar o el miembro no puede verlo. Enlazar dos veces lo mismo no hace nada.
 *
 * El permiso de ESCRITURA sobre la entidad lo comprueba antes el servicio del módulo que
 * llama; aquí se exige `core.attachment.upload`.
 */
export async function link(ctx: HouseholdContext, attachmentId: string, ref: EntityRef, role: string = "photo"): Promise<void> {
  requirePermission(ctx, "core.attachment.upload");
  const linkRole = assertRole(role);
  const row = await requireVisible(ctx, attachmentId);
  await assertAttachable(ctx, ref);
  const siblings = await ctx.db
    .selectFrom("core_attachment_link")
    .select("id")
    .where("refModule", "=", ref.moduleId)
    .where("refType", "=", ref.entityType)
    .where("refId", "=", ref.entityId)
    .execute();
  await ctx.db
    .insertInto("core_attachment_link")
    .values({ id: createId(), attachmentId: row.id, refModule: ref.moduleId, refType: ref.entityType, refId: ref.entityId, role: linkRole, position: siblings.length })
    .onConflict((conflict) => conflict.columns(["attachmentId", "refModule", "refType", "refId", "role"]).doNothing())
    .execute();
}

/**
 * Quita los enlaces de un adjunto a una entidad (RF-NUC-72). No borra el fichero: si le
 * quedan otros enlaces sigue donde está, y si no le queda ninguno lo recogerá la purga.
 */
export async function unlink(ctx: HouseholdContext, attachmentId: string, ref: EntityRef): Promise<void> {
  requirePermission(ctx, "core.attachment.upload");
  await ctx.db
    .deleteFrom("core_attachment_link")
    .where("attachmentId", "=", attachmentId)
    .where("refModule", "=", ref.moduleId)
    .where("refType", "=", ref.entityType)
    .where("refId", "=", ref.entityId)
    .execute();
}

/**
 * Como `unlink`, y si al adjunto no le queda ningún enlace, lo da por borrado. Para una entidad que no ve
 * todo el hogar (`memberScoped`): sin enlaces, un adjunto lo vería quien administra (`canSee`), que no
 * podía verlo antes. Va en la transacción de quien llama. El fichero lo elimina la purga, a los 30 días.
 */
export async function discard(ctx: HouseholdContext, attachmentId: string, ref: EntityRef): Promise<void> {
  // Bloqueado: un enlace que se esté creando a la vez termina antes de contar los que quedan.
  await ctx.db.selectFrom("core_attachment").select("id").where("id", "=", attachmentId).forUpdate().execute();
  await unlink(ctx, attachmentId, ref);
  const remaining = await ctx.db.selectFrom("core_attachment_link").select("id").where("attachmentId", "=", attachmentId).limit(1).executeTakeFirst();
  if (!remaining) await ctx.db.updateTable("core_attachment").set({ deletedAt: ctx.now }).where("id", "=", attachmentId).where("deletedAt", "is", null).execute();
}

/** Adjuntos enlazados a varias entidades, por `entityRefKey(ref)`. Las que el miembro no puede ver salen vacías. */
export async function listForMany(ctx: HouseholdContext, refs: readonly EntityRef[], role?: string): Promise<Map<string, Attachment[]>> {
  const result = new Map<string, Attachment[]>(refs.map((ref) => [entityRefKey(ref), []]));
  const visible = await visibleRefs(ctx, refs);
  if (visible.length === 0) return result;
  const linkRole = role === undefined ? null : assertRole(role);
  let query = ctx.db
    .selectFrom("core_attachment_link")
    .select(["attachmentId", "refModule", "refType", "refId", "position", "id"])
    .where((eb) =>
      eb.or(visible.map((ref) => eb.and([eb("refModule", "=", ref.moduleId), eb("refType", "=", ref.entityType), eb("refId", "=", ref.entityId)]))),
    );
  if (linkRole) query = query.where("role", "=", linkRole);
  const links = await query.orderBy("position", "asc").orderBy("id", "asc").execute();
  if (links.length === 0) return result;
  const rows = await ctx.db
    .selectFrom("core_attachment")
    .select(COLUMNS)
    .where("id", "in", [...new Set(links.map((item) => item.attachmentId))])
    .where("deletedAt", "is", null)
    .execute();
  const byId = new Map(rows.map((row) => [row.id, toAttachment(row)]));
  for (const item of links) {
    const attachment = byId.get(item.attachmentId);
    const bucket = result.get(`${item.refModule}:${item.refType}:${item.refId}`);
    if (attachment && bucket && !bucket.includes(attachment)) bucket.push(attachment);
  }
  return result;
}

/**
 * Adjuntos enlazados a una entidad, en su orden (RF-NUC-72). Si es de un módulo inactivo, al
 * que el miembro no tiene acceso o cuyo `readPermission` no tiene, o un documento que no puede
 * leer, responde 404 (RF-NUC-36, RF-NUC-76).
 */
export async function listFor(ctx: HouseholdContext, ref: EntityRef, role?: string): Promise<Attachment[]> {
  if ((await visibleRefs(ctx, [ref])).length === 0) throw new NotFoundError("No encontrado");
  return (await listForMany(ctx, [ref], role)).get(entityRefKey(ref)) ?? [];
}

export type AttachmentVariant = "original" | "thumb";

export interface OpenedAttachment {
  /** El contenido, respaldado por el almacén: no está en memoria. */
  blob: Blob;
  readonly stream: ReadableStream<Uint8Array>;
  mimeType: AttachmentStoredType;
  size: number;
  /** Nombre saneado y con la extensión del tipo real. */
  fileName: string;
  originalName: string;
}

/**
 * Abre el contenido de un adjunto (RF-NUC-71): ÚNICO camino hasta el fichero, siempre con
 * el contexto del hogar. Un adjunto de otro hogar, borrado o que el miembro no puede ver
 * responde 404. La miniatura solo existe para las imágenes.
 */
export async function openStream(ctx: HouseholdContext, attachmentId: string, variant: AttachmentVariant = "original"): Promise<OpenedAttachment> {
  return openRow(ctx.householdId, await requireVisible(ctx, attachmentId), variant);
}

/**
 * De estos adjuntos, los que ya no existen en el hogar: borrados o purgados. Para un suscriptor o la
 * preparación de un módulo, que no leen `core_attachment`.
 */
export async function goneAttachments(source: { db: TenantDb }, attachmentIds: readonly string[]): Promise<Set<string>> {
  if (attachmentIds.length === 0) return new Set();
  const alive = await source.db.selectFrom("core_attachment").select("id").where("id", "in", [...attachmentIds]).where("deletedAt", "is", null).execute();
  const gone = new Set(attachmentIds);
  for (const { id } of alive) gone.delete(id);
  return gone;
}

/**
 * Abre un adjunto SIN miembro, para un trabajo de la cola o un suscriptor de eventos (que no
 * tienen `HouseholdContext`, docs/decisiones/0012-trabajos-de-hogar.md). Solo abre un adjunto
 * de ESE hogar (cliente acotado) que siga ENLAZADO a la entidad que se nombra, con ese papel:
 * quien llama ya ha comprobado de qué entidad se trata y a quién se va a enseñar el resultado.
 * Sin enlace, borrado o de otro hogar: 404, sin distinguir.
 */
export async function openStreamForJob(
  source: { householdId: string; db: TenantDb },
  attachmentId: string,
  ref: EntityRef,
  role: AttachmentRole,
  variant: AttachmentVariant = "original",
): Promise<OpenedAttachment> {
  const row = await source.db.selectFrom("core_attachment").select(COLUMNS).where("id", "=", attachmentId).where("deletedAt", "is", null).executeTakeFirst();
  const linked = row
    ? await source.db
        .selectFrom("core_attachment_link")
        .select("id")
        .where("attachmentId", "=", attachmentId)
        .where("refModule", "=", ref.moduleId)
        .where("refType", "=", ref.entityType)
        .where("refId", "=", ref.entityId)
        .where("role", "=", role)
        .executeTakeFirst()
    : undefined;
  if (!row || !linked) throw new NotFoundError("Adjunto no encontrado");
  return openRow(source.householdId, row, variant);
}

async function openRow(householdId: string, row: AttachmentRow, variant: AttachmentVariant): Promise<OpenedAttachment> {
  const mimeType = storedTypeOf(row);
  if (variant === "thumb" && mimeType !== IMAGE_TYPE) throw new NotFoundError("Adjunto sin miniatura");
  // La clave se guardó al subir, pero se vuelve a exigir que sea de ESTE hogar.
  if (!row.storageKey.startsWith(`${householdId}/`)) throw new NotFoundError("Adjunto no encontrado");
  const key = variant === "thumb" ? thumbKeyOf(row.storageKey) : row.storageKey;
  const blob = await attachmentsConfig().storage.get(key, mimeType);
  if (!blob) {
    logger.error({ attachmentId: row.id, variant }, "el fichero de un adjunto no está en el almacén");
    throw new NotFoundError("Adjunto no encontrado");
  }
  return {
    blob,
    get stream() {
      return blob.stream();
    },
    mimeType,
    size: blob.size,
    fileName: downloadFileName(row.originalName, mimeType),
    originalName: row.originalName,
  };
}

/**
 * Borrado lógico (RF-NUC-74): exige `core.attachment.delete` y ser quien lo subió, o `ADMIN`
 * o superior. Desde ese momento el adjunto deja de listarse y de descargarse; el fichero lo
 * elimina del disco la purga, a los 30 días.
 */
export async function remove(ctx: HouseholdContext, attachmentId: string): Promise<void> {
  requirePermission(ctx, "core.attachment.delete");
  const row = await findRow(ctx, attachmentId);
  if (!row) throw new NotFoundError("Adjunto no encontrado");
  const own = row.uploadedByMemberId === ctx.member.id;
  const allowed = own || roleAtLeast(ctx.member.role, "ADMIN");
  if (!(await canSee(ctx, row))) {
    // Quien ni siquiera puede verlo no llega a saber que existe. Quien lo subió o administra sí puede borrar lo
    // de un módulo desactivado, pero no lo que está en algo que no ve todo el hogar, ni él (una lista privada).
    const links = await ctx.db.selectFrom("core_attachment_link").select(["refModule", "refType", "refId"]).where("attachmentId", "=", row.id).execute();
    const refs = links.map((item) => ({ moduleId: item.refModule as EntityRef["moduleId"], entityType: item.refType, entityId: item.refId }));
    if (!allowed || (await isHiddenFromMember(ctx, refs, own))) throw new NotFoundError("Adjunto no encontrado");
  }
  if (!allowed) throw new ForbiddenError("Solo quien lo subió o un administrador puede borrarlo", { permission: "core.attachment.delete" });
  await ctx.db.transaction(async (tx) => {
    const updated = await tx.updateTable("core_attachment").set({ deletedAt: ctx.now }).where("id", "=", row.id).where("deletedAt", "is", null).executeTakeFirst();
    if (updated.numUpdatedRows !== 1n) return;
    // Para que el módulo dueño de cada entidad limpie lo suyo. No se audita (apartado 9.1).
    const links = await tx.selectFrom("core_attachment_link").select(["refModule", "refType", "refId"]).where("attachmentId", "=", row.id).execute();
    const refs = links.flatMap((link) =>
      link.refModule === "core" || isModuleId(link.refModule) ? [{ moduleId: link.refModule, entityType: link.refType, entityId: link.refId }] : [],
    );
    await emit(ctx, "core.attachment.deleted", { attachmentId: row.id, refs }, { tx });
  });
}

/**
 * Copia un adjunto a OTRO hogar del mismo actor (RF-NUC-78): única operación del núcleo que
 * recibe dos contextos. Crea en el destino un adjunto nuevo (otro `id`, copia del fichero y
 * de la miniatura, mismo `sha256`, sin enlaces) y no toca el de origen: cada hogar sigue
 * siendo dueño de sus ficheros. Cuenta para la cuota del destino (RF-NUC-77).
 *
 * `rename`: nombre, sin extensión, con el que llega la copia, ya sin título. Para no enseñar en el destino
 * lo que alguien escribió en el nombre del fichero («psicologo-ana.jpg»). Sin él, conserva los dos.
 */
export async function copyToHousehold(source: HouseholdContext, target: HouseholdContext, attachmentId: string, options: { rename?: string } = {}): Promise<Attachment> {
  if (!source.actor.userId || source.actor.kind !== target.actor.kind || source.actor.userId !== target.actor.userId) {
    throw new ForbiddenError("Los dos hogares deben ser del mismo actor");
  }
  requirePermission(target, "core.attachment.upload");
  const original = await requireVisible(source, attachmentId);
  const { storage } = attachmentsConfig();
  const mimeType = storedTypeOf(original);
  const id = createId();
  const storageKey = storageKeyFor(target.householdId, id, mimeType === PDF_TYPE ? "pdf" : "webp", target.now);
  const stored: string[] = [];
  try {
    await storage.copy(original.storageKey, storageKey);
    stored.push(storageKey);
    if (mimeType === IMAGE_TYPE) {
      await storage.copy(thumbKeyOf(original.storageKey), thumbKeyOf(storageKey));
      stored.push(thumbKeyOf(storageKey));
    }
    const row: AttachmentRow = { ...original, id, storageKey, uploadedByMemberId: target.member.id, createdAt: target.now, ...(options.rename === undefined ? {} : { originalName: downloadFileName(options.rename, mimeType), title: null }) };
    await insertWithinQuota(target.db, row);
    return toAttachment(row);
  } catch (error) {
    await removeFromStorage(storage, stored);
    throw error;
  }
}

/**
 * Retira del almacén los ficheros de una copia de `copyToHousehold` cuya transacción NO se confirmó: su
 * fila se deshizo sola, pero los ficheros no. Se llama DESPUÉS de la reversión, con el contexto de
 * destino sin transacción. Si la fila existe (se confirmó y lo que falló fue la respuesta), no toca nada.
 */
export async function discardUnsavedCopy(target: HouseholdContext, copy: Pick<Attachment, "id" | "mimeType">): Promise<void> {
  const saved = await target.db.selectFrom("core_attachment").select("id").where("id", "=", copy.id).executeTakeFirst();
  if (saved) return;
  const { storage } = attachmentsConfig();
  const storageKey = storageKeyFor(target.householdId, copy.id, copy.mimeType === PDF_TYPE ? "pdf" : "webp", target.now);
  await removeFromStorage(storage, copy.mimeType === PDF_TYPE ? [storageKey] : [storageKey, thumbKeyOf(storageKey)]);
}
