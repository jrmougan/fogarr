// Borrador del desglose de un ticket: lo que hay en el formulario mientras se revisan las
// líneas (docs/spec/02-gastos.md, RF-GAS-24 a RF-GAS-27 y apartado 6.2). Puro: la web y la
// aplicación lo envuelven en `useReceiptReview`. El servidor NUNCA se fía de lo que sale de
// aquí: valida y recalcula con las mismas reglas (`./receipt`).
import { toCents } from "@fogarr/core/lib/money";
import { formatQuantity, LINE_DESCRIPTION_MAX, lineTotalCents, MAX_RECEIPT_LINES, parseQuantity, type ItemizedLine, type ReceiptLineInput } from "./receipt";
import { MAX_AMOUNT_CENTS } from "./splits";
import type { InputSplitStrategy, ReceiptInput, ReceiptScan } from "./types";

/** Una línea mientras se edita: todo es texto, tal como se teclea. */
export interface LineDraft {
  /** Clave estable de la fila en la interfaz (no viaja al servidor). */
  key: string;
  description: string;
  /** Cantidad, con coma o punto. Vacío = 1. */
  quantity: string;
  /** Precio unitario, con signo. Vacío = el total (con cantidad 1). */
  unitPrice: string;
  /** Total de la línea, con signo: un descuento es negativo. */
  total: string;
  /** Miembros asignados; vacío = «Común». */
  assignees: string[];
}

/** Céntimos con signo → texto de formulario: −120 → «-1,20». */
export function formatSignedAmount(cents: number, decimalSeparator = ","): string {
  const absolute = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.trunc(absolute / 100)}${decimalSeparator}${String(absolute % 100).padStart(2, "0")}`;
}

/** Texto de un importe con signo → céntimos; `null` si no es un importe admisible. */
export function parseSignedAmount(text: string): number | null {
  try {
    const cents = toCents(text.trim().replace(/^[−–]/, "-"));
    return Math.abs(cents) <= MAX_AMOUNT_CENTS ? cents : null;
  } catch {
    return null;
  }
}

/** Cantidad tecleada (coma o punto; vacío = 1) → texto canónico, o `null` si no vale. */
export function parseQuantityInput(text: string): string | null {
  const raw = text.trim().replace(",", ".");
  if (raw === "") return "1";
  const milli = parseQuantity(raw);
  return milli === null ? null : formatQuantity(milli);
}

/** Cantidad canónica («0.345») → texto de formulario con el separador del idioma. */
export function formatQuantityInput(quantity: string, decimalSeparator = ","): string {
  return quantity.replace(".", decimalSeparator);
}

/** Línea guardada o leída → fila del borrador. */
export function lineDraftOf(
  line: { description: string; quantity: string; unitPriceCents: number; totalCents: number; assigneeMemberIds?: readonly string[] | undefined },
  key: string,
  decimalSeparator = ",",
): LineDraft {
  return {
    key,
    description: line.description,
    quantity: formatQuantityInput(line.quantity, decimalSeparator),
    unitPrice: formatSignedAmount(line.unitPriceCents, decimalSeparator),
    total: formatSignedAmount(line.totalCents, decimalSeparator),
    assignees: [...(line.assigneeMemberIds ?? [])],
  };
}

/** Fila nueva y vacía. `discount`: nace con el signo menos puesto (RF-GAS-25: descuentos a mano). */
export function blankLine(key: string, options: { discount?: boolean; description?: string } = {}): LineDraft {
  return { key, description: options.description ?? "", quantity: "1", unitPrice: "", total: options.discount ? "-" : "", assignees: [] };
}

/**
 * Cambia un campo de una fila. Al cambiar la cantidad o el precio, `total = cantidad ×
 * precio` redondeado al céntimo; un total leído que no cuadra se respeta mientras no se
 * toquen (RF-GAS-25 CA1). El total se puede corregir a mano.
 */
export function withLineField(line: LineDraft, field: "description" | "quantity" | "unitPrice" | "total", text: string, decimalSeparator = ","): LineDraft {
  const next = { ...line, [field]: text };
  if (field !== "quantity" && field !== "unitPrice") return next;
  const quantity = parseQuantityInput(next.quantity);
  const unitPrice = next.unitPrice.trim() === "" ? null : parseSignedAmount(next.unitPrice);
  if (quantity === null || unitPrice === null) return next;
  const total = lineTotalCents(quantity, unitPrice);
  return Math.abs(total) > MAX_AMOUNT_CENTS ? next : { ...next, total: formatSignedAmount(total, decimalSeparator) };
}

/** La fila como entrada de la API, o `null` si algo de lo tecleado no se entiende. */
export function lineToInput(line: LineDraft): ReceiptLineInput | null {
  const description = line.description.trim();
  if (Array.from(description).length > LINE_DESCRIPTION_MAX) return null;
  const quantity = parseQuantityInput(line.quantity);
  const totalCents = parseSignedAmount(line.total);
  if (quantity === null || totalCents === null) return null;
  const unitPriceCents = line.unitPrice.trim() === "" ? (quantity === "1" ? totalCents : 0) : parseSignedAmount(line.unitPrice);
  if (unitPriceCents === null) return null;
  return { description, quantity, unitPriceCents, totalCents, assigneeMemberIds: [...line.assignees] };
}

export interface ReceiptDraftSummary {
  /** Las líneas como entrada de la API, o `null` si alguna no es válida o hay demasiadas. */
  inputs: ReceiptLineInput[] | null;
  /** Lo que el reparto por líneas necesita de cada fila válida. */
  itemized: ItemizedLine[];
  /** Suma de los totales que se entienden. */
  linesTotalCents: number;
  /** Claves de las filas con algo que no se entiende. */
  invalidKeys: string[];
}

/** Resumen del borrador: entradas para la API, suma de líneas y filas con errores. */
export function summarizeDraft(lines: readonly LineDraft[]): ReceiptDraftSummary {
  const inputs: ReceiptLineInput[] = [];
  const invalidKeys: string[] = [];
  for (const line of lines) {
    const input = lineToInput(line);
    if (input) inputs.push(input);
    else invalidKeys.push(line.key);
  }
  const valid = invalidKeys.length === 0 && lines.length <= MAX_RECEIPT_LINES;
  return {
    inputs: valid ? inputs : null,
    itemized: inputs.map((input) => ({ totalCents: input.totalCents, assigneeMemberIds: input.assigneeMemberIds })),
    linesTotalCents: inputs.reduce((sum, input) => sum + input.totalCents, 0),
    invalidKeys,
  };
}

/** Asigna o quita a un miembro de una fila. */
export function toggleAssignee(lines: readonly LineDraft[], key: string, memberId: string): LineDraft[] {
  return lines.map((line) => {
    if (line.key !== key) return line;
    const assignees = line.assignees.includes(memberId) ? line.assignees.filter((id) => id !== memberId) : [...line.assignees, memberId];
    return { ...line, assignees };
  });
}

/** Asigna de una vez varias filas a los mismos miembros (`[]` = «Común», «Todos»). */
export function assignLines(lines: readonly LineDraft[], keys: readonly string[], memberIds: readonly string[]): LineDraft[] {
  const selected = new Set(keys);
  return lines.map((line) => (selected.has(line.key) ? { ...line, assignees: [...memberIds] } : line));
}

/**
 * Tras asignar líneas a mano, ¿pasa el reparto a «Por líneas»? (RF-GAS-26 CA7). Solo si alguna
 * línea queda asignada a alguien y el reparto aún no es `ITEMIZED`: asignar líneas con otra
 * estrategia no cambia ninguna parte, así que el formulario elige la que sí las usa. Dejar
 * todas las líneas en «Común» no cambia nada.
 */
export function itemizesAfterAssigning(strategy: InputSplitStrategy, lines: readonly LineDraft[]): boolean {
  return strategy !== "ITEMIZED" && lines.some((line) => line.assignees.length > 0);
}

/** Quita de todas las filas a quien ya no participa en el gasto (RF-GAS-26 CA4). */
export function keepAssignees(lines: readonly LineDraft[], participants: readonly string[]): LineDraft[] {
  const allowed = new Set(participants);
  return lines.map((line) => (line.assignees.every((id) => allowed.has(id)) ? line : { ...line, assignees: line.assignees.filter((id) => allowed.has(id)) }));
}

export interface ReceiptSubmission {
  /** ¿Es una edición? En un alta se envía lo que haya; en una edición, solo lo que cambió. */
  editing: boolean;
  /** Imagen del ticket YA subida que debe quedar en el gasto (`null`: ninguna). */
  attachmentId: string | null;
  /** La que tenía el gasto al abrir el formulario (`null` en un alta). */
  initialAttachmentId: string | null;
  /** La lectura de la que salen las líneas («Usar estos datos»), o `null`. */
  scanId: string | null;
  /** Las líneas como entrada de la API (`summarizeDraft(...).inputs`). */
  lines: readonly ReceiptLineInput[] | null;
  /** ¿Ha cambiado el desglose desde que se abrió? */
  dirty: boolean;
}

/**
 * Lo que se envía del ticket al guardar (RF-GAS-32: alta y edición con la misma regla), o
 * `null` si no hay nada que enviar: la imagen solo si cambia (`null` la quita), la lectura si
 * se usó, y el desglose si se tocó (en un alta, solo si tiene líneas; en una edición, también
 * vacío, que lo elimina: RF-GAS-25 CA3). Copias nuevas: nada se comparte con el borrador.
 */
export function receiptSubmission(options: ReceiptSubmission): ReceiptInput | null {
  const receipt: ReceiptInput = {};
  if (options.attachmentId !== options.initialAttachmentId) receipt.attachmentId = options.attachmentId;
  if (options.scanId) receipt.scanId = options.scanId;
  const lines = options.lines ?? [];
  if (options.dirty && (options.editing || lines.length > 0)) {
    receipt.lines = lines.map((line) => ({ ...line, assigneeMemberIds: [...(line.assigneeMemberIds ?? [])] }));
  }
  return Object.keys(receipt).length > 0 ? receipt : null;
}

/** Importe que propone una lectura del ticket y si, a partir de ahí, sigue a la suma de líneas. */
export interface ProposedAmount {
  /** Céntimos propuestos, o `null` si la lectura no da un importe admisible (≤ 0 o por encima del máximo). */
  amountCents: number | null;
  /**
   * `true` si el importe propuesto ES la suma de líneas: mientras el usuario no teclee otro,
   * corregir las líneas lo actualiza. Con un total impreso distinto, el importe se queda fijo y
   * la diferencia se prorratea (RF-GAS-27).
   */
  followLines: boolean;
}

/**
 * Importe propuesto por una lectura del ticket (RF-GAS-25 CA2): el total impreso; si no lo hay,
 * la suma de líneas. La diferencia entre ambos no se esconde ni infla el importe: la reparte
 * RF-GAS-27. El servidor ya pone en `totalCents` la suma de líneas cuando el ticket no trae
 * total (`receipt-scan.ts`), pero aquí no se da por hecho.
 */
export function proposedAmountFromScan(scan: Pick<ReceiptScan, "totalCents" | "linesTotalCents" | "lines">): ProposedAmount {
  const proposed = scan.totalCents > 0 ? scan.totalCents : scan.linesTotalCents;
  const admissible = proposed > 0 && proposed <= MAX_AMOUNT_CENTS;
  return { amountCents: admissible ? proposed : null, followLines: scan.lines.length > 0 && proposed === scan.linesTotalCents };
}

/**
 * ¿Sigue el importe de un gasto guardado a la suma de sus líneas al abrir la edición? Solo si
 * tiene líneas y su importe coincide con ellas; en un alta, sí (aún no hay importe fijado).
 */
export function followsLinesAtStart(expense: { amountCents: number; receiptLines?: readonly { totalCents: number }[] | null | undefined } | undefined): boolean {
  if (!expense) return true;
  const lines = expense.receiptLines ?? [];
  return lines.length > 0 && lines.reduce((sum, line) => sum + line.totalCents, 0) === expense.amountCents;
}

/**
 * Importe que toca poner mientras el importe sigue a la suma de líneas (RF-GAS-25 CA2), o
 * `null` si no hay que tocarlo: no se sigue, el desglose no ha cambiado desde que se abrió,
 * no hay líneas o su suma no es un importe admisible.
 */
export function amountFollowingLines(state: { follow: boolean; dirty: boolean; lineCount: number; linesTotalCents: number }): number | null {
  if (!state.follow || !state.dirty || state.lineCount === 0) return null;
  return state.linesTotalCents > 0 && state.linesTotalCents <= MAX_AMOUNT_CENTS ? state.linesTotalCents : null;
}
