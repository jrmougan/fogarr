import { ValidationError } from "@fogarr/core/kernel";
import { cleanText } from "@fogarr/core/lib/text";
import { isCustomAisle, normalizeAisle } from "@fogarr/module-lists/domain/aisles";
import type { ListTypeCapabilities } from "@fogarr/module-lists/domain/list-types";
import { parseQuantity } from "@fogarr/module-lists/domain/quantity";
import { ITEM_NAME_MAX, ITEM_NOTE_MAX, ITEM_UNIT_MAX, LIST_DESCRIPTION_MAX, LIST_NAME_MAX, SECTION_NAME_MAX } from "@fogarr/module-lists/domain/types";
import type { AisleRules } from "./aisles.service";
import { invalidInput } from "./errors";

// Reglas de los campos que comparten las listas, sus elementos y las plantillas (docs/spec/03-listas.md,
// RF-LIS-01, 08, 14 y 21). El campo que falla va en `data.field`; nunca su valor.

const lengthOf = (value: string): number => Array.from(value).length;

export const fieldNotAllowed = (field: string) => invalidInput("FIELD_NOT_ALLOWED_FOR_TYPE", "Ese campo no existe en este tipo de lista", { field });

function requiredText(value: string, max: number): string {
  const text = cleanText(value);
  if (text.length === 0 || lengthOf(text) > max) throw new ValidationError(`El nombre debe tener entre 1 y ${max} caracteres`, { field: "name" });
  return text;
}

export const validItemName = (value: string): string => requiredText(value, ITEM_NAME_MAX);
export const validListName = (value: string): string => requiredText(value, LIST_NAME_MAX);

/** RF-LIS-08: decimal positivo, hasta 3 decimales, ≤ 100 000. */
export function validQuantity(caps: ListTypeCapabilities, value: string | number | null | undefined): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!caps.quantity) throw fieldNotAllowed("quantity");
  const quantity = parseQuantity(value);
  if (quantity === null) throw new ValidationError("La cantidad debe ser mayor que cero, con hasta 3 decimales y como mucho 100 000", { field: "quantity" });
  return quantity;
}

export function validUnit(caps: ListTypeCapabilities, value: string | null | undefined): string | null {
  const unit = value?.trim() ?? "";
  if (unit === "") return null;
  if (!caps.unit) throw fieldNotAllowed("unit");
  if (lengthOf(unit) > ITEM_UNIT_MAX) throw new ValidationError(`La unidad no puede pasar de ${ITEM_UNIT_MAX} caracteres`, { field: "unit" });
  return unit;
}

export function validNote(value: string | null | undefined): string | null {
  const note = value?.trim() ?? "";
  if (lengthOf(note) > ITEM_NOTE_MAX) throw new ValidationError(`La nota no puede pasar de ${ITEM_NOTE_MAX} caracteres`, { field: "note" });
  return note === "" ? null : note;
}

/** `undefined`, o uno propio que el hogar ya ha borrado: el que toque por el nombre (RF-LIS-14 CA1). */
export function validAisle(caps: ListTypeCapabilities, rules: AisleRules, value: string | null | undefined, name: string): string | null {
  const requested = normalizeAisle(value, (key) => rules.isKnown(key) || isCustomAisle(key));
  if (!caps.aisles) {
    if (requested.kind === "invalid" || (requested.kind === "set" && requested.key !== null)) throw fieldNotAllowed("aisleKey");
    return null;
  }
  if (requested.kind === "invalid") throw invalidInput("INVALID_AISLE", "Ese pasillo no existe");
  return requested.kind === "auto" || (requested.key !== null && !rules.isKnown(requested.key)) ? rules.auto(name) : requested.key;
}

/** Sección por su nombre: en una plantilla no hay sección a la que apuntar. */
export function validSectionName(caps: ListTypeCapabilities, value: string | null | undefined): string | null {
  const name = cleanText(value ?? "");
  if (name === "") return null;
  if (!caps.sections) throw fieldNotAllowed("sectionName");
  if (lengthOf(name) > SECTION_NAME_MAX) throw new ValidationError(`La sección no puede pasar de ${SECTION_NAME_MAX} caracteres`, { field: "sectionName" });
  return name;
}

export function validDescription(value: string | null | undefined): string | null {
  const description = value?.trim() ?? "";
  if (lengthOf(description) > LIST_DESCRIPTION_MAX) throw new ValidationError(`La descripción no puede pasar de ${LIST_DESCRIPTION_MAX} caracteres`, { field: "description" });
  return description === "" ? null : description;
}

const ICON = /^[A-Za-z][A-Za-z0-9]{0,39}$/;

export function validIcon(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (!ICON.test(value)) throw new ValidationError("Icono no válido", { field: "icon" });
  return value;
}
