import type { Contact, ContactCreateInput, ContactUpdateInput } from "@fogarr/core/contract";
import { CONTACT_KIND_GROUPS, isContactKind, type ContactKind, type ContactKindGroup } from "@fogarr/core/kernel";

// Formulario de un contacto (RF-NUC-165) sin interfaz: borrador, alta y CAMBIOS (solo lo
// tocado, para que dos ediciones de campos distintos no se pisen, RF-NUC-165 e).

/** Campos de texto opcionales: en el borrador, "" es «vacío». */
export const CONTACT_TEXT_FIELDS = [
  "contactName",
  "phone",
  "phoneAlt",
  "emergencyPhone",
  "email",
  "website",
  "address",
  "taxId",
  "openingHours",
  "notes",
] as const;
export type ContactTextField = (typeof CONTACT_TEXT_FIELDS)[number];

export type ContactDraft = { name: string; kinds: ContactKind[]; rating: string; isFavorite: boolean } & Record<ContactTextField, string>;

export function newContactDraft(kinds: readonly ContactKind[] = [], name = ""): ContactDraft {
  return {
    name,
    kinds: [...kinds],
    rating: "",
    isFavorite: false,
    ...(Object.fromEntries(CONTACT_TEXT_FIELDS.map((field) => [field, ""])) as Record<ContactTextField, string>),
  };
}

export function contactToDraft(contact: Contact): ContactDraft {
  return {
    name: contact.name,
    // Un tipo que esta web no conoce no se puede volver a enviar: se queda fuera del borrador.
    kinds: contact.kinds.filter(isContactKind),
    rating: contact.rating === null ? "" : String(contact.rating),
    isFavorite: contact.isFavorite,
    ...(Object.fromEntries(CONTACT_TEXT_FIELDS.map((field) => [field, contact[field] ?? ""])) as Record<ContactTextField, string>),
  };
}

export type ContactDraftError = "name" | "kinds";

/** Lo que el formulario comprueba antes de enviar; el resto (correo, web, teléfono) lo dice el servidor. */
export function contactDraftError(draft: ContactDraft): ContactDraftError | null {
  if (draft.name.trim() === "") return "name";
  if (draft.kinds.length === 0) return "kinds";
  return null;
}

const rating = (value: string): number | null => (value === "" ? null : Number(value));

export function draftToCreateInput(draft: ContactDraft): ContactCreateInput {
  const input: ContactCreateInput = { name: draft.name.trim(), kinds: draft.kinds };
  for (const field of CONTACT_TEXT_FIELDS) {
    const value = draft[field].trim();
    if (value !== "") input[field] = value;
  }
  const stars = rating(draft.rating);
  if (stars !== null) input.rating = stars;
  if (draft.isFavorite) input.isFavorite = true;
  return input;
}

const sameKinds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((kind) => b.includes(kind));

/** Solo lo cambiado respecto a `original` (lo que vio quien edita al abrir); vaciar un campo envía `null`. */
export function draftToUpdateInput(draft: ContactDraft, original: ContactDraft): ContactUpdateInput {
  const changes: ContactUpdateInput = {};
  if (draft.name.trim() !== original.name.trim()) changes.name = draft.name.trim();
  if (!sameKinds(draft.kinds, original.kinds)) changes.kinds = draft.kinds;
  for (const field of CONTACT_TEXT_FIELDS) {
    const value = draft[field].trim();
    if (value !== original[field].trim()) changes[field] = value === "" ? null : value;
  }
  if (draft.rating !== original.rating) changes.rating = rating(draft.rating);
  if (draft.isFavorite !== original.isFavorite) changes.isFavorite = draft.isFavorite;
  return changes;
}

/** Tipos agrupados como en el catálogo, para los filtros y las casillas. */
export const CONTACT_KIND_GROUP_LIST = Object.entries(CONTACT_KIND_GROUPS) as Array<[ContactKindGroup, readonly ContactKind[]]>;

/** Teléfono para `tel:` (sin espacios ni separadores, conservando el `+`). */
export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^0-9+]/g, "")}`;
}

/**
 * Orden del selector (RF-NUC-166 a): primero los de los tipos pedidos, luego el resto; dentro
 * de cada parte, el orden de la agenda (por nombre). Los archivados no se ofrecen.
 */
export function pickerOrder<T extends Pick<Contact, "kinds" | "archivedAt">>(contacts: readonly T[], kinds: readonly string[]): { suggested: T[]; others: T[] } {
  const active = contacts.filter((contact) => contact.archivedAt === null);
  if (kinds.length === 0) return { suggested: [], others: active };
  const matches = (contact: T) => contact.kinds.some((kind) => kinds.includes(kind));
  return { suggested: active.filter(matches), others: active.filter((contact) => !matches(contact)) };
}
