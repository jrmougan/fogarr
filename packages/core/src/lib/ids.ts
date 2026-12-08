/**
 * Identificadores. El servidor genera `cuid` (Prisma, `@default(cuid())`); las creaciones
 * que la aplicación puede hacer sin conexión llevan un identificador generado en el
 * cliente con `createId()` (cuid2), cuyo formato valida el servidor.
 */
import { createId as createCuid2, isCuid } from "@paralleldrive/cuid2";

/** Identificador nuevo generado en el cliente (cuid2). */
export function createId(): string {
  return createCuid2();
}

/** `true` si es un cuid2 con formato válido (el que acepta el servidor en creaciones sin conexión). */
export function isClientId(value: string): boolean {
  return isCuid(value);
}

const LEGACY_CUID_PATTERN = /^c[a-z0-9]{20,31}$/;

/**
 * `true` si es un identificador de entidad aceptable: cuid2 o el cuid clásico que
 * genera Prisma y que conservan los datos migrados de killbill.
 */
export function isEntityId(value: string): boolean {
  return isCuid(value) || LEGACY_CUID_PATTERN.test(value);
}
