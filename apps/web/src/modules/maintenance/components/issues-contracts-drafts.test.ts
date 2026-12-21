import { describe, expect, it } from "vitest";
import { CONTRACT_ICONS } from "@fogarr/module-maintenance/domain/contracts";
import { ICON_NAMES } from "@/ui";
import { groupContracts } from "../pages/contract-list-page";
import { groupIssues } from "../pages/issue-list-page";
import { parseContractSearch, parseIssueSearch, parsePresetSearch, parseReportSearch } from "../pages/search";
import { bill, contract, issue } from "../testing/fixtures";
import { billCreateInput, billDraftError, billToDraft, billUpdateInput, consumptionUnitFor, contractCreateInput, contractDraftError, contractToDraft, contractUpdateInput, newBillDraft, newContractDraft, OTHER_HOLDER } from "./contract-draft";
import { consumptionYears } from "./contract-years";
import { toCsv } from "./csv";
import { interventionCreateInput, newInterventionDraft } from "./intervention-draft";
import { issueCreateInput, issueDraftError, issueToDraft, issueUpdateInput, newIssueDraft } from "./issue-draft";
import { centsText, parseCents, parseThousandths, thousandthsText } from "./numbers";
import { axisMax } from "./year-chart";

const MADRID = { timeZone: "Europe/Madrid", manage: true, withCosts: true };

describe("números", () => {
  it("RF-MAN-47 (consumo): hasta tres decimales, en milésimas enteras y sin coma flotante", () => {
    expect(parseThousandths("245,5")).toBe(245_500);
    expect(parseThousandths("0.007")).toBe(7);
    // 1,005 × 1000 en coma flotante es 1004,999…
    expect(parseThousandths("1,005")).toBe(1_005);
    for (const wrong of ["", "1,2345", "-1", "1.234,5", "abc", "9999999999"]) expect(parseThousandths(wrong), wrong).toBeNull();
    expect(thousandthsText(4_600, ",")).toBe("4,6");
    expect(thousandthsText(4_000, ",")).toBe("4");
  });

  it("RF-MAN-46 (sin renovación): la duración y el preaviso, que no están en pantalla, no estorban", () => {
    const draft = { ...newContractDraft(), name: "Agua", termMonths: "", noticeDays: "900" };
    expect(contractDraftError({ ...draft, renewalDate: "2027-05-01" })).toBe("termMonths");
    expect(contractDraftError(draft)).toBeNull();
    expect(contractCreateInput(draft, true)).toMatchObject({ renewalDate: null, termMonths: 12, noticeDays: 0 });
  });

  it("RF-MAN-46 (importe): vuelve al formulario tal como se tecleó, y uno negativo no vale", () => {
    expect(parseCents(centsText(123_405, ","))).toBe(123_405);
    expect(parseCents("-5")).toBeNull();
    expect(parseCents("cinco")).toBeNull();
  });
});

describe("incidencias: del borrador a la API", () => {
  it("RF-MAN-33: con título y gravedad basta; no se envía nada que no se haya rellenado", () => {
    expect(issueCreateInput("id1", { ...newIssueDraft({ propertyId: "p1" }), title: " Gotea " }, MADRID)).toEqual({ id: "id1", title: "Gotea", severity: "NORMAL", propertyId: "p1" });
    expect(issueDraftError({ ...newIssueDraft(), title: "  " })).toBe("title");
  });

  it("RF-MAN-35: la cita se guarda como instante, en la zona del hogar, y necesita día y hora", () => {
    const draft = { ...newIssueDraft(), title: "Gotea", appointment: { date: "2026-07-01", time: "09:30" } };
    expect(issueCreateInput("id1", draft, MADRID).appointmentAt).toBe("2026-07-01T07:30:00.000Z");
    expect(issueDraftError({ ...draft, appointment: { date: "2026-07-01", time: "" } })).toBe("appointment");
    expect(issueToDraft(issue({ appointmentAt: "2026-07-01T07:30:00.000Z" }), { timeZone: "Europe/Madrid", decimal: "," }).appointment).toEqual(draft.appointment);
  });

  it("RF-MAN-34 (quien la abrió): sin permiso para gestionarla no envía responsable, contacto, cita ni presupuesto", () => {
    const original = issueToDraft(issue(), { timeZone: "Europe/Madrid", decimal: "," });
    const draft = { ...original, title: "Gotea mucho", assignedToMemberId: "m2", contactId: "c1", estimateText: "50" };
    expect(issueUpdateInput(draft, original, { ...MADRID, manage: false })).toEqual({ title: "Gotea mucho" });
    expect(issueUpdateInput(draft, original, { ...MADRID, withCosts: false })).toEqual({ title: "Gotea mucho", assignedToMemberId: "m2", contactId: "c1" });
    expect(issueUpdateInput({ ...original, estimateText: "50" }, original, MADRID)).toEqual({ estimatedCostCents: 5_000 });
  });

  it("RF-MAN-36 (visita): el trabajo de una incidencia hereda su vivienda y su elemento, no los envía", () => {
    const input = interventionCreateInput({ ...newInterventionDraft("2026-12-01", "m1", { propertyId: "p1" }), title: "Visita", assetId: "a1" }, undefined, "s1");
    expect(input).toMatchObject({ issueId: "s1", title: "Visita" });
    expect(input).not.toHaveProperty("propertyId");
    expect(input).not.toHaveProperty("assetId");
  });

  it("RF-MAN-34 (orden): por gravedad, de más a menos; las cerradas al final y una gravedad nueva no se pierde", () => {
    const items = [issue({ id: "1", severity: "LOW" }), issue({ id: "2", severity: "URGENT", status: "RESOLVED" }), issue({ id: "3", severity: "URGENT" }), issue({ id: "4", severity: "EXTREME" })];
    expect(groupIssues(items).map(({ group, items: rows }) => [group, rows.map((row) => row.id)])).toEqual([["URGENT", ["3"]], ["LOW", ["1"]], ["other", ["4"]], ["closed", ["2"]]]);
  });
});

describe("contratos y recibos: del borrador a la API", () => {
  it("RF-MAN-45 (c): solo se envían los campos del tipo elegido, con la potencia en vatios y el CUPS sin espacios", () => {
    const draft = { ...newContractDraft({ propertyId: "p1" }), name: "Luz", details: { cups: "es 0021 0000 0000 0001 aa", contractedPowerW: "4,6", tariff: "", insuredBuildingCents: "100000", insuredContentsCents: "", assistancePhone: "" } };
    expect(contractDraftError(draft)).toBeNull();
    expect(contractCreateInput(draft, true).details).toEqual({ cups: "ES0021000000000001AA", contractedPowerW: 4_600 });
    expect(contractDraftError({ ...draft, details: { ...draft.details, cups: "ES123" } })).toBe("cups");
    expect(contractDraftError({ ...draft, details: { ...draft.details, contractedPowerW: "mucha" } })).toBe("contractedPowerW");
    // El CUPS mal escrito no estorba si el tipo ya no lo lleva.
    const insurance = { ...draft, kind: "HOME_INSURANCE" as const, details: { ...draft.details, cups: "ES123" } };
    expect(contractDraftError(insurance)).toBeNull();
    expect(contractCreateInput(insurance, true).details).toEqual({ insuredBuildingCents: 10_000_000 });
  });

  it("RF-MAN-45 (b): el titular es un miembro o un nombre; al cambiar, el otro se quita", () => {
    const original = contractToDraft(contract({ holderMemberId: "m1" }), ",");
    const other = { ...original, holder: OTHER_HOLDER, holderName: "Casera" };
    expect(contractUpdateInput(other, original, true)).toEqual({ holderMemberId: null, holderName: "Casera" });
    expect(contractDraftError({ ...other, holderName: " " })).toBe("holderName");
    expect(contractUpdateInput(original, original, true)).toEqual({});
  });

  it("RF-MAN-46 (importe): sin permiso para ver importes no se envía", () => {
    expect(contractCreateInput({ ...newContractDraft(), name: "Luz" }, false)).not.toHaveProperty("amountCents");
  });

  it("RF-MAN-46 (e): vencen pronto, vigentes y de baja, cada uno en su grupo", () => {
    const items = [contract({ id: "1", status: "ENDED" }), contract({ id: "2" }), contract({ id: "3", expiresSoon: true })];
    expect(groupContracts(items).map(({ group, items: rows }) => [group, rows.map((row) => row.id)])).toEqual([["soon", ["3"]], ["active", ["2"]], ["ended", ["1"]]]);
  });

  it("RF-MAN-47: un recibo envía consumo y unidad juntos; al editarlo, solo lo que cambia", () => {
    const cost = { amountCents: 5_230, date: "2026-11-05" as const, paidByMemberId: "m1", createExpense: undefined };
    expect(billCreateInput({ ...newBillDraft("kWh"), consumption: "245,5" }, cost)).toEqual({ issuedOn: "2026-11-05", amountCents: 5_230, paidByMemberId: "m1", createExpense: false, consumptionMilli: 245_500, consumptionUnit: "kWh" });
    expect(billCreateInput(newBillDraft("kWh"), cost)).not.toHaveProperty("consumptionUnit");
    const original = billToDraft(bill(), "kWh", ",");
    const saved = { amountCents: 5_230, date: "2026-11-05", paidByMemberId: "m1" };
    expect(billUpdateInput(original, original, cost, saved)).toEqual({});
    expect(billUpdateInput({ ...original, consumption: "" }, original, { ...cost, amountCents: 6_000 }, saved)).toEqual({ consumptionMilli: null, consumptionUnit: null, amountCents: 6_000 });
    expect(billDraftError({ ...original, periodStart: "2026-11-01", periodEnd: "2026-10-01" })).toBe("period");
  });

  it("RF-MAN-47 (unidad): la del último recibo o, sin ninguno, m³ para el agua", () => {
    expect(consumptionUnitFor(contract({ kind: "WATER" }))).toBe("m3");
    expect(consumptionUnitFor(contract({ kind: "GAS", recentBills: [bill({ consumptionUnit: null }), bill({ consumptionUnit: "m3" })] }))).toBe("m3");
  });

  it("RF-MAN-47 (b): el consumo va del año más antiguo al último y no mezcla unidades", () => {
    const years = [
      { year: 2026, totalCents: 1, consumptionMilli: 3_000, consumptionUnit: "kWh" },
      { year: 2025, totalCents: 1, consumptionMilli: 2_000, consumptionUnit: "kWh" },
      { year: 2024, totalCents: 1, consumptionMilli: 900, consumptionUnit: "m3" },
      { year: 2023, totalCents: 1, consumptionMilli: null, consumptionUnit: null },
    ];
    expect(consumptionYears(years)).toEqual({ unit: "kWh", bars: [{ year: 2025, value: 2_000 }, { year: 2026, value: 3_000 }] });
    expect([axisMax(0), axisMax(1_234), axisMax(20)]).toEqual([100, 2_000, 20]);
  });

  it("RF-MAN-45 (iconos): cada tipo de contrato tiene un icono que la web conoce", () => {
    for (const icon of Object.values(CONTRACT_ICONS)) expect(ICON_NAMES).toContain(icon);
  });
});

describe("informe y búsquedas", () => {
  it("RF-MAN-42 (b): el CSV lleva BOM, «;», coma decimal, comillas dobladas y no deja ejecutar fórmulas", () => {
    const csv = toCsv(["Elemento", "Total (EUR)"], [{ label: '=HYPERLINK("x")', cents: [123_405] }, { label: "Caldera; vieja", cents: [-5] }, { label: "@casa", cents: [0] }]);
    expect(csv).toBe('\uFEFFElemento;Total (EUR)\r\n"\'=HYPERLINK(""x"")";1234,05\r\n"Caldera; vieja";-0,05\r\n\'@casa;0,00\r\n');
  });

  it("RF-MAN-34, RF-MAN-42 y RF-MAN-46 (URL): un valor desconocido se ignora", () => {
    expect(parseIssueSearch({ status: "RESOLVED", severity: "MUCHA", memberId: "m1" })).toEqual({ status: "RESOLVED", memberId: "m1" });
    expect(parseContractSearch({ ended: "1", kind: "GAS" })).toEqual({ ended: true, kind: "GAS" });
    expect(parseReportSearch({ groupBy: "room", from: "2026-13-01", to: "2026-12-01" })).toEqual({ to: "2026-12-01" });
    expect(parsePresetSearch({ issueId: "s1" })).toEqual({ issueId: "s1" });
  });
});
