import { describe, expect, it } from "vitest";
import {
  cleanBankDescription,
  CSV_MAX_BYTES,
  CSV_MAX_COLUMNS,
  CSV_MAX_FIELD,
  CSV_MAX_ROWS,
  CsvError,
  decodeCsv,
  detectDateFormat,
  detectDecimal,
  detectDelimiter,
  detectMapping,
  importFingerprintSources,
  repeatedBankRowLines,
  mappingFits,
  normalizeBankRows,
  parseBankAmount,
  parseBankDate,
  parseCsv,
  type BankRow,
  type CsvMapping,
} from "./bank-csv";

// Datos inventados: ningún movimiento, concepto ni cuenta de estas pruebas es real.

const bytes = (...values: number[]) => new Uint8Array(values);
const ascii = (text: string) => new Uint8Array(Array.from(text, (char) => char.charCodeAt(0)));
const codeOf = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof CsvError) return error.code;
    throw error;
  }
  return "sin error";
};

describe("decodeCsv: codificaciones (RF-GAS-53)", () => {
  it("RF-GAS-53: UTF-8 sin BOM y con BOM dan el mismo texto, sin la marca", () => {
    const plain = bytes(0x63, 0x61, 0x66, 0xc3, 0xa9, 0x3b, 0xe2, 0x82, 0xac);
    const withBom = bytes(0xef, 0xbb, 0xbf, ...plain);
    expect(decodeCsv(plain)).toEqual({ text: "café;€", encoding: "utf-8" });
    expect(decodeCsv(withBom)).toEqual({ text: "café;€", encoding: "utf-8" });
  });

  it("RF-GAS-53: un emoji de cuatro bytes se descodifica entero", () => {
    expect(decodeCsv(bytes(0xf0, 0x9f, 0x8d, 0x95)).text).toBe("\u{1f355}");
  });

  it("RF-GAS-53: lo que no es UTF-8 válido se lee como Windows-1252 (que contiene a Latin-1)", () => {
    // «Peluquería;10,00 €» en Windows-1252: í = 0xED, € = 0x80.
    const cp1252 = bytes(...ascii("Peluquer"), 0xed, ...ascii("a;10,00 "), 0x80);
    expect(decodeCsv(cp1252)).toEqual({ text: "Peluquería;10,00 €", encoding: "windows-1252" });
    // Latin-1 puro: ñ = 0xF1.
    expect(decodeCsv(bytes(...ascii("a"), 0xf1, ...ascii("o"))).text).toBe("año");
  });

  it.each([
    ["continuación suelta", [0x80]],
    ["secuencia truncada", [0xc3]],
    ["codificación demasiado larga", [0xc0, 0xaf]],
    ["sustituto codificado", [0xed, 0xa0, 0x80]],
    ["fuera de Unicode", [0xf4, 0x90, 0x80, 0x80]],
  ])("RF-GAS-53: UTF-8 inválido (%s) no se acepta como UTF-8", (_name, values) => {
    expect(decodeCsv(bytes(0x61, ...values)).encoding).toBe("windows-1252");
  });

  it("RF-GAS-53: UTF-16 con BOM (little y big endian)", () => {
    expect(decodeCsv(bytes(0xff, 0xfe, 0x61, 0x00, 0xf1, 0x00))).toEqual({ text: "añ", encoding: "utf-16le" });
    expect(decodeCsv(bytes(0xfe, 0xff, 0x00, 0x61, 0x00, 0xf1))).toEqual({ text: "añ", encoding: "utf-16be" });
  });

  it("RF-GAS-53: un binario (byte nulo), un fichero vacío y uno gigante se rechazan sin leerlos", () => {
    expect(codeOf(() => decodeCsv(bytes(0x50, 0x4b, 0x03, 0x04, 0x00, 0x00)))).toBe("BINARY");
    expect(codeOf(() => decodeCsv(bytes()))).toBe("EMPTY");
    expect(codeOf(() => decodeCsv(new Uint8Array(CSV_MAX_BYTES + 1)))).toBe("TOO_LARGE");
  });

  it("RF-GAS-53: un fichero del tamaño máximo se descodifica", () => {
    const big = new Uint8Array(CSV_MAX_BYTES).fill(0x61);
    expect(decodeCsv(big).text.length).toBe(CSV_MAX_BYTES);
  });
});

describe("parseCsv: separadores, comillas y saltos de línea (RF-GAS-53)", () => {
  it.each([
    ["punto y coma", "a;b;c\n1;2;3", ";"],
    ["coma", "a,b,c\n1,2,3", ","],
    ["tabulador", "a\tb\tc\n1\t2\t3", "\t"],
  ])("RF-GAS-53: separador %s detectado", (_name, text, delimiter) => {
    expect(detectDelimiter(text)).toBe(delimiter);
    expect(parseCsv(text).rows).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("RF-GAS-53: con `;` como separador, la coma decimal de cada línea no confunde", () => {
    const text = "Fecha;Concepto;Importe\n01/02/2024;Panadería;-3,50\n02/02/2024;Mercado;-12,00\n";
    expect(detectDelimiter(text)).toBe(";");
  });

  it("RF-GAS-53: con `,` como separador, los importes entre comillas llevan su coma", () => {
    const text = 'Fecha,Concepto,Importe\n01/02/2024,Mercado,"-12,50"\n02/02/2024,"Pan, leche","-3,00"\n';
    expect(detectDelimiter(text)).toBe(",");
    expect(parseCsv(text).rows[2]).toEqual(["02/02/2024", "Pan, leche", "-3,00"]);
  });

  it("RF-GAS-53: comillas dobladas, separador y salto de línea dentro de un campo", () => {
    const text = 'a;"dice ""hola""; y sigue";c\r\n"línea 1\nlínea 2";x;y\r\n';
    expect(parseCsv(text, ";").rows).toEqual([
      ["a", 'dice "hola"; y sigue', "c"],
      ["línea 1\nlínea 2", "x", "y"],
    ]);
  });

  it("RF-GAS-53: finales de línea \\n, \\r\\n y \\r; las líneas vacías se saltan", () => {
    expect(parseCsv("a;b\r\n\r\nc;d\re;f\n\n", ";").rows).toEqual([
      ["a", "b"],
      ["c", "d"],
      ["e", "f"],
    ]);
  });

  it("RF-GAS-53: las celdas sin comillas se recortan (también el espacio duro); las entrecomilladas conservan sus espacios", () => {
    expect(parseCsv(' a  ; " b " ;c', ";").rows).toEqual([["a", " b ", "c"]]);
  });

  it("RF-GAS-53: una comilla en mitad de una celda sin comillas es un carácter más", () => {
    expect(parseCsv('tubo 5" pvc;1', ";").rows).toEqual([['tubo 5" pvc', "1"]]);
  });

  it("RF-GAS-53: la última línea vale con y sin salto final, y un campo vacío final se conserva", () => {
    expect(parseCsv("a;b;", ";").rows).toEqual([["a", "b", ""]]);
    expect(parseCsv('a;""', ";").rows).toEqual([["a", ""]]);
  });

  it("RF-GAS-53: filas de anchura distinta no rompen el análisis", () => {
    expect(parseCsv("a;b;c\n1\n1;2;3;4", ";").rows.map((row) => row.length)).toEqual([3, 1, 4]);
  });

  it("RF-GAS-53: límites: comilla sin cerrar, demasiadas filas, columnas o una celda enorme", () => {
    expect(codeOf(() => parseCsv('a;"sin cerrar\nb;c', ";"))).toBe("UNTERMINATED_QUOTE");
    expect(codeOf(() => parseCsv("x\n".repeat(CSV_MAX_ROWS + 1), ";"))).toBe("TOO_MANY_ROWS");
    expect(codeOf(() => parseCsv(";".repeat(CSV_MAX_COLUMNS), ";"))).toBe("TOO_MANY_COLUMNS");
    expect(codeOf(() => parseCsv("a".repeat(CSV_MAX_FIELD + 1), ";"))).toBe("FIELD_TOO_LONG");
    expect(codeOf(() => parseCsv(`"${"a".repeat(CSV_MAX_FIELD + 1)}"`, ";"))).toBe("FIELD_TOO_LONG");
    expect(codeOf(() => parseCsv("\n\n\r\n", ";"))).toBe("EMPTY");
    expect(codeOf(() => parseCsv("a".repeat(CSV_MAX_BYTES + 1), ";"))).toBe("TOO_LARGE");
  });

  it("RF-GAS-53: justo en el límite se acepta", () => {
    expect(parseCsv("x\n".repeat(CSV_MAX_ROWS), ";").rows).toHaveLength(CSV_MAX_ROWS);
    expect(parseCsv("a".repeat(CSV_MAX_FIELD), ";").rows[0]?.[0]).toHaveLength(CSV_MAX_FIELD);
    expect(parseCsv(";".repeat(CSV_MAX_COLUMNS - 1), ";").rows[0]).toHaveLength(CSV_MAX_COLUMNS);
  });

  it("RF-GAS-53: un CSV gigante (10 000 filas, cerca de 1 MB) se analiza entero y deprisa", () => {
    const line = "15/03/2024;Compra en el mercado del barrio con un concepto bastante largo;-12,34;1.000,00\n";
    const text = line.repeat(CSV_MAX_ROWS);
    const { rows } = parseCsv(text);
    expect(rows).toHaveLength(CSV_MAX_ROWS);
    expect(rows.at(-1)).toEqual(["15/03/2024", "Compra en el mercado del barrio con un concepto bastante largo", "-12,34", "1.000,00"]);
    // «Deprisa» lo mide el plazo de la prueba.
  }, 5000);

  it("RF-GAS-53: un CSV malicioso no ejecuta nada ni se sale de sus límites: son solo celdas", () => {
    const text = [
      "Fecha;Concepto;Importe",
      '01/02/2024;"=HYPERLINK(""http://example.invalid"";""pulsa"")";-1,00',
      "02/02/2024;<script>alert(1)</script>;-2,00",
      `03/02/2024;"'; DROP TABLE expenses_expense; --";-3,00`,
      "04/02/2024;__proto__;-4,00",
      "05/02/2024;@SUM(1+1)*cmd|' /C calc'!A0;-5,00",
      "06/02/2024;‮gnp.exe;-6,00",
    ].join("\n");
    const { rows } = parseCsv(text);
    const mapping = detectMapping(rows) as CsvMapping;
    const parsed = normalizeBankRows(rows, mapping);
    expect(parsed.map((row) => row.issue)).toEqual([null, null, null, null, null, null]);
    expect(parsed.map((row) => row.amountCents)).toEqual([100, 200, 300, 400, 500, 600]);
    // El texto se conserva como texto (lo escapa quien lo pinta o lo exporta), salvo los
    // caracteres de control y de dirección, que se quitan.
    expect(parsed[0]?.description).toBe('=HYPERLINK("http://example.invalid";"pulsa")');
    expect(parsed[1]?.description).toBe("<script>alert(1)</script>");
    expect(parsed[2]?.description).toBe("'; DROP TABLE expenses_expense; --");
    expect(parsed[3]?.description).toBe("__proto__");
    expect(parsed[5]?.description).toBe("gnp.exe");
    expect(Object.getPrototypeOf(parsed[3])).toBe(Object.prototype);
  });
});

describe("parseBankDate (RF-GAS-53 CA1)", () => {
  it.each([
    ["31/01/2024", "DMY", "2024-01-31"],
    ["1/2/2024", "DMY", "2024-02-01"],
    ["01-02-2024", "DMY", "2024-02-01"],
    ["01.02.2024", "DMY", "2024-02-01"],
    ["01/02/24", "DMY", "2024-02-01"],
    ["01022024", "DMY", "2024-02-01"],
    ["31/01/2024 10:15", "DMY", "2024-01-31"],
    ["2024-01-31", "YMD", "2024-01-31"],
    ["2024/1/5", "YMD", "2024-01-05"],
    ["20240131", "YMD", "2024-01-31"],
    ["2024-01-31T08:00:00Z", "YMD", "2024-01-31"],
    ["01/31/2024", "MDY", "2024-01-31"],
    ["1/5/24", "MDY", "2024-01-05"],
    ["29/02/2024", "DMY", "2024-02-29"],
  ] as const)("RF-GAS-53: «%s» como %s es %s", (text, format, expected) => {
    expect(parseBankDate(text, format)).toBe(expected);
  });

  it.each([
    ["31/02/2024", "DMY"],
    ["29/02/2023", "DMY"],
    ["31/04/2024", "DMY"],
    ["00/01/2024", "DMY"],
    ["01/13/2024", "DMY"],
    ["13/01/2024", "MDY"],
    ["2024-13-01", "YMD"],
    ["31/01/2024", "YMD"],
    ["01/02/124", "DMY"],
    ["01/02/1899", "DMY"],
    ["01/02/2101", "DMY"],
    ["", "DMY"],
    ["ayer", "DMY"],
    ["01/02", "DMY"],
    ["1/2/3/4", "DMY"],
    ["01/0x/2024", "DMY"],
    ["-1/02/2024", "DMY"],
  ] as const)("RF-GAS-53: «%s» como %s NO es una fecha (31/02 se rechaza)", (text, format) => {
    expect(parseBankDate(text, format)).toBeNull();
  });
});

describe("parseBankAmount: céntimos enteros, sin coma flotante (RF-GAS-53 CA1)", () => {
  it.each([
    ["12,34", ",", 1234],
    ["-12,34", ",", -1234],
    ["12", ",", 1200],
    ["12,5", ",", 1250],
    ["0,07", ",", 7],
    ["1.234,56", ",", 123456],
    ["1.234.567,89", ",", 123456789],
    ["1 234,56", ",", 123456],
    ["1 234,56", ",", 123456],
    ["1'234,56", ",", 123456],
    ["-1.234,56 €", ",", -123456],
    ["€ -3,00", ",", -300],
    ["12,34 EUR", ",", 1234],
    ["12,34-", ",", -1234],
    ["−12,34", ",", -1234],
    ["+12,34", ",", 1234],
    ["(12,34)", ",", -1234],
    ["12.34", ".", 1234],
    ["1,234.56", ".", 123456],
    ["-1,234.5", ".", -123450],
    ["$1,234.56", ".", 123456],
    ["0", ",", 0],
    ["-0,00", ",", 0],
    ["1.234", ",", 123400],
    ["0,29", ",", 29],
    ["1,15", ",", 115],
    ["999999,99", ",", 99999999],
  ] as const)("RF-GAS-53: «%s» con decimal «%s» son %i céntimos", (text, decimal, cents) => {
    const parsed = parseBankAmount(text, decimal);
    expect(parsed).toBe(cents);
    expect(Number.isInteger(parsed)).toBe(true);
  });

  it.each([
    ["12.34", ","],
    ["12,34", "."],
    ["12,345", ","],
    ["1.23.456,00", ","],
    ["12,3,4", ","],
    ["", ","],
    ["abc", ","],
    ["1e5", ","],
    ["0x10", ","],
    ["Infinity", ","],
    ["NaN", ","],
    ["1234567890123,00", ","],
    ["--12,00", ","],
    ["12,00,", ","],
    ["=1+1", ","],
    ["12,34".repeat(20), ","],
  ] as const)("RF-GAS-53: «%s» con decimal «%s» NO es un importe", (text, decimal) => {
    expect(parseBankAmount(text, decimal)).toBeNull();
  });

  it("RF-GAS-53: los céntimos que la coma flotante estropearía salen exactos", () => {
    // 1,15 × 100 = 114,99999… y 0,29 × 100 = 28,999999… en coma flotante.
    for (let cents = 0; cents < 2000; cents += 1) {
      const text = `${Math.trunc(cents / 100)},${String(cents % 100).padStart(2, "0")}`;
      expect(parseBankAmount(text, ",")).toBe(cents);
    }
  });
});

describe("detección del mapeo (RF-GAS-53)", () => {
  const spanish = parseCsv(
    ["Fecha;Fecha valor;Concepto;Importe;Saldo", "05/03/2024;05/03/2024;Mercado del barrio;-45,10;1.200,00", "14/03/2024;15/03/2024;Nómina;1.500,00;2.700,00", "20/03/2024;20/03/2024;Farmacia;-8,95;2.691,05"].join("\n"),
  ).rows;

  it("RF-GAS-53: por cabeceras: fecha de operación, concepto, importe (no el saldo), d/m/a, coma, negativos = gasto", () => {
    expect(detectMapping(spanish)).toEqual({ firstDataRow: 1, dateColumn: 0, amountColumn: 3, descriptionColumn: 2, dateFormat: "DMY", decimal: ",", expenseSign: "negative" });
  });

  it("RF-GAS-53: cabeceras en inglés, fecha ISO y punto decimal; sin negativos, los positivos son gastos", () => {
    const rows = parseCsv("Date,Description,Amount\n2024-03-05,Corner shop,45.10\n2024-03-20,Chemist,8.95\n").rows;
    expect(detectMapping(rows)).toEqual({ firstDataRow: 1, dateColumn: 0, amountColumn: 2, descriptionColumn: 1, dateFormat: "YMD", decimal: ".", expenseSign: "positive" });
  });

  it("RF-GAS-53: un preámbulo antes de la cabecera se salta", () => {
    const rows = parseCsv(["Extracto de cuenta inventada", "Titular;Persona de prueba", "", "FECHA OPERACIÓN;CONCEPTO;IMPORTE (EUR)", "05/03/2024;Mercado;-45,10"].join("\n"), ";").rows;
    expect(detectMapping(rows)).toMatchObject({ firstDataRow: 3, dateColumn: 0, descriptionColumn: 1, amountColumn: 2 });
  });

  it("RF-GAS-53: sin cabecera se deduce del contenido de las columnas", () => {
    const rows = parseCsv("05/03/2024;Mercado del barrio;-45,10\n20/03/2024;Farmacia de guardia;-8,95\n25/03/2024;Librería;-19,00\n", ";").rows;
    expect(detectMapping(rows)).toEqual({ firstDataRow: 0, dateColumn: 0, amountColumn: 2, descriptionColumn: 1, dateFormat: "DMY", decimal: ",", expenseSign: "negative" });
  });

  it("RF-GAS-53: si no se reconoce, no se inventa un mapeo", () => {
    expect(detectMapping(parseCsv("uno;dos;tres\ncuatro;cinco;seis", ";").rows)).toBeNull();
    expect(detectMapping([["solo"]])).toBeNull();
  });

  it("RF-GAS-53: formato de fecha y decimal por los datos", () => {
    expect(detectDateFormat(["01/02/2024", "13/02/2024"])).toBe("DMY");
    expect(detectDateFormat(["01/02/2024", "02/13/2024"])).toBe("MDY");
    expect(detectDateFormat(["2024-02-01"])).toBe("YMD");
    expect(detectDateFormat(["01/02/2024"])).toBe("DMY");
    expect(detectDecimal(["1.234", "12,50"])).toBe(",");
    expect(detectDecimal(["1,234", "12.50"])).toBe(".");
    expect(detectDecimal(["12", "7"])).toBe(",");
  });

  it("RF-GAS-53: un mapeo recordado solo vale si encaja con el fichero", () => {
    const mapping = detectMapping(spanish) as CsvMapping;
    expect(mappingFits(mapping, spanish)).toBe(true);
    expect(mappingFits({ ...mapping, amountColumn: 9 }, spanish)).toBe(false);
    expect(mappingFits({ ...mapping, amountColumn: mapping.dateColumn }, spanish)).toBe(false);
    expect(mappingFits({ ...mapping, firstDataRow: 99 }, spanish)).toBe(false);
    expect(mappingFits({ ...mapping, dateFormat: "XYZ" as "DMY" }, spanish)).toBe(false);
    expect(mappingFits({ ...mapping, dateColumn: 1.5 }, spanish)).toBe(false);
  });

  it("RF-GAS-53: las filas inválidas se informan con su motivo, sin abortar", () => {
    const rows = parseCsv(
      [
        "Fecha;Concepto;Importe",
        "05/03/2024;Mercado;-45,10",
        "31/02/2024;Fecha imposible;-1,00",
        "06/03/2024;Importe raro;doce",
        "07/03/2024;Nómina;1.500,00",
        "08/03/2024;;-3,00",
        "09/03/2024;Cero;0,00",
        "10/03/2024;Desorbitado;-1.000.000,00",
        "11/03/2030;Futuro;-2,00",
        "12/03/2024",
      ].join("\n"),
    ).rows;
    const parsed = normalizeBankRows(rows, detectMapping(rows) as CsvMapping, "2024-12-31");
    expect(parsed.map((row) => [row.line, row.issue])).toEqual([
      [2, null],
      [3, "INVALID_DATE"],
      [4, "INVALID_AMOUNT"],
      [5, "NOT_EXPENSE"],
      [6, "EMPTY_DESCRIPTION"],
      [7, "NOT_EXPENSE"],
      [8, "AMOUNT_TOO_LARGE"],
      [9, "FUTURE_DATE"],
      [10, "INVALID_AMOUNT"],
    ]);
    expect(parsed[0]).toEqual({ line: 2, date: "2024-03-05", amountCents: 4510, description: "Mercado", issue: null });
  });

  it("RF-GAS-53: con «los positivos son gastos» se invierte el criterio", () => {
    const rows = [
      ["05/03/2024", "Mercado", "45,10"],
      ["06/03/2024", "Devolución", "-5,00"],
    ];
    const parsed = normalizeBankRows(rows, { firstDataRow: 0, dateColumn: 0, descriptionColumn: 1, amountColumn: 2, dateFormat: "DMY", decimal: ",", expenseSign: "positive" });
    expect(parsed.map((row) => [row.amountCents, row.issue])).toEqual([
      [4510, null],
      [null, "NOT_EXPENSE"],
    ]);
  });

  it("RF-GAS-53: el concepto se limpia (control → espacio), se recorta a 200 caracteres y conserva sus espacios internos", () => {
    expect(cleanBankDescription("  COMPRA\t TARJ.   *1234 \n MERCADO  ")).toBe("COMPRA  TARJ.   *1234   MERCADO");
    expect(Array.from(cleanBankDescription("ñ".repeat(500)))).toHaveLength(200);
    expect(cleanBankDescription("\u0000\u0007​‮")).toBe("");
  });
});

describe("importFingerprintSources (RF-GAS-53 CA2 y CA3)", () => {
  const row = { date: "2024-03-05", amountCents: 4510, description: "  Mercado del Barrio " };

  it("RF-GAS-53: ámbito, fecha, céntimos y descripción recortada y en minúsculas", () => {
    expect(importFingerprintSources("hogar1", [row])).toEqual(["hogar1|2024-03-05|4510|mercado del barrio"]);
  });

  it("RF-GAS-53: dos movimientos idénticos del mismo lote no colapsan: el segundo lleva |1, el tercero |2", () => {
    const other = { date: "2024-03-06", amountCents: 100, description: "Pan" };
    expect(importFingerprintSources("h", [row, other, row, row])).toEqual(["h|2024-03-05|4510|mercado del barrio", "h|2024-03-06|100|pan", "h|2024-03-05|4510|mercado del barrio|1", "h|2024-03-05|4510|mercado del barrio|2"]);
  });

  it("RF-GAS-53 CA4: la huella de un concepto con espacios dobles es la de killbill (recortado y en minúsculas, sin colapsar)", () => {
    // Fórmula de killbill (`src/app/api/expenses/import/route.ts`), reescrita aquí como oráculo:
    // `${userId}|${dateISO}|${amountCents}|${description.trim().toLowerCase()}`, con el concepto
    // de la celda solo recortado (`src/lib/bank-csv.ts`).
    const cell = "  COMPRA  TARJETA   MERCADONA ";
    const killbill = `usuario1|2026-07-09|2492|${cell.trim().toLowerCase()}`;
    const fogarr = importFingerprintSources("usuario1", [{ date: "2026-07-09", amountCents: 2492, description: cleanBankDescription(cell).trim() }]);
    expect(fogarr).toEqual([killbill]);
  });

  it("RF-GAS-53: reimportar el mismo lote da las mismas huellas, y otro ámbito, otras", () => {
    const batch = [row, row, { ...row, amountCents: 4511 }];
    expect(importFingerprintSources("h", batch)).toEqual(importFingerprintSources("h", batch));
    expect(importFingerprintSources("otro", batch)).not.toEqual(importFingerprintSources("h", batch));
  });
});

describe("repeatedBankRowLines (RF-GAS-53 CA3 y CA4)", () => {
  const base = { issue: null, date: "2024-03-05", amountCents: 4510 } as const;

  it("RF-GAS-53 CA4: marca todas las filas idénticas según la huella (concepto recortado y sin mayúsculas), y solo ésas", () => {
    const rows: BankRow[] = [
      { ...base, line: 2, description: "Mercado del Barrio" },
      { ...base, line: 3, description: "  MERCADO DEL BARRIO " },
      { ...base, line: 4, description: "Mercado  del Barrio" },
      { ...base, line: 5, description: "Mercado del Barrio", amountCents: 4511 },
      { ...base, line: 6, description: "Mercado del Barrio", date: "2024-03-06" },
      { ...base, line: 7, description: "Pan" },
      { ...base, line: 8, description: "pan" },
    ];
    expect([...repeatedBankRowLines(rows)].sort((a, b) => a - b)).toEqual([2, 3, 7, 8]);
  });

  it("RF-GAS-53 CA4: las filas que no se pueden importar no cuentan", () => {
    const rows: BankRow[] = [
      { ...base, line: 2, description: "Pan" },
      { ...base, line: 3, description: "Pan", issue: "FUTURE_DATE" },
      { line: 4, issue: "INVALID_AMOUNT", date: "2024-03-05", amountCents: null, description: "Pan" },
    ];
    expect(repeatedBankRowLines(rows).size).toBe(0);
  });

  it("RF-GAS-53 CA4: coincide con las filas que llevan |n en la huella y con su primera", () => {
    const rows: BankRow[] = [
      { ...base, line: 2, description: "Café" },
      { ...base, line: 3, description: "Pan" },
      { ...base, line: 4, description: "café" },
    ];
    const sources = importFingerprintSources("h", rows.map((row) => ({ date: row.date as string, amountCents: row.amountCents as number, description: row.description })));
    expect(sources[2]).toMatch(/\|1$/);
    expect([...repeatedBankRowLines(rows)].sort((a, b) => a - b)).toEqual([2, 4]);
  });
});
