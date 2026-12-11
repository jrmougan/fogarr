import { useState } from "react";
import { fieldsFromScan, type ExpenseDraftFields } from "../domain/expense-draft";
import { amountFollowingLines } from "../domain/receipt-draft";
import { formatAmountInput } from "../domain/split-draft";
import type { ReceiptScan } from "../domain/types";

/** Lo que el borrador necesita saber del desglose del ticket (de `useReceiptReview`). */
export interface ExpenseDraftLines {
  /** Número de filas del desglose. */
  count: number;
  /** Suma de los totales que se entienden (`summary.linesTotalCents`). */
  totalCents: number;
  /** ¿Ha cambiado el desglose desde que se abrió el formulario? */
  dirty: boolean;
}

export interface ExpenseDraftOptions {
  /** ¿Sigue el importe a la suma de líneas al abrir? (`followsLinesAtStart`). */
  followLines: boolean;
  lines: ExpenseDraftLines;
  /** Separador decimal del idioma, para escribir el importe. */
  decimalSeparator?: string;
}

export interface ExpenseDraft {
  /** Campos del borrador, con el importe ya alineado con las líneas si las sigue. */
  fields: ExpenseDraftFields;
  /** Cambia un campo. Para el importe tecleado, `typeAmount`. */
  set<K extends keyof ExpenseDraftFields>(key: K, value: ExpenseDraftFields[K]): void;
  /** Cambia varios campos a partir de los actuales (p. ej., añadir una etiqueta al llegar la respuesta). */
  update(change: (current: ExpenseDraftFields) => Partial<ExpenseDraftFields>): void;
  /** El usuario teclea el importe: deja de seguir a la suma de líneas (RF-GAS-27). */
  typeAmount(text: string): void;
  /** «Usar la suma de líneas»: el importe pasa a ser la suma y vuelve a seguirla. */
  followLinesTotal(): void;
  /**
   * «Usar estos datos» de una lectura del ticket (`fieldsFromScan`). Devuelve si la categoría
   * la ha puesto la lectura (insignia «Auto»). Las líneas y la imagen las pone la pantalla.
   */
  applyScan(scan: ReceiptScan, categoryIds: readonly string[]): { autoCategory: boolean };
}

/**
 * Estado de los campos del formulario de un gasto (apartado 6.1), común a la web y a la
 * aplicación: descripción, importe, fecha, categoría, quién pagó, notas y etiquetas, más la
 * regla de que el importe sigue a la suma de líneas mientras el usuario no fije otro
 * (RF-GAS-25 CA2) y el importe propuesto por una lectura (`proposedAmountFromScan`). Sin
 * interfaz y sin validar: la comprobación es `checkExpenseDraft` sobre `fields`.
 */
export function useExpenseDraft(initial: () => ExpenseDraftFields, options: ExpenseDraftOptions): ExpenseDraft {
  const [fields, setFields] = useState(initial);
  const [follow, setFollow] = useState(options.followLines);
  const decimal = options.decimalSeparator ?? ",";

  // Estado ajustado durante el render (sin efecto): solo cambia cuando la suma deja de coincidir.
  const followed = amountFollowingLines({ follow, dirty: options.lines.dirty, lineCount: options.lines.count, linesTotalCents: options.lines.totalCents });
  const followedText = followed === null ? null : formatAmountInput(followed, decimal);
  let current = fields;
  if (followedText !== null && followedText !== fields.amountText) {
    current = { ...fields, amountText: followedText };
    setFields(current);
  }

  return {
    fields: current,
    set: (key, value) => setFields((previous) => ({ ...previous, [key]: value })),
    update: (change) => setFields((previous) => ({ ...previous, ...change(previous) })),
    typeAmount: (text) => {
      setFollow(false);
      setFields((previous) => ({ ...previous, amountText: text }));
    },
    followLinesTotal: () => {
      setFollow(true);
      setFields((previous) => ({ ...previous, amountText: formatAmountInput(options.lines.totalCents, decimal) }));
    },
    applyScan: (scan, categoryIds) => {
      const change = fieldsFromScan(current, scan, { categoryIds, decimalSeparator: decimal });
      setFields(change.fields);
      setFollow(change.followLines);
      return { autoCategory: change.autoCategory };
    },
  };
}
