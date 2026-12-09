// Respuesta de un modelo de OCR → resultado validado en céntimos (docs/spec/02-gastos.md,
// RF-GAS-23 y apartado 5.4). La respuesta es ENTRADA NO FIABLE: el texto de un ticket puede
// llevar instrucciones, y un modelo puede devolver cualquier cosa. Aquí nada se interpreta:
// se quita el envoltorio, se analiza como JSON, se valida con un esquema estricto y con
// límites, y los importes pasan a céntimos enteros sin coma flotante. Función pura.
import { z } from "zod";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { formatQuantity, LINE_DESCRIPTION_MAX, MAX_RECEIPT_LINES } from "./receipt";
import { MAX_AMOUNT_CENTS } from "./splits";

/** Tamaño máximo del texto de una respuesta: por encima no se intenta ni analizarla. */
export const MAX_RESPONSE_CHARS = 262_144;
/** Longitud máxima del nombre de la tienda. */
export const STORE_MAX = 120;
const MAX_QUANTITY_MILLI = 9_999_999_999;

/** Caracteres de control y de dirección del texto (bidi): nunca llegan a la interfaz. */
const UNSAFE_CHARS = /[\p{Cc}\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;

/** Texto de una sola línea, sin caracteres de control y recortado a `max` caracteres. */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
  return Array.from(text).slice(0, max).join("").trim();
}

/**
 * Número decimal → entero con `scale` decimales, redondeando la mitad lejos de cero, SIN
 * aritmética de coma flotante: se trabaja sobre los dígitos. Admite números de JSON y
 * textos con coma o punto decimal y separador de miles («1.234,56», «1,234.56», «12,5»,
 * «-0.99», «3,50 €»). Devuelve `null` si no es un número o no cabe en un entero seguro.
 */
export function decimalToScaled(value: unknown, scale: number): number | null {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Math.abs(value) >= 1e15) return null;
    // `toFixed` da la expansión decimal sin notación exponencial; 6 decimales bastan para
    // redondear a 2 o 3 sin arrastrar el ruido binario (1.15 → «1.150000»).
    text = value.toFixed(6);
  } else if (typeof value === "string") {
    if (value.length > 40) return null;
    text = value.replace(/[\s €$£]|EUR/gi, "").replace(/^[−–]/, "-");
    const commas = (text.match(/,/g) ?? []).length;
    const dots = (text.match(/\./g) ?? []).length;
    if (commas > 0 && dots > 0) {
      // El último separador que aparece es el decimal; el otro, de miles.
      const decimal = text.lastIndexOf(",") > text.lastIndexOf(".") ? "," : ".";
      text = text.split(decimal === "," ? "." : ",").join("");
      if ((text.match(decimal === "," ? /,/g : /\./g) ?? []).length !== 1) return null;
      text = text.replace(",", ".");
    } else if (commas > 1) text = text.split(",").join("");
    else if (dots > 1) text = text.split(".").join("");
    else text = text.replace(",", ".");
  } else {
    return null;
  }
  const match = /^([+-])?(\d{1,15})(?:\.(\d{1,12}))?$/.exec(text);
  if (!match) return null;
  const fraction = (match[3] ?? "").padEnd(scale + 1, "0");
  let scaled = BigInt(match[2] ?? "0") * 10n ** BigInt(scale) + BigInt(fraction.slice(0, scale) || "0");
  if (Number(fraction[scale]) >= 5) scaled += 1n;
  if (scaled > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const result = Number(scaled);
  return match[1] === "-" && result !== 0 ? -result : result;
}

/** Importe decimal del modelo → céntimos (RF-GAS-23 CA6). `null` si no es un importe admisible. */
export function decimalToCents(value: unknown): number | null {
  const cents = decimalToScaled(value, 2);
  return cents === null || Math.abs(cents) > MAX_AMOUNT_CENTS ? null : cents;
}

/** Quita las vallas de Markdown (```json … ```) que algunos modelos añaden (RF-GAS-23 CA1). */
export function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```[a-zA-Z0-9_-]*\s*\n?([\s\S]*?)\n?```$/.exec(trimmed);
  if (fenced) return (fenced[1] ?? "").trim();
  // Valla de apertura sin cierre: respuesta cortada.
  return trimmed.replace(/^```[a-zA-Z0-9_-]*\s*\n?/, "").trim();
}

/**
 * Repara una respuesta TRUNCADA dentro de la lista de líneas: la corta tras la última línea
 * completa y cierra la lista y el objeto (RF-GAS-23 CA1). Devuelve `null` si no hay ninguna
 * línea completa o si el problema no es un corte dentro de `items`.
 */
export function repairTruncatedJson(text: string): string | null {
  const start = /"items"\s*:\s*\[/.exec(text);
  if (!start) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let lastComplete = -1;
  for (let index = start.index + start[0].length; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") {
      // La lista se cierra bien: el JSON está roto por otra causa y no se repara.
      if (depth === 0) return null;
      depth -= 1;
      if (depth === 0 && char === "}") lastComplete = index;
    }
  }
  return lastComplete === -1 ? null : `${text.slice(0, lastComplete + 1)}]}`;
}

/** Una línea leída, ya en céntimos. */
export interface ScannedLine {
  description: string;
  quantity: string;
  unitPriceCents: number;
  totalCents: number;
}

/** Resultado validado de una lectura. */
export interface ScanResult {
  store: string | null;
  /** Fecha civil del ticket, o `null` si no se leyó o no es creíble. */
  date: string | null;
  /** Clave de la categoría sugerida, solo si está en el conjunto del hogar. */
  categoryKey: string | null;
  lines: ScannedLine[];
  /** Total que dice el ticket; si no lo dice (o es 0 con líneas), la suma de líneas. */
  totalCents: number;
  linesTotalCents: number;
  /** `totalCents − linesTotalCents`: no se exige que cuadren, se informa. */
  mismatchCents: number;
}

export type ScanParseFailure = "EMPTY_RESPONSE" | "TOO_LARGE" | "INVALID_JSON" | "INVALID_SHAPE" | "TOTAL_WITHOUT_LINES";

export type ScanParse = { ok: true; status: "SUCCEEDED" | "PARTIAL" | "EMPTY"; result: ScanResult } | { ok: false; reason: ScanParseFailure };

const numeric = z.union([z.number(), z.string().max(40)]);

/** Forma exigida al modelo (apartado 5.4), estricta: una clave de más invalida la respuesta. */
const responseSchema = z.strictObject({
  store: z.unknown().optional(),
  date: z.unknown().optional(),
  category: z.unknown().optional(),
  items: z
    .array(z.strictObject({ description: z.string().max(4000), quantity: numeric, unitPrice: numeric, total: numeric }))
    .max(MAX_RECEIPT_LINES),
  total: numeric.optional(),
});

export interface ScanParseOptions {
  /** Claves de las categorías del conjunto efectivo del hogar (RF-GAS-23 CA5). */
  categoryKeys: readonly string[];
  /** Última fecha civil creíble (la del gasto más futuro admitido); una posterior se descarta. */
  latestDate?: string | undefined;
}

/**
 * Valida la respuesta de UN proveedor. `ok: false` significa «este proveedor ha fallado»:
 * la cadena prueba el siguiente (RF-GAS-22 CA2).
 *
 *  - Vacía, demasiado grande, JSON que no se puede reparar o forma no válida → fallo.
 *  - JSON truncado dentro de las líneas → se repara y el resultado es `PARTIAL`.
 *  - Una línea con cantidad, precio o total no numéricos → fallo (CA2).
 *  - Total mayor que cero sin líneas → fallo (CA3). Sin líneas y total 0 → `EMPTY` (CA4).
 *  - Tienda y fecha tolerantes: lo que no vale queda vacío. Categoría fuera del conjunto → nula.
 *  - Cantidad ≤ 0 → 1. Importes fuera de ±99 999 999 céntimos → fallo.
 */
export function parseScanResponse(raw: string, options: ScanParseOptions): ScanParse {
  if (raw.length > MAX_RESPONSE_CHARS) return { ok: false, reason: "TOO_LARGE" };
  const text = stripCodeFences(raw);
  if (text.length === 0) return { ok: false, reason: "EMPTY_RESPONSE" };

  let json: unknown;
  let repaired = false;
  try {
    json = JSON.parse(text);
  } catch {
    const fixed = repairTruncatedJson(text);
    if (fixed === null) return { ok: false, reason: "INVALID_JSON" };
    try {
      json = JSON.parse(fixed);
      repaired = true;
    } catch {
      return { ok: false, reason: "INVALID_JSON" };
    }
  }
  const parsed = responseSchema.safeParse(json);
  if (!parsed.success) return { ok: false, reason: "INVALID_SHAPE" };
  const data = parsed.data;
  // El total solo puede faltar en una respuesta reparada (se cortó antes de llegar a él).
  if (data.total === undefined && !repaired) return { ok: false, reason: "INVALID_SHAPE" };

  const lines: ScannedLine[] = [];
  let linesTotalCents = 0;
  for (const item of data.items) {
    const quantityMilli = decimalToScaled(item.quantity, 3);
    const unitPriceCents = decimalToCents(item.unitPrice);
    const totalCents = decimalToCents(item.total);
    if (quantityMilli === null || unitPriceCents === null || totalCents === null) return { ok: false, reason: "INVALID_SHAPE" };
    const milli = quantityMilli <= 0 || quantityMilli > MAX_QUANTITY_MILLI ? 1000 : quantityMilli;
    lines.push({ description: cleanText(item.description, LINE_DESCRIPTION_MAX), quantity: formatQuantity(milli), unitPriceCents, totalCents });
    linesTotalCents += totalCents;
  }
  if (Math.abs(linesTotalCents) > MAX_AMOUNT_CENTS) return { ok: false, reason: "INVALID_SHAPE" };

  const reported = data.total === undefined ? 0 : decimalToCents(data.total);
  if (reported === null || reported < 0) return { ok: false, reason: "INVALID_SHAPE" };
  if (lines.length === 0 && reported > 0) return { ok: false, reason: "TOTAL_WITHOUT_LINES" };

  const store = cleanText(data.store, STORE_MAX);
  const date = typeof data.date === "string" && isPlainDate(data.date) && data.date >= "2000-01-01" && (options.latestDate === undefined || data.date <= options.latestDate) ? data.date : null;
  const categoryKey = typeof data.category === "string" && options.categoryKeys.includes(data.category) ? data.category : null;
  const totalCents = reported > 0 ? reported : linesTotalCents;
  const result: ScanResult = { store: store.length > 0 ? store : null, date, categoryKey, lines, totalCents, linesTotalCents, mismatchCents: totalCents - linesTotalCents };
  if (lines.length === 0) return { ok: true, status: "EMPTY", result: { ...result, store: null, date: null, categoryKey: null } };
  return { ok: true, status: repaired ? "PARTIAL" : "SUCCEEDED", result };
}

/** Esquema JSON que se exige al modelo (apartado 5.4), con las categorías del hogar como `enum`. */
export function receiptJsonSchema(categoryKeys: readonly string[]): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      store: { type: "string" },
      date: { type: "string", description: "YYYY-MM-DD o cadena vacía si no se lee" },
      category: { type: "string", enum: [...categoryKeys] },
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            description: { type: "string" },
            quantity: { type: "number" },
            unitPrice: { type: "number" },
            total: { type: "number" },
          },
          required: ["description", "quantity", "unitPrice", "total"],
          additionalProperties: false,
        },
      },
      total: { type: "number" },
    },
    required: ["store", "date", "category", "items", "total"],
    additionalProperties: false,
  };
}

/** El mismo esquema sin ninguna clave `additionalProperties` (Gemini responde 400 si la ve). */
export function withoutAdditionalProperties(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map((item) => withoutAdditionalProperties(item));
  if (typeof schema !== "object" || schema === null) return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key]) => key !== "additionalProperties")
      .map(([key, value]) => [key, withoutAdditionalProperties(value)]),
  );
}
