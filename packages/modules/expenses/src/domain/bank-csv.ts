// Importación de CSV bancario (docs/spec/02-gastos.md, RF-GAS-53). Puro y sin dependencias:
// descodifica los bytes, analiza el CSV, propone el mapeo de columnas y normaliza cada fila a
// `{ fecha civil, céntimos enteros, concepto }`. Se ejecuta en el navegador: el servidor solo
// recibe filas ya normalizadas y las vuelve a validar.
//
// El fichero es ENTRADA NO FIABLE: todo está acotado (bytes, filas, columnas, longitud de
// celda) y ningún importe pasa por coma flotante.
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { normalizeText } from "@fogarr/core/lib/text";
import { MAX_AMOUNT_CENTS } from "./splits";

/** Tamaño máximo del fichero: 2 MiB. */
export const CSV_MAX_BYTES = 2 * 1024 * 1024;
/** Filas que se analizan como mucho (cabecera y filas no importables incluidas). */
export const CSV_MAX_ROWS = 10_000;
export const CSV_MAX_COLUMNS = 50;
/** Longitud máxima de una celda, en unidades UTF-16. */
export const CSV_MAX_FIELD = 2000;
/** Filas que admite UNA importación (RF-GAS-53 CA1). */
export const IMPORT_MAX_ROWS = 2000;
/** El concepto se guarda como descripción del gasto: mismo tope (RF-GAS-01). */
export const IMPORT_DESCRIPTION_MAX = 200;

export type CsvErrorCode = "TOO_LARGE" | "BINARY" | "EMPTY" | "TOO_MANY_ROWS" | "TOO_MANY_COLUMNS" | "FIELD_TOO_LONG" | "UNTERMINATED_QUOTE";

/** El fichero no se puede analizar. El mensaje nunca contiene nada del fichero. */
export class CsvError extends Error {
  readonly code: CsvErrorCode;

  constructor(code: CsvErrorCode) {
    super(`CSV no válido: ${code}`);
    this.name = "CsvError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------------------
// Bytes → texto

export type CsvEncoding = "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";

/** Bytes 0x80\u20130x9F de Windows-1252 (el resto coincide con Latin-1). Los cinco sin asignar quedan como control C1. */
const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122,
  0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178,
];

const CHUNK = 8192;

function fromCodePoints(next: (push: (codePoint: number) => void) => boolean): string | null {
  const parts: string[] = [];
  let chunk: number[] = [];
  const push = (codePoint: number) => {
    chunk.push(codePoint);
    if (chunk.length >= CHUNK) {
      parts.push(String.fromCodePoint(...chunk));
      chunk = [];
    }
  };
  if (!next(push)) return null;
  if (chunk.length > 0) parts.push(String.fromCodePoint(...chunk));
  return parts.join("");
}

/** UTF-8 ESTRICTO: `null` ante cualquier secuencia inválida, demasiado larga o un sustituto. */
function decodeUtf8(bytes: Uint8Array, start: number): string | null {
  return fromCodePoints((push) => {
    let index = start;
    while (index < bytes.length) {
      const first = bytes[index] as number;
      if (first < 0x80) {
        push(first);
        index += 1;
        continue;
      }
      let extra: number;
      let codePoint: number;
      let minimum: number;
      if (first >= 0xc2 && first <= 0xdf) [extra, codePoint, minimum] = [1, first & 0x1f, 0x80];
      else if (first >= 0xe0 && first <= 0xef) [extra, codePoint, minimum] = [2, first & 0x0f, 0x800];
      else if (first >= 0xf0 && first <= 0xf4) [extra, codePoint, minimum] = [3, first & 0x07, 0x10000];
      else return false;
      if (index + extra >= bytes.length) return false;
      for (let offset = 1; offset <= extra; offset += 1) {
        const continuation = bytes[index + offset] as number;
        if ((continuation & 0xc0) !== 0x80) return false;
        codePoint = (codePoint << 6) | (continuation & 0x3f);
      }
      if (codePoint < minimum || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return false;
      push(codePoint);
      index += extra + 1;
    }
    return true;
  });
}

function decodeUtf16(bytes: Uint8Array, start: number, littleEndian: boolean): string {
  const text = fromCodePoints((push) => {
    for (let index = start; index + 1 < bytes.length; index += 2) {
      const a = bytes[index] as number;
      const b = bytes[index + 1] as number;
      // Las unidades UTF-16 se entregan tal cual: una pareja de sustitutos sigue siéndolo.
      push(littleEndian ? a | (b << 8) : (a << 8) | b);
    }
    return true;
  });
  return text ?? "";
}

function decodeCp1252(bytes: Uint8Array): string {
  const text = fromCodePoints((push) => {
    for (const byte of bytes) push(byte >= 0x80 && byte <= 0x9f ? (CP1252_HIGH[byte - 0x80] as number) : byte);
    return true;
  });
  return text ?? "";
}

/**
 * Bytes del fichero → texto. UTF-8 (con o sin BOM) si es UTF-8 válido; UTF-16 solo con BOM
 * (lo exporta Excel como «Texto Unicode»); en otro caso, Windows-1252, que es lo que entregan
 * muchos bancos y contiene a Latin-1. Un byte nulo fuera de UTF-16 delata un binario.
 */
export function decodeCsv(bytes: Uint8Array): { text: string; encoding: CsvEncoding } {
  if (bytes.length > CSV_MAX_BYTES) throw new CsvError("TOO_LARGE");
  if (bytes.length === 0) throw new CsvError("EMPTY");
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: decodeUtf16(bytes, 2, true), encoding: "utf-16le" };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: decodeUtf16(bytes, 2, false), encoding: "utf-16be" };
  if (bytes.includes(0)) throw new CsvError("BINARY");
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const utf8 = decodeUtf8(bytes, start);
  if (utf8 !== null) return { text: utf8, encoding: "utf-8" };
  return { text: decodeCp1252(bytes), encoding: "windows-1252" };
}

// ---------------------------------------------------------------------------------------
// Texto → filas

export const CSV_DELIMITERS = [";", "\t", ","] as const;
export type CsvDelimiter = (typeof CSV_DELIMITERS)[number];

/**
 * Separador más probable: el que aparece en la primera línea y el mismo número de veces en
 * más de las siguientes, sin contar lo que va entre comillas. A igualdad gana `;`: en un
 * extracto separado por `;` cada línea de datos suele llevar además UNA coma, la del importe.
 */
export function detectDelimiter(text: string): CsvDelimiter {
  const counts: Record<CsvDelimiter, number[]> = { ";": [], "\t": [], ",": [] };
  let current: Record<CsvDelimiter, number> = { ";": 0, "\t": 0, ",": 0 };
  let quoted = false;
  let lines = 0;
  let seen = false;
  const flush = () => {
    if (!seen) return;
    for (const delimiter of CSV_DELIMITERS) counts[delimiter].push(current[delimiter]);
    current = { ";": 0, "\t": 0, ",": 0 };
    seen = false;
    lines += 1;
  };
  const limit = Math.min(text.length, 64 * 1024);
  for (let index = 0; index < limit && lines < 20; index += 1) {
    const char = text[index] as string;
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === "\n" || char === "\r")) flush();
    else {
      seen = true;
      if (!quoted && (char === ";" || char === "\t" || char === ",")) current[char] += 1;
    }
  }
  if (lines < 20) flush();
  // La referencia es la PRIMERA línea (casi siempre la cabecera, que no lleva importes).
  let best: CsvDelimiter = ";";
  let bestScore = 0;
  for (const delimiter of CSV_DELIMITERS) {
    const reference = counts[delimiter][0] ?? 0;
    const score = reference === 0 ? 0 : counts[delimiter].filter((count) => count === reference).length;
    if (score > bestScore) [best, bestScore] = [delimiter, score];
  }
  return best;
}

const trimCell = (value: string) => value.replace(/^[\s\u00a0\ufeff]+|[\s\u00a0]+$/g, "");

/**
 * Analizador de CSV (RFC 4180, tolerante): comillas dobles con `""` como comilla literal,
 * separadores y saltos de línea dentro de comillas, finales de línea `\n`, `\r\n` o `\r`.
 * Las líneas vacías se saltan. Una comilla solo abre campo al principio de la celda. Todo
 * está acotado; al pasarse, `CsvError` (nunca una fila a medias).
 */
export function parseCsv(text: string, delimiter: CsvDelimiter = detectDelimiter(text)): { rows: string[][]; delimiter: CsvDelimiter } {
  if (text.length > CSV_MAX_BYTES) throw new CsvError("TOO_LARGE");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  /** El campo actual fue (o es) un campo entre comillas: conserva sus espacios. */
  let wasQuoted = false;
  /** Espacios vistos tras la comilla de cierre: solo cuentan si después viene más texto. */
  let afterQuote = "";

  const endField = () => {
    if (row.length >= CSV_MAX_COLUMNS) throw new CsvError("TOO_MANY_COLUMNS");
    row.push(wasQuoted ? field : trimCell(field));
    field = "";
    wasQuoted = false;
    afterQuote = "";
  };
  const endRow = () => {
    endField();
    if (row.length > 1 || row[0] !== "") {
      if (rows.length >= CSV_MAX_ROWS) throw new CsvError("TOO_MANY_ROWS");
      rows.push(row);
    }
    row = [];
  };

  const length = text.length;
  let index = 0;
  while (index < length) {
    const char = text[index] as string;
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
        } else {
          quoted = false;
          index += 1;
        }
      } else {
        // Tramo literal hasta la siguiente comilla, de una vez.
        let end = text.indexOf('"', index);
        if (end === -1) end = length;
        if (field.length + (end - index) > CSV_MAX_FIELD) throw new CsvError("FIELD_TOO_LONG");
        field += text.slice(index, end);
        index = end;
      }
      continue;
    }
    if (char === '"' && field.trim() === "" && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
      field = "";
      index += 1;
    } else if (char === delimiter) {
      endField();
      index += 1;
    } else if (char === "\n" || char === "\r") {
      endRow();
      index += char === "\r" && text[index + 1] === "\n" ? 2 : 1;
    } else if (wasQuoted && (char === " " || char === "\t" || char === "\u00a0")) {
      afterQuote += char;
      index += 1;
    } else {
      if (field.length + afterQuote.length >= CSV_MAX_FIELD) throw new CsvError("FIELD_TOO_LONG");
      field += afterQuote + char;
      afterQuote = "";
      index += 1;
    }
  }
  if (quoted) throw new CsvError("UNTERMINATED_QUOTE");
  if (field !== "" || wasQuoted || row.length > 0) endRow();
  if (rows.length === 0) throw new CsvError("EMPTY");
  return { rows, delimiter };
}

// ---------------------------------------------------------------------------------------
// Celdas → fecha e importe

export const CSV_DATE_FORMATS = ["DMY", "YMD", "MDY"] as const;
export type CsvDateFormat = (typeof CSV_DATE_FORMATS)[number];
export const CSV_DECIMALS = [",", "."] as const;
export type CsvDecimal = (typeof CSV_DECIMALS)[number];
/** Qué signo marca un gasto en la columna de importe: los negativos (lo habitual) o los positivos. */
export const CSV_EXPENSE_SIGNS = ["negative", "positive"] as const;
export type CsvExpenseSign = (typeof CSV_EXPENSE_SIGNS)[number];

const pad = (value: number, size: number) => String(value).padStart(size, "0");

/**
 * Fecha de una celda → fecha civil REAL (`31/02` se rechaza). Admite `/`, `-` y `.` como
 * separadores, día y mes de una o dos cifras, año de cuatro cifras o de dos (20xx), ocho
 * cifras seguidas y una hora detrás, que se ignora. Años entre 1900 y 2100.
 */
export function parseBankDate(text: string, format: CsvDateFormat): PlainDate | null {
  const cell = trimCell(text).split(/[\sT]/)[0] ?? "";
  if (cell.length < 6 || cell.length > 10) return null;
  let parts: string[];
  if (/^\d{8}$/.test(cell)) parts = format === "YMD" ? [cell.slice(0, 4), cell.slice(4, 6), cell.slice(6)] : [cell.slice(0, 2), cell.slice(2, 4), cell.slice(4)];
  else parts = cell.split(/[/.-]/);
  if (parts.length !== 3 || parts.some((part) => !/^\d{1,4}$/.test(part))) return null;
  const [a, b, c] = parts.map(Number) as [number, number, number];
  const [yearText, year, month, day] = format === "YMD" ? [parts[0], a, b, c] : format === "DMY" ? [parts[2], c, b, a] : [parts[2], c, a, b];
  const digits = (yearText as string).length;
  if (digits !== 4 && digits !== 2) return null;
  const fullYear = digits === 2 ? 2000 + year : year;
  if (fullYear < 1900 || fullYear > 2100) return null;
  const date = `${pad(fullYear, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
  return isPlainDate(date) ? date : null;
}

/**
 * Importe de una celda → céntimos enteros CON SIGNO, sin coma flotante. Admite símbolo o
 * código de moneda, espacios, separador de miles (el que no es el decimal, o un apóstrofo),
 * signo delante o detrás, el signo menos tipográfico y los paréntesis contables. Más de dos
 * decimales, o cualquier otra cosa, es `null`.
 */
export function parseBankAmount(text: string, decimal: CsvDecimal): number | null {
  let cell = trimCell(text).replace(/[\s\u00a0\u202f']/g, "");
  if (cell.length === 0 || cell.length > 40) return null;
  let negative = false;
  if (/^\(.*\)$/.test(cell)) {
    negative = true;
    cell = cell.slice(1, -1);
  }
  cell = cell.replace(/^[A-Za-z€$£]{1,3}|[A-Za-z€$£]{1,3}$/g, "");
  const sign = /^[+\-\u2212\u2013]/.exec(cell)?.[0] ?? /[+\-\u2212\u2013]$/.exec(cell)?.[0];
  if (sign) {
    if (sign !== "+") negative = !negative;
    cell = cell.startsWith(sign) ? cell.slice(1) : cell.slice(0, -1);
  }
  cell = cell.replace(/^[A-Za-z€$£]{1,3}|[A-Za-z€$£]{1,3}$/g, "");
  const thousands = decimal === "," ? "." : ",";
  // Los miles van en grupos de tres: «1.234,56» sí, «12.5,0» no.
  const grouped = new RegExp(`^\\d{1,3}(?:\\${thousands}\\d{3})+(?:\\${decimal}\\d{1,2})?$`);
  const plain = new RegExp(`^\\d{1,12}(?:\\${decimal}\\d{1,2})?$`);
  if (grouped.test(cell)) cell = cell.split(thousands).join("");
  else if (!plain.test(cell)) return null;
  const [whole = "0", fraction = ""] = cell.split(decimal);
  if (whole.length > 12) return null;
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) return null;
  return negative && cents !== 0 ? -cents : cents;
}

// ---------------------------------------------------------------------------------------
// Mapeo de columnas

/** Qué columna es qué y cómo se leen (RF-GAS-53). Es lo que el dispositivo recuerda. */
export interface CsvMapping {
  /** Índice de la primera fila de datos (las anteriores son cabecera o preámbulo). */
  firstDataRow: number;
  dateColumn: number;
  amountColumn: number;
  descriptionColumn: number;
  dateFormat: CsvDateFormat;
  decimal: CsvDecimal;
  expenseSign: CsvExpenseSign;
}

const DATE_HEADERS = ["fecha operacion", "fecha de operacion", "fecha", "f. operacion", "f.operacion", "date", "data", "dia"];
const AMOUNT_HEADERS = ["importe", "amount", "cantidad", "import", "monto", "valor"];
const AMOUNT_EXCLUDED = ["saldo", "balance", "fecha", "date", "divisa", "moneda", "currency"];
const DESCRIPTION_HEADERS = ["concepto", "descripcion", "description", "concept", "detalle", "movimiento", "comercio", "observaciones", "texto", "descricion", "descrición"];

function headerIndex(cells: readonly string[], wanted: readonly string[], excluded: readonly string[] = []): number {
  for (const word of wanted) {
    const index = cells.findIndex((cell) => cell.includes(normalizeText(word)) && !excluded.some((other) => cell.includes(other)));
    if (index !== -1) return index;
  }
  return -1;
}

const anyDate = (cell: string) => CSV_DATE_FORMATS.some((format) => parseBankDate(cell, format) !== null);
const anyAmount = (cell: string) => /\d/.test(cell) && (parseBankAmount(cell, ",") !== null || parseBankAmount(cell, ".") !== null);

/** Formato de fecha que entienden TODAS las celdas de la muestra; a igualdad, día/mes/año. */
export function detectDateFormat(cells: readonly string[]): CsvDateFormat {
  const sample = cells.filter((cell) => cell !== "").slice(0, 200);
  let best: CsvDateFormat = "DMY";
  let bestCount = -1;
  for (const format of ["DMY", "YMD", "MDY"] as const) {
    const count = sample.filter((cell) => parseBankDate(cell, format) !== null).length;
    if (count > bestCount) [best, bestCount] = [format, count];
  }
  return best;
}

/** Separador decimal que entienden más celdas de la muestra; a igualdad, la coma. */
export function detectDecimal(cells: readonly string[]): CsvDecimal {
  const sample = cells.filter((cell) => cell !== "").slice(0, 200);
  // Solo deciden las celdas que distinguen: «12,50» frente a «12.50». «1.234» vale con las dos.
  const comma = sample.filter((cell) => parseBankAmount(cell, ",") !== null && parseBankAmount(cell, ".") === null).length;
  const dot = sample.filter((cell) => parseBankAmount(cell, ".") !== null && parseBankAmount(cell, ",") === null).length;
  return dot > comma ? "." : ",";
}

const column = (rows: readonly string[][], index: number, from: number) => rows.slice(from).map((row) => row[index] ?? "");

/**
 * Propone el mapeo: por los nombres de la cabecera si hay una fila que nombre fecha, importe
 * y concepto (se busca en las 30 primeras: algunos bancos anteponen un preámbulo); si no,
 * por el contenido de las columnas. `null` si no se reconoce: lo elige el usuario.
 */
export function detectMapping(rows: readonly string[][]): CsvMapping | null {
  let firstDataRow = 0;
  let dateColumn = -1;
  let amountColumn = -1;
  let descriptionColumn = -1;
  for (let index = 0; index < Math.min(rows.length, 30); index += 1) {
    const cells = (rows[index] as string[]).map((cell) => normalizeText(cell));
    const date = headerIndex(cells, DATE_HEADERS);
    const amount = headerIndex(cells, AMOUNT_HEADERS, AMOUNT_EXCLUDED);
    const description = headerIndex(cells, DESCRIPTION_HEADERS);
    if (date !== -1 && amount !== -1 && description !== -1 && new Set([date, amount, description]).size === 3) {
      [firstDataRow, dateColumn, amountColumn, descriptionColumn] = [index + 1, date, amount, description];
      break;
    }
  }
  if (dateColumn === -1) {
    const sample = rows.slice(0, 200);
    const width = Math.max(0, ...sample.map((row) => row.length));
    const score = (index: number, test: (cell: string) => boolean) => sample.filter((row) => test(row[index] ?? "")).length;
    const half = Math.ceil(sample.length / 2);
    const columns = Array.from({ length: width }, (_, index) => index);
    dateColumn = columns.find((index) => score(index, anyDate) >= half) ?? -1;
    amountColumn = columns.find((index) => index !== dateColumn && score(index, (cell) => !anyDate(cell) && anyAmount(cell)) >= half) ?? -1;
    const rest = columns.filter((index) => index !== dateColumn && index !== amountColumn && score(index, (cell) => cell !== "" && !anyDate(cell) && !anyAmount(cell)) >= half);
    const total = (index: number) => sample.reduce((sum, row) => sum + (row[index] ?? "").length, 0);
    descriptionColumn = rest.sort((a, b) => total(b) - total(a))[0] ?? -1;
    if (dateColumn === -1 || amountColumn === -1 || descriptionColumn === -1) return null;
  }
  const amounts = column(rows, amountColumn, firstDataRow);
  const decimal = detectDecimal(amounts);
  const negatives = amounts.slice(0, 200).some((cell) => (parseBankAmount(cell, decimal) ?? 0) < 0);
  return {
    firstDataRow,
    dateColumn,
    amountColumn,
    descriptionColumn,
    dateFormat: detectDateFormat(column(rows, dateColumn, firstDataRow)),
    decimal,
    expenseSign: negatives ? "negative" : "positive",
  };
}

/** ¿Vale este mapeo (recordado de otra vez) para estas filas? */
export function mappingFits(mapping: CsvMapping, rows: readonly string[][]): boolean {
  const width = Math.max(0, ...rows.slice(0, 50).map((row) => row.length));
  const columns = [mapping.dateColumn, mapping.amountColumn, mapping.descriptionColumn];
  return (
    columns.every((index) => Number.isInteger(index) && index >= 0 && index < width) &&
    new Set(columns).size === 3 &&
    Number.isInteger(mapping.firstDataRow) &&
    mapping.firstDataRow >= 0 &&
    mapping.firstDataRow < rows.length &&
    CSV_DATE_FORMATS.includes(mapping.dateFormat) &&
    CSV_DECIMALS.includes(mapping.decimal) &&
    CSV_EXPENSE_SIGNS.includes(mapping.expenseSign)
  );
}

// ---------------------------------------------------------------------------------------
// Filas → movimientos normalizados

export type BankRowIssue = "INVALID_DATE" | "FUTURE_DATE" | "INVALID_AMOUNT" | "AMOUNT_TOO_LARGE" | "NOT_EXPENSE" | "EMPTY_DESCRIPTION";

/** Una fila del fichero ya leída: o es un gasto importable, o lleva el motivo por el que no. */
export interface BankRow {
  /** Posición de la fila entre las analizadas (desde 1), para señalarla en la vista previa. */
  line: number;
  date: PlainDate | null;
  /** Importe del gasto, siempre positivo; `null` si no se entiende. */
  amountCents: number | null;
  description: string;
  issue: BankRowIssue | null;
}

/**
 * Concepto → descripción del gasto: sin caracteres de control, recortado, 200 caracteres como
 * mucho. Los espacios internos NO se colapsan aquí: la huella de importación se calcula con el
 * concepto solo recortado, como en killbill (RF-GAS-53 CA4); el servidor los colapsa al guardar.
 */
export function cleanBankDescription(text: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/g, " ").trim();
  return Array.from(clean).slice(0, IMPORT_DESCRIPTION_MAX).join("").trim();
}

/**
 * Aplica el mapeo a las filas de datos. Una fila inválida NO aborta: sale con su motivo y la
 * vista previa la enseña sin poder marcarla. `latestDate` es la última fecha admitida (un
 * día por delante de hoy en la zona del hogar, RF-GAS-02 CA3).
 */
export function normalizeBankRows(rows: readonly string[][], mapping: CsvMapping, latestDate?: PlainDate): BankRow[] {
  const output: BankRow[] = [];
  for (let index = mapping.firstDataRow; index < rows.length; index += 1) {
    const row = rows[index] as string[];
    const date = parseBankDate(row[mapping.dateColumn] ?? "", mapping.dateFormat);
    const signed = parseBankAmount(row[mapping.amountColumn] ?? "", mapping.decimal);
    const description = cleanBankDescription(row[mapping.descriptionColumn] ?? "");
    const amountCents = signed === null ? null : mapping.expenseSign === "negative" ? -signed : signed;
    let issue: BankRowIssue | null = null;
    if (date === null) issue = "INVALID_DATE";
    else if (amountCents === null) issue = "INVALID_AMOUNT";
    else if (amountCents <= 0) issue = "NOT_EXPENSE";
    else if (amountCents > MAX_AMOUNT_CENTS) issue = "AMOUNT_TOO_LARGE";
    else if (description === "") issue = "EMPTY_DESCRIPTION";
    else if (latestDate !== undefined && date > latestDate) issue = "FUTURE_DATE";
    output.push({ line: index + 1, date, amountCents: amountCents !== null && amountCents > 0 ? amountCents : null, description, issue });
  }
  return output;
}

// ---------------------------------------------------------------------------------------
// Huella de importación (apartado 4.2)

/**
 * Texto del que sale la huella de cada fila (el servidor le aplica sha256):
 * `<ámbito>|<fecha>|<céntimos>|<descripción recortada y en minúsculas>`, y `|<n>` (n ≥ 1) para
 * la segunda y siguientes filas idénticas del MISMO lote: así dos movimientos iguales el
 * mismo día se importan los dos (RF-GAS-53 CA3) y reimportar el fichero no crea ninguno (CA2).
 * `scope` es el usuario en un hogar personal (compatible con killbill) y el hogar en el resto.
 */
export function importFingerprintSources(scope: string, rows: ReadonlyArray<{ date: string; amountCents: number; description: string }>): string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = `${scope}|${fingerprintKey(row)}`;
    const repeats = seen.get(base) ?? 0;
    seen.set(base, repeats + 1);
    return repeats === 0 ? base : `${base}|${repeats}`;
  });
}

/** Parte de la huella que no depende del ámbito: fecha, céntimos y concepto recortado y en minúsculas. */
function fingerprintKey(row: { date: string; amountCents: number; description: string }): string {
  return `${row.date}|${row.amountCents}|${row.description.trim().toLowerCase()}`;
}

/**
 * Filas importables (sin motivo de rechazo) que son idénticas a otra del MISMO fichero según la
 * huella: misma fecha, mismo importe y mismo concepto recortado y en minúsculas. Devuelve sus
 * `line`, todas las del grupo (también la primera). La vista previa las avisa (RF-GAS-53 CA4):
 * fogarr las importa todas (CA3), la segunda y siguientes con `|n` en la huella, mientras que
 * killbill se quedaba con una; si el extracto ya se importó en killbill, esas filas se crean de
 * nuevo en fogarr, y desmarcar una cambia la huella de las siguientes (CA2).
 */
export function repeatedBankRowLines(rows: readonly BankRow[]): Set<number> {
  const groups = new Map<string, number[]>();
  for (const row of rows) {
    if (row.issue !== null || row.date === null || row.amountCents === null) continue;
    const key = fingerprintKey({ date: row.date, amountCents: row.amountCents, description: row.description });
    const lines = groups.get(key);
    if (lines) lines.push(row.line);
    else groups.set(key, [row.line]);
  }
  const repeated = new Set<number>();
  for (const lines of groups.values()) if (lines.length > 1) for (const line of lines) repeated.add(line);
  return repeated;
}
