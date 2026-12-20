import { z } from "zod";
import { pageQuerySchema } from "./pagination";
import { attachmentSchema, entityRefSchema, resolvedEntitySchema } from "./schemas";
import { MODULE_IDS } from "../kernel/entity-ref";
import { CONTACT_KINDS, CONTACT_LIMITS } from "../kernel/contact-kinds";
import { DOCUMENT_LIMITS } from "../kernel/document-kinds";
import { isPlainDate } from "../lib/dates";
import { openEnum } from "../lib/open-enum";

// ---------------------------------------------------------------------------------------
// Agenda de contactos y archivador de documentos (revisión 32; docs/spec/01-nucleo.md,
// RF-NUC-75, RF-NUC-76 y RF-NUC-165 a RF-NUC-167; docs/cambios/2026-12-20-contactos-y-archivador.md).

const withoutNul = (value: string) => !value.includes("\0");
const id = z.string().min(1).max(64);
const text = (max: number) => z.string().trim().min(1).max(max).refine(withoutNul, "Carácter no válido");
const plainDate = z.string().refine(isPlainDate, "Fecha no válida (YYYY-MM-DD)");

// ----- Contactos ------------------------------------------------------------------------

/** Correo: una arroba, sin espacios, con dominio con punto. El servidor lo guarda tal cual. */
const email = text(CONTACT_LIMITS.email).pipe(z.email("Correo no válido"));
/** Web: `http` o `https` absoluto (sin `javascript:` ni rutas relativas). */
const website = text(CONTACT_LIMITS.website).refine(
  (value) => /^https?:\/\/[^\s/?#@]+\.[^\s/?#@]+(?:[/?#]\S*)?$/i.test(value),
  "Web no válida (https://…)",
);
/** Teléfono: dígitos, espacios, `+`, guiones, puntos y paréntesis. */
const phone = text(CONTACT_LIMITS.phone).refine((value) => /^\+?[0-9 ()./-]{3,}$/.test(value), "Teléfono no válido");
const contactKinds = z.array(z.enum(CONTACT_KINDS)).min(1).max(CONTACT_LIMITS.kinds);

export const contactSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Al menos uno. Enumerado abierto: un tipo nuevo se pinta como «Otro». */
  kinds: z.array(openEnum(CONTACT_KINDS)),
  contactName: z.string().nullable(),
  phone: z.string().nullable(),
  phoneAlt: z.string().nullable(),
  emergencyPhone: z.string().nullable(),
  email: z.string().nullable(),
  website: z.string().nullable(),
  address: z.string().nullable(),
  taxId: z.string().nullable(),
  openingHours: z.string().nullable(),
  notes: z.string().nullable(),
  rating: z.number().int().nullable(),
  isFavorite: z.boolean(),
  archivedAt: z.string().nullable(),
  createdByMemberId: z.string().nullable(),
  /** Lo que puede hacer quien mira (los clientes solo ocultan controles). */
  canUpdate: z.boolean(),
  canDelete: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Contact = z.infer<typeof contactSchema>;

/**
 * `contacts.list`: por nombre (sin distinguir mayúsculas ni tildes). `q` busca en el nombre y
 * en la persona de contacto; `kind` deja los de ese tipo; los archivados solo con `includeArchived`.
 */
export const contactListInputSchema = z.object({
  ...pageQuerySchema.shape,
  q: z.string().trim().max(100).optional(),
  kind: z.enum(CONTACT_KINDS).optional(),
  includeArchived: z.coerce.boolean().optional(),
});
export type ContactListInput = z.infer<typeof contactListInputSchema>;

const contactFields = {
  contactName: text(CONTACT_LIMITS.contactName),
  phone,
  phoneAlt: phone,
  emergencyPhone: phone,
  email,
  website,
  address: text(CONTACT_LIMITS.address),
  taxId: text(CONTACT_LIMITS.taxId),
  openingHours: text(CONTACT_LIMITS.openingHours),
  notes: text(CONTACT_LIMITS.notes),
  rating: z.number().int().min(1).max(5),
};

/** `contacts.create`. Un tipo desconocido o ninguno, un correo o una web mal formados: 422. */
export const contactCreateInputSchema = z.object({
  name: text(CONTACT_LIMITS.name),
  kinds: contactKinds,
  contactName: contactFields.contactName.optional(),
  phone: contactFields.phone.optional(),
  phoneAlt: contactFields.phoneAlt.optional(),
  emergencyPhone: contactFields.emergencyPhone.optional(),
  email: contactFields.email.optional(),
  website: contactFields.website.optional(),
  address: contactFields.address.optional(),
  taxId: contactFields.taxId.optional(),
  openingHours: contactFields.openingHours.optional(),
  notes: contactFields.notes.optional(),
  rating: contactFields.rating.optional(),
  isFavorite: z.boolean().optional(),
});
export type ContactCreateInput = z.infer<typeof contactCreateInputSchema>;

/**
 * `contacts.update`: cambia SOLO lo enviado (dos ediciones de campos distintos no se pisan);
 * `null` vacía un campo opcional. `archived` archiva o desarchiva.
 */
export const contactUpdateInputSchema = z.object({
  name: text(CONTACT_LIMITS.name).optional(),
  kinds: contactKinds.optional(),
  contactName: contactFields.contactName.nullable().optional(),
  phone: contactFields.phone.nullable().optional(),
  phoneAlt: contactFields.phoneAlt.nullable().optional(),
  emergencyPhone: contactFields.emergencyPhone.nullable().optional(),
  email: contactFields.email.nullable().optional(),
  website: contactFields.website.nullable().optional(),
  address: contactFields.address.nullable().optional(),
  taxId: contactFields.taxId.nullable().optional(),
  openingHours: contactFields.openingHours.nullable().optional(),
  notes: contactFields.notes.nullable().optional(),
  rating: contactFields.rating.nullable().optional(),
  isFavorite: z.boolean().optional(),
  archived: z.boolean().optional(),
});
export type ContactUpdateInput = z.infer<typeof contactUpdateInputSchema>;

export const contactRemoveOutputSchema = z.object({ id: z.string(), removed: z.literal(true) });
export type ContactRemoveOutput = z.infer<typeof contactRemoveOutputSchema>;

/**
 * `contacts.usages` (RF-NUC-166 d y e). `totalCount` cuenta TODOS los usos, también los de
 * módulos desactivados o que quien mira no ve, y los documentos que lo tienen como emisor;
 * `incomplete` es `true` si algún módulo no pudo contar. `groups` solo trae lo que quien mira
 * puede ver, ya resuelto y agrupado por propietario (`core` para los documentos).
 */
export const contactUsagesSchema = z.object({
  totalCount: z.number().int(),
  incomplete: z.boolean(),
  groups: z.array(z.object({ moduleId: z.string(), items: z.array(resolvedEntitySchema) })),
});
export type ContactUsages = z.infer<typeof contactUsagesSchema>;

// ----- Documentos -----------------------------------------------------------------------

/** Entidad de origen de un documento: siempre de un MÓDULO, nunca del núcleo. */
export const documentSubjectSchema = z.object({
  moduleId: z.enum(MODULE_IDS),
  entityType: z.string().min(1).max(64),
  entityId: id,
});
export type DocumentSubject = z.infer<typeof documentSubjectSchema>;

/** Tipo de documento: del núcleo (`contract`…) o `<moduleId>.<clave>` del módulo de su entidad. */
const documentKind = z.string().trim().min(1).max(80).regex(/^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)?$/, "Tipo no válido");

export const documentSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Del núcleo o de un módulo: los clientes traducen `core.documents.kind.<kind>` o la `labelKey` del descriptor. */
  kind: z.string(),
  /** `null`: documento general del hogar. */
  subject: entityRefSchema.nullable(),
  documentNumber: z.string().nullable(),
  issuerName: z.string().nullable(),
  /** Contacto de la agenda; su nombre se resuelve como `core`/`contact` (nunca se copia). */
  issuerContactId: z.string().nullable(),
  issuedOn: z.string().nullable(),
  expiresOn: z.string().nullable(),
  notes: z.string().nullable(),
  archivedAt: z.string().nullable(),
  /** Lo archivó su módulo con la entidad: vuelve cuando la entidad se recupera. */
  archivedWithSubject: z.boolean(),
  /** Ficheros (adjuntos con rol `document`), en su orden. */
  attachments: z.array(attachmentSchema),
  createdByMemberId: z.string().nullable(),
  canUpdate: z.boolean(),
  canDelete: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Document = z.infer<typeof documentSchema>;

/**
 * Una entrada del archivador (RF-NUC-76 c): un documento, o un adjunto con rol `document` o
 * `invoice` enlazado DIRECTAMENTE a una entidad de un módulo, que se edita en su ficha.
 */
export const archiveEntrySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("document"), document: documentSchema }),
  z.object({
    type: z.literal("attachment"),
    attachment: attachmentSchema,
    role: openEnum(["document", "invoice"]),
    ref: entityRefSchema,
  }),
]);
export type ArchiveEntry = z.infer<typeof archiveEntrySchema>;

/**
 * `documents.list`. Sin filtros, todo el archivador, de lo más reciente a lo más antiguo.
 * `module`: `core` = solo los generales; un módulo, lo de sus entidades. `subject*`: los de UNA
 * entidad (las tres juntas). `kind`, `expiresBefore` y `expiringSoon` dejan solo documentos.
 */
export const documentListInputSchema = z.object({
  ...pageQuerySchema.shape,
  module: z.enum(["core", ...MODULE_IDS]).optional(),
  kind: documentKind.optional(),
  subjectModule: z.enum(MODULE_IDS).optional(),
  subjectType: z.string().min(1).max(64).optional(),
  subjectId: id.optional(),
  q: z.string().trim().max(100).optional(),
  expiresBefore: plainDate.optional(),
  /** Caducados o que caducan en los próximos 30 días (en la zona del hogar). */
  expiringSoon: z.coerce.boolean().optional(),
  includeArchived: z.coerce.boolean().optional(),
});
export type DocumentListInput = z.infer<typeof documentListInputSchema>;

const attachmentIds = z.array(id).max(DOCUMENT_LIMITS.attachments);

/** `documents.create`: recibe `attachmentIds` (ya subidos), nunca ficheros. */
export const documentCreateInputSchema = z.object({
  title: text(DOCUMENT_LIMITS.title),
  kind: documentKind,
  subject: documentSubjectSchema.optional(),
  documentNumber: text(DOCUMENT_LIMITS.documentNumber).optional(),
  issuerContactId: id.optional(),
  issuerName: text(DOCUMENT_LIMITS.issuerName).optional(),
  issuedOn: plainDate.optional(),
  expiresOn: plainDate.optional(),
  notes: text(DOCUMENT_LIMITS.notes).optional(),
  attachmentIds: attachmentIds.optional(),
});
export type DocumentCreateInput = z.infer<typeof documentCreateInputSchema>;

/**
 * `documents.update`: lo no enviado no cambia; `null` vacía. `attachmentIds` SUSTITUYE el
 * conjunto de ficheros (enlaza los nuevos y desenlaza los que faltan). `archived` archiva o
 * desarchiva a mano. La entidad de origen no cambia.
 */
export const documentUpdateInputSchema = z.object({
  title: text(DOCUMENT_LIMITS.title).optional(),
  kind: documentKind.optional(),
  documentNumber: text(DOCUMENT_LIMITS.documentNumber).nullable().optional(),
  issuerContactId: id.nullable().optional(),
  issuerName: text(DOCUMENT_LIMITS.issuerName).nullable().optional(),
  issuedOn: plainDate.nullable().optional(),
  expiresOn: plainDate.nullable().optional(),
  notes: text(DOCUMENT_LIMITS.notes).nullable().optional(),
  attachmentIds: attachmentIds.optional(),
  archived: z.boolean().optional(),
});
export type DocumentUpdateInput = z.infer<typeof documentUpdateInputSchema>;

export const documentRemoveOutputSchema = z.object({ id: z.string(), removed: z.literal(true) });
export type DocumentRemoveOutput = z.infer<typeof documentRemoveOutputSchema>;
