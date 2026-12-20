import type { ModuleDescriptor } from "./module";

/**
 * Tipos de documento del NÚCLEO, válidos para cualquier documento (docs/spec/01-nucleo.md,
 * RF-NUC-76 a). Un módulo declara además los suyos en `descriptor.documentKinds`, con clave
 * `<moduleId>.<clave>`, y solo valen para documentos de sus entidades (RF-NUC-167 b).
 */
export const CORE_DOCUMENT_KINDS = [
  "contract",
  "policy",
  "invoice",
  "warranty",
  "manual",
  "certificate",
  "identity",
  "tax",
  "deed",
  "other",
] as const;

export type CoreDocumentKind = (typeof CORE_DOCUMENT_KINDS)[number];

export function isCoreDocumentKind(value: string): value is CoreDocumentKind {
  return (CORE_DOCUMENT_KINDS as readonly string[]).includes(value);
}

/** `<moduleId>.<clave>` en camelCase. */
export const MODULE_DOCUMENT_KIND = /^[a-z][a-z0-9]*\.[a-z][a-zA-Z0-9]*$/;

/** Longitudes de los campos de un documento (el título, 1 a 160, lo fija la especificación). */
export const DOCUMENT_LIMITS = {
  title: 160,
  documentNumber: 80,
  issuerName: 160,
  notes: 2000,
  attachments: 20,
} as const;

/** Días de antelación de los avisos de caducidad (RF-NUC-75 b). */
export const DOCUMENT_EXPIRY_LEAD_DAYS = [30, 7] as const;
/** Tipo del recordatorio de caducidad que crea el núcleo (RF-NUC-75 b). */
export const DOCUMENT_EXPIRY_REMINDER_KIND = "core.document.expiry";
/** `dedupeKey` del recordatorio de caducidad de un documento. */
export const documentExpiryDedupeKey = (documentId: string): string => `core:document:${documentId}`;
/** «Caduca pronto» en el archivador: dentro de estos días o ya caducado. */
export const DOCUMENT_EXPIRING_SOON_DAYS = 30;

/**
 * ¿Vale `kind` para un documento de esta entidad de origen? Los del núcleo, siempre; los de
 * un módulo, solo si los declara ESE módulo y el documento es de una entidad suya.
 */
export function isDocumentKindAllowed(
  kind: string,
  subjectModule: string | null,
  descriptors: readonly ModuleDescriptor[],
): boolean {
  if (isCoreDocumentKind(kind)) return true;
  if (subjectModule === null || !kind.startsWith(`${subjectModule}.`)) return false;
  return descriptors.some((descriptor) => descriptor.id === subjectModule && (descriptor.documentKinds ?? []).some((def) => def.key === kind));
}
