import { describe, expect, it } from "vitest";
import { detectMapping, normalizeBankRows, parseCsv, type CsvMapping } from "./bank-csv";
import { EMPTY_PURCHASE } from "./purchase";
import { centsToCsv, CSV_BOM, csvCell, csvLine, exportExpenseLine, exportHeader, exportSettlementLine, neutralizeFormula, shareColumns, type ExportLayout } from "./csv-export";

describe("neutralizeFormula y csvCell (RF-GAS-54 CA3)", () => {
  it.each([
    ["=1+1", "'=1+1"],
    ["+34600000000", "'+34600000000"],
    ["-12", "'-12"],
    ["@SUM(A1)", "'@SUM(A1)"],
    ["\tTAB", "'\tTAB"],
    ["\rCR", "'\rCR"],
    ["\nLF", "'\nLF"],
    ['=HYPERLINK("http://example.invalid";"x")', `'=HYPERLINK("http://example.invalid";"x")`],
    ["=cmd|' /C calc'!A0", "'=cmd|' /C calc'!A0"],
  ])("RF-GAS-54: «%s» lleva un apóstrofo delante", (value, expected) => {
    expect(neutralizeFormula(value)).toBe(expected);
  });

  it.each(["Mercado", "a=b", "3-2", "correo@example.invalid", "'ya con apóstrofo", "", " = con espacio delante", "12.34"])("RF-GAS-54: «%s» no se toca", (value) => {
    expect(neutralizeFormula(value)).toBe(value);
  });

  it("RF-GAS-54: comillas según RFC 4180: se doblan y el campo va entre comillas", () => {
    expect(csvCell('dice "hola"')).toBe('"dice ""hola"""');
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell("a;b")).toBe('"a;b"');
    expect(csvCell("dos\nlíneas")).toBe('"dos\nlíneas"');
    expect(csvCell("con\rretorno")).toBe('"con\rretorno"');
    expect(csvCell(" espacios ")).toBe('" espacios "');
    expect(csvCell("simple")).toBe("simple");
    expect(csvCell("")).toBe("");
  });

  it("RF-GAS-54: una fórmula con comillas y separadores queda neutralizada Y entrecomillada", () => {
    expect(csvCell('=HYPERLINK("http://example.invalid","x")')).toBe(`"'=HYPERLINK(""http://example.invalid"",""x"")"`);
    expect(csvCell("\t=1+1")).toBe(`"'\t=1+1"`);
  });

  it("RF-GAS-54: una línea acaba en CRLF y separa con comas", () => {
    expect(csvLine(["a", "b,c", ""])).toBe('a,"b,c",\r\n');
  });

  it("RF-GAS-54: céntimos a texto con punto, sin coma flotante", () => {
    expect([0, 5, 50, 100, 1234, 99999999, 115, 29].map(centsToCsv)).toEqual(["0.00", "0.05", "0.50", "1.00", "12.34", "999999.99", "1.15", "0.29"]);
    expect(centsToCsv(-1234)).toBe("-12.34");
    expect(() => centsToCsv(1.5)).toThrow(RangeError);
  });
});

describe("filas de la exportación (RF-GAS-54 CA1)", () => {
  const members = [
    { id: "m1", displayName: "Ana" },
    { id: "m2", displayName: "Luis" },
    { id: "m3", displayName: "Ana" },
    { id: "m4", displayName: "=Evil\nName" },
  ];
  const layout: ExportLayout = { viewerMemberId: "m2", shares: shareColumns(members), includeKind: false };

  it("RF-GAS-54: una columna parte_<miembro> por participante; los nombres repetidos se numeran y los saltos de línea se quitan", () => {
    expect(layout.shares.map((share) => share.column)).toEqual(["parte_Ana", "parte_Luis", "parte_Ana_2", "parte_=Evil Name"]);
  });

  it("RF-GAS-54: cabecera con las siete columnas de paridad, etiquetas y las partes", () => {
    expect(exportHeader(layout)).toBe("fecha,descripcion,importe,categoria,pagado_por,mi_parte,notas,etiquetas,parte_Ana,parte_Luis,parte_Ana_2,parte_=Evil Name,comercio,direccion_comercio,nif_comercio,numero_ticket,hora_compra\r\n");
    expect(exportHeader({ ...layout, shares: [], includeKind: true })).toBe("fecha,descripcion,importe,categoria,pagado_por,mi_parte,notas,etiquetas,tipo,comercio,direccion_comercio,nif_comercio,numero_ticket,hora_compra\r\n");
  });

  it("RF-GAS-54: fila de un gasto: mi_parte es la de quien exporta y quien no participa queda vacío", () => {
    const line = exportExpenseLine(
      { date: "2024-03-05", description: "Mercado, fruta", amountCents: 1000, category: "Compra", paidBy: "Ana", notes: null, tags: ["casa", "semanal"], splits: [{ memberId: "m1", amountCents: 600 }, { memberId: "m2", amountCents: 400 }], purchase: EMPTY_PURCHASE },
      layout,
    );
    expect(line).toBe('2024-03-05,"Mercado, fruta",10.00,Compra,Ana,4.00,,"casa, semanal",6.00,4.00,,,,,,,\r\n');
  });

  it("RF-GAS-54 / RF-GAS-55 CA1: sin parte de quien exporta, mi_parte es 0.00", () => {
    const line = exportExpenseLine({ date: "2024-03-05", description: "Regalo", amountCents: 500, category: "Otros", paidBy: "Ana", notes: "sorpresa", tags: [], splits: [{ memberId: "m1", amountCents: 500 }], purchase: EMPTY_PURCHASE }, layout);
    expect(line).toBe("2024-03-05,Regalo,5.00,Otros,Ana,0.00,sorpresa,,5.00,,,,,,,,\r\n");
  });

  it("RF-GAS-54: todo texto escrito por un usuario pasa por la protección contra fórmulas", () => {
    const line = exportExpenseLine(
      { date: "2024-03-05", description: "=1+1", amountCents: 100, category: "@cat", paidBy: "+Ana", notes: "-nota", tags: ["=tag"], splits: [], purchase: { ...EMPTY_PURCHASE, merchantName: "=1+1", receiptNumber: "-42", purchaseTime: "18:42" } },
      { viewerMemberId: "m1", shares: [], includeKind: true },
    );
    expect(line).toBe("2024-03-05,'=1+1,1.00,'@cat,'+Ana,0.00,'-nota,'=tag,gasto,'=1+1,,,'-42,18:42\r\n");
  });

  it("RF-GAS-54 CA4: fila de un pago, con la columna tipo", () => {
    const withKind = { ...layout, includeKind: true };
    expect(exportSettlementLine({ date: "2024-03-06", description: "Pago de Luis a Ana", amountCents: 2500, category: "Liquidación", paidBy: "Luis", notes: null }, withKind)).toBe(
      "2024-03-06,Pago de Luis a Ana,25.00,Liquidación,Luis,,,,,,,,liquidacion,,,,,\r\n",
    );
  });

  it("RF-GAS-54: la marca BOM es U+FEFF", () => {
    expect(CSV_BOM.charCodeAt(0)).toBe(0xfeff);
    expect(CSV_BOM).toHaveLength(1);
  });

  it("RF-GAS-54: lo exportado se puede volver a analizar con el analizador de la importación", () => {
    const rows = [
      { date: "2024-03-05", description: 'Cena "especial", con; todo\ny más', amountCents: 4510, category: "Ocio", paidBy: "Ana", notes: "línea 1\r\nlínea 2", tags: ["a,b"], splits: [{ memberId: "m1", amountCents: 4510 }], purchase: EMPTY_PURCHASE },
      { date: "2024-03-06", description: "=SUM(A1:A9)", amountCents: 100, category: "Otros", paidBy: "Luis", notes: null, tags: [], splits: [{ memberId: "m2", amountCents: 100 }], purchase: EMPTY_PURCHASE },
    ];
    const csv = CSV_BOM + exportHeader(layout) + rows.map((row) => exportExpenseLine(row, layout)).join("");
    const parsed = parseCsv(csv.slice(1));
    expect(parsed.delimiter).toBe(",");
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows[1]?.slice(0, 8)).toEqual(["2024-03-05", 'Cena "especial", con; todo\ny más', "45.10", "Ocio", "Ana", "0.00", "línea 1\r\nlínea 2", "a,b"]);
    // La fórmula vuelve como texto, con su apóstrofo.
    expect(parsed.rows[2]?.[1]).toBe("'=SUM(A1:A9)");
    const mapping = detectMapping(parsed.rows) as CsvMapping;
    expect(mapping).toMatchObject({ firstDataRow: 1, dateColumn: 0, descriptionColumn: 1, amountColumn: 2, dateFormat: "YMD", decimal: ".", expenseSign: "positive" });
    expect(normalizeBankRows(parsed.rows, mapping).map((row) => [row.date, row.amountCents, row.issue])).toEqual([
      ["2024-03-05", 4510, null],
      ["2024-03-06", 100, null],
    ]);
  });
});
