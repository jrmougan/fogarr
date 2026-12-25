import { cleanText } from "@fogarr/core/lib/text";
import { parseQuantity } from "./quantity";
import type { ListTypeCapabilities } from "./list-types";
import type { TemplateItem, TemplateItemInput } from "./types";

// Edición de los elementos de una plantilla (docs/spec/03-listas.md, RF-LIS-21). Puro. Se editan todos a la
// vez y se mandan juntos: `items` sustituye a los que había.

/** Un elemento tal como se teclea. */
export interface TemplateItemDraft {
  id: string;
  name: string;
  quantity: string;
  unit: string;
  note: string;
  aisleKey: string;
  sectionName: string;
}

export type TemplateItemProblem = "name" | "quantity";

export function templateItemProblem(draft: TemplateItemDraft, caps: Pick<ListTypeCapabilities, "quantity">): TemplateItemProblem | null {
  if (cleanText(draft.name) === "") return "name";
  return caps.quantity && draft.quantity.trim() !== "" && parseQuantity(draft.quantity) === null ? "quantity" : null;
}

/** Lo que se envía, sin los campos que el tipo de lista no admite; `null` si algún elemento no vale. */
export function templateItemsInput(drafts: readonly TemplateItemDraft[], caps: ListTypeCapabilities): Array<Required<TemplateItemInput>> | null {
  if (drafts.some((draft) => templateItemProblem(draft, caps) !== null)) return null;
  return drafts.map((draft) => ({
    name: cleanText(draft.name),
    quantity: caps.quantity && draft.quantity.trim() !== "" ? parseQuantity(draft.quantity) : null,
    unit: (caps.unit && draft.unit.trim()) || null,
    note: draft.note.trim() || null,
    aisleKey: (caps.aisles && draft.aisleKey) || null,
    sectionName: (caps.sections && cleanText(draft.sectionName)) || null,
  }));
}

/** ¿Es lo mismo que ya tenía la plantilla, en el mismo orden? Entonces no hace falta mandarlo. */
export function isSameTemplate(items: readonly TemplateItem[], input: ReadonlyArray<Required<TemplateItemInput>>): boolean {
  return items.length === input.length && items.every((item, index) => (Object.keys(input[index] ?? {}) as Array<keyof TemplateItemInput>).every((field) => item[field] === input[index]?.[field]));
}
