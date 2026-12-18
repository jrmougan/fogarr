import { describe, expect, it } from "vitest";
import { amountFollowingLines, assignLines, blankLine, followsLinesAtStart, itemizesAfterAssigning, proposedAmountFromScan, receiptSubmission, formatSignedAmount, keepAssignees, lineDraftOf, lineToInput, parseQuantityInput, parseSignedAmount, summarizeDraft, toggleAssignee, withLineField } from "./receipt-draft";
import { MAX_AMOUNT_CENTS } from "./splits";

const draft = (overrides: Partial<ReturnType<typeof blankLine>> = {}) => ({ ...blankLine("k1"), description: "LECHE", quantity: "1", unitPrice: "1,20", total: "1,20", ...overrides });

describe("RF-GAS-25: desglose editable", () => {
  it("al cambiar cantidad o precio, total = cantidad × precio redondeado al céntimo (CA1)", () => {
    expect(withLineField(draft(), "quantity", "6").total).toBe("7,20");
    expect(withLineField(draft({ quantity: "0,345" }), "unitPrice", "12,99").total).toBe("4,48");
    expect(withLineField(draft(), "unitPrice", "-0,50").total).toBe("-0,50");
    expect(withLineField(draft(), "quantity", "2", ".").total).toBe("2.40");
  });

  it("un total leído que no cuadra se respeta mientras no se toque la línea (CA1)", () => {
    const read = lineDraftOf({ description: "OFERTA 3x2", quantity: "3", unitPriceCents: 100, totalCents: 200 }, "k1");
    expect(read).toMatchObject({ quantity: "3", unitPrice: "1,00", total: "2,00" });
    expect(withLineField(read, "description", "OFERTA").total).toBe("2,00");
    expect(lineToInput(read)).toMatchObject({ quantity: "3", unitPriceCents: 100, totalCents: 200 });
    // Mientras lo tecleado no se entiende, el total no se toca.
    expect(withLineField(read, "quantity", "tres").total).toBe("2,00");
    expect(withLineField(read, "unitPrice", "").total).toBe("2,00");
  });

  it("se admiten líneas de importe negativo tecleadas: «+ Descuento» nace con el signo puesto", () => {
    const discount = withLineField(blankLine("k2", { discount: true, description: "Descuento" }), "total", "-1,20");
    expect(lineToInput(discount)).toEqual({ description: "Descuento", quantity: "1", unitPriceCents: -120, totalCents: -120, assigneeMemberIds: [] });
    expect(parseSignedAmount("−1,20")).toBe(-120);
    expect(formatSignedAmount(-120)).toBe("-1,20");
    expect(formatSignedAmount(-5, ".")).toBe("-0.05");
    expect(parseSignedAmount("1.000.000,00")).toBeNull();
  });

  it("una fila a medias no es válida y se señala; el resto sigue sumando", () => {
    const lines = [draft(), blankLine("k2"), draft({ key: "k3", total: "abc" }), draft({ key: "k4", quantity: "0" })];
    const summary = summarizeDraft(lines);
    expect(summary.inputs).toBeNull();
    expect(summary.invalidKeys).toEqual(["k2", "k3", "k4"]);
    expect(summary.linesTotalCents).toBe(120);
    const valid = summarizeDraft([draft(), draft({ key: "k2", total: "-0,20", unitPrice: "", assignees: ["m1"] })]);
    expect(valid.inputs).toEqual([
      { description: "LECHE", quantity: "1", unitPriceCents: 120, totalCents: 120, assigneeMemberIds: [] },
      { description: "LECHE", quantity: "1", unitPriceCents: -20, totalCents: -20, assigneeMemberIds: ["m1"] },
    ]);
    expect(valid.linesTotalCents).toBe(100);
    expect(valid.itemized).toEqual([{ totalCents: 120, assigneeMemberIds: [] }, { totalCents: -20, assigneeMemberIds: ["m1"] }]);
  });

  it("la cantidad se teclea con coma o punto; vacía vale 1", () => {
    expect(parseQuantityInput("0,345")).toBe("0.345");
    expect(parseQuantityInput("2.50")).toBe("2.5");
    expect(parseQuantityInput(" ")).toBe("1");
    expect(parseQuantityInput("0")).toBeNull();
    expect(parseQuantityInput("1,2345")).toBeNull();
  });

  it("más de 300 líneas no se pueden enviar", () => {
    const many = Array.from({ length: 301 }, (_, index) => draft({ key: `k${index}` }));
    expect(summarizeDraft(many).inputs).toBeNull();
    expect(summarizeDraft(many.slice(0, 300)).inputs).toHaveLength(300);
  });
});

describe("RF-GAS-26 (CA5): asignación de líneas a personas", () => {
  const lines = [draft(), draft({ key: "k2" }), draft({ key: "k3", assignees: ["m1", "m2"] })];

  it("tocar a una persona la asigna o la quita; sin nadie, la línea es común", () => {
    const once = toggleAssignee(lines, "k1", "m2");
    expect(once.map((line) => line.assignees)).toEqual([["m2"], [], ["m1", "m2"]]);
    expect(toggleAssignee(once, "k1", "m2").map((line) => line.assignees)).toEqual([[], [], ["m1", "m2"]]);
  });

  it("selección múltiple: «Solo yo», «Todos» y «Asignar a…» cambian de una vez las filas elegidas", () => {
    expect(assignLines(lines, ["k1", "k3"], ["m1"]).map((line) => line.assignees)).toEqual([["m1"], [], ["m1"]]);
    expect(assignLines(lines, ["k3"], []).map((line) => line.assignees)).toEqual([[], [], []]);
  });

  it("RF-GAS-26 CA7: asignar alguna línea a alguien pasa el reparto a «Por líneas»; todo «Común» no cambia nada", () => {
    for (const strategy of ["EQUAL", "CUSTOM", "PERCENT", "SHARES", "EXCLUSIVE"] as const) expect(itemizesAfterAssigning(strategy, lines)).toBe(true);
    expect(itemizesAfterAssigning("ITEMIZED", lines)).toBe(false);
    expect(itemizesAfterAssigning("EQUAL", assignLines(lines, ["k3"], []))).toBe(false);
    expect(itemizesAfterAssigning("EQUAL", [])).toBe(false);
  });

  it("quien deja de participar en el gasto sale de las líneas (CA4: nunca se asigna a quien no participa)", () => {
    expect(keepAssignees(lines, ["m1"]).map((line) => line.assignees)).toEqual([[], [], ["m1"]]);
  });
});

describe("RF-GAS-32: lo que se envía del ticket es igual en el alta y en la edición", () => {
  const lines = [{ description: "LECHE", quantity: "1", unitPriceCents: 120, totalCents: 120, assigneeMemberIds: ["m2"] }];

  it("en un alta va la imagen ya subida, la lectura usada y las líneas que haya; sin nada, `null`", () => {
    expect(receiptSubmission({ editing: false, attachmentId: "a1", initialAttachmentId: null, scanId: "s1", lines, dirty: true })).toEqual({ attachmentId: "a1", scanId: "s1", lines });
    expect(receiptSubmission({ editing: false, attachmentId: null, initialAttachmentId: null, scanId: null, lines: [], dirty: true })).toBeNull();
    // Las líneas son copias: tocar el borrador después no cambia lo encolado.
    const sent = receiptSubmission({ editing: false, attachmentId: null, initialAttachmentId: null, scanId: null, lines, dirty: true });
    expect(sent?.lines?.[0]).not.toBe(lines[0]);
    expect(sent?.lines?.[0]?.assigneeMemberIds).not.toBe(lines[0]?.assigneeMemberIds);
  });

  it("en una edición solo va lo que cambió: la imagen nueva o `null` para quitarla, y el desglose vacío lo elimina (RF-GAS-25 CA3, RF-GAS-32 CA1)", () => {
    expect(receiptSubmission({ editing: true, attachmentId: "a1", initialAttachmentId: "a1", scanId: null, lines, dirty: false })).toBeNull();
    expect(receiptSubmission({ editing: true, attachmentId: "a2", initialAttachmentId: "a1", scanId: null, lines, dirty: false })).toEqual({ attachmentId: "a2" });
    expect(receiptSubmission({ editing: true, attachmentId: null, initialAttachmentId: "a1", scanId: null, lines, dirty: false })).toEqual({ attachmentId: null });
    expect(receiptSubmission({ editing: true, attachmentId: "a1", initialAttachmentId: "a1", scanId: null, lines: [], dirty: true })).toEqual({ lines: [] });
  });
});

describe("importe propuesto por la lectura del ticket", () => {
  const line = (totalCents: number) => ({ description: "X", quantity: "1", unitPriceCents: totalCents, totalCents });

  it("RF-GAS-25 CA2, RF-GAS-27: el total impreso manda; con diferencia, el importe no sigue a las líneas (la diferencia se prorratea)", () => {
    expect(proposedAmountFromScan({ totalCents: 2420, linesTotalCents: 2540, lines: [line(2540)] })).toEqual({ amountCents: 2420, followLines: false });
    expect(proposedAmountFromScan({ totalCents: 3600, linesTotalCents: 4000, lines: [line(1000), line(3000)] })).toEqual({ amountCents: 3600, followLines: false });
  });

  it("RF-GAS-25 CA2: sin total impreso, la suma de líneas, y el importe la sigue mientras no se teclee otro", () => {
    expect(proposedAmountFromScan({ totalCents: 0, linesTotalCents: 1425, lines: [line(1545), line(-120)] })).toEqual({ amountCents: 1425, followLines: true });
    // Total impreso igual a la suma: también la sigue.
    expect(proposedAmountFromScan({ totalCents: 1425, linesTotalCents: 1425, lines: [line(1425)] })).toEqual({ amountCents: 1425, followLines: true });
  });

  it("RF-GAS-25 CA2: una lectura sin importe admisible no propone importe", () => {
    expect(proposedAmountFromScan({ totalCents: 0, linesTotalCents: 0, lines: [] })).toEqual({ amountCents: null, followLines: false });
    expect(proposedAmountFromScan({ totalCents: 0, linesTotalCents: -300, lines: [line(-300)] })).toEqual({ amountCents: null, followLines: true });
    expect(proposedAmountFromScan({ totalCents: MAX_AMOUNT_CENTS + 1, linesTotalCents: 100, lines: [line(100)] }).amountCents).toBeNull();
  });

  it("RF-GAS-25 CA2: un gasto guardado sigue a sus líneas al abrirlo solo si su importe es su suma; un alta, siempre", () => {
    expect(followsLinesAtStart(undefined)).toBe(true);
    expect(followsLinesAtStart({ amountCents: 1000, receiptLines: [] })).toBe(false);
    expect(followsLinesAtStart({ amountCents: 1000, receiptLines: [{ totalCents: 600 }, { totalCents: 400 }] })).toBe(true);
    expect(followsLinesAtStart({ amountCents: 1100, receiptLines: [{ totalCents: 600 }, { totalCents: 400 }] })).toBe(false);
  });

  it("RF-GAS-25 CA2: mientras se sigue, el importe es la suma de líneas solo si el desglose ha cambiado y la suma es admisible", () => {
    expect(amountFollowingLines({ follow: true, dirty: true, lineCount: 2, linesTotalCents: 950 })).toBe(950);
    expect(amountFollowingLines({ follow: false, dirty: true, lineCount: 2, linesTotalCents: 950 })).toBeNull();
    expect(amountFollowingLines({ follow: true, dirty: false, lineCount: 2, linesTotalCents: 950 })).toBeNull();
    expect(amountFollowingLines({ follow: true, dirty: true, lineCount: 0, linesTotalCents: 0 })).toBeNull();
    expect(amountFollowingLines({ follow: true, dirty: true, lineCount: 1, linesTotalCents: -50 })).toBeNull();
  });
});
