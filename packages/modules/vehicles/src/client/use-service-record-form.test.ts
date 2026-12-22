import { describe, expect, it } from "vitest";
import type { ServiceRecordDetail } from "../contract/schemas";
import { costInput, newServiceRecordDraft, offeredPlans, serviceRecordCreateInput, serviceRecordProblem, serviceRecordToDraft, serviceRecordUpdateInput, titleFromPlans, type ServiceRecordDraft } from "./use-service-record-form";

const TODAY = "2026-12-21";
const plan = (id: string, title: string, status: string, overrides: { isActive?: boolean; intervalKm?: number | null } = {}) => ({ id, title, status, isActive: true, intervalKm: 15_000 as number | null, ...overrides });
const OIL = plan("oil", "Cambio de aceite", "OK");
const FILTER = plan("filter", "Filtro de aire", "DUE_SOON");
const BRAKES = plan("brakes", "Líquido de frenos", "OVERDUE", { intervalKm: null });
const BELT = plan("belt", "Correa", "OK");
const PAUSED = plan("paused", "Bujías", "OVERDUE", { isActive: false });
const PLANS = [BRAKES, FILTER, OIL, BELT, PAUSED];

const record: ServiceRecordDetail = {
  id: "s1",
  vehicleId: "v1",
  kind: "MAINTENANCE",
  serviceDate: "2026-11-03",
  odometerKm: 74_200,
  title: "Cambio de aceite",
  workshopContactId: "c1",
  workshopContact: null, issue: null,
  isSelfService: false,
  description: null,
  amountCents: 18_050,
  warrantyUntilDate: null,
  warrantyUntilKm: null,
  needsReview: false,
  plans: [{ id: "oil", title: "Cambio de aceite" }],
  invoiceAttachmentIds: [],
  photoAttachmentIds: [],
  createdByMemberId: "m1",
  createdAt: "2026-11-03T10:00:00.000Z",
  updatedAt: "2026-11-03T10:00:00.000Z",
  canUpdate: true,
  canDelete: true,
  cost: null,
  warnings: [],
};

describe("formulario de una intervención", () => {
  it("RF-VEH-19 (formulario): la reparación de una avería nace como REPAIR, con su título y sin planes marcados", () => {
    expect(newServiceRecordDraft(TODAY, PLANS, undefined, { title: "Faro fundido" })).toMatchObject({ kind: "REPAIR", title: "Faro fundido", servicePlanIds: [] });
  });

  it("RF-VEH-17: se marcan solos el plan pulsado y los que vencen o han vencido; no los pausados", () => {
    const draft = newServiceRecordDraft(TODAY, PLANS, "oil");
    expect(draft.servicePlanIds).toEqual(["brakes", "filter", "oil"]);
    expect(offeredPlans(PLANS, draft.servicePlanIds, "oil").map(({ id }) => id)).toEqual(["oil", "brakes", "filter", "belt"]);
    expect(draft.title).toBe("Cambio de aceite, Líquido de frenos, Filtro de aire");
    expect(newServiceRecordDraft(TODAY, [OIL]).servicePlanIds).toEqual([]);
  });

  it("RF-VEH-17: el plan pulsado se marca aunque esté pausado, y el título propuesto cabe en su campo", () => {
    expect(newServiceRecordDraft(TODAY, [PAUSED], "paused").servicePlanIds).toEqual(["paused"]);
    const long = Array.from({ length: 5 }, (_, index) => plan(`p${index}`, String(index).repeat(50), "OVERDUE"));
    expect(titleFromPlans(long, long.map(({ id }) => id))).toBe(`${"0".repeat(50)}, ${"1".repeat(50)}`);
  });

  it("RF-VEH-16 (formulario): dice qué falta; la garantía no puede acabar antes de la intervención", () => {
    const draft: ServiceRecordDraft = { ...newServiceRecordDraft(TODAY, []), title: "Frenos" };
    const problem = (patch: Partial<ServiceRecordDraft>) => serviceRecordProblem({ ...draft, ...patch }, TODAY);
    expect(problem({})).toBeNull();
    expect(problem({ title: "  " })).toBe("title");
    expect(problem({ serviceDate: "2026-12-22" })).toBe("serviceDate");
    expect(problem({ odometer: "75,5" })).toBe("odometer");
    expect(problem({ amount: "5,555" })).toBe("amount");
    expect(problem({ warrantyUntilDate: "2026-12-20" })).toBe("warrantyUntilDate");
    expect(problem({ warrantyUntilKm: "mucho" })).toBe("warrantyUntilKm");
  });

  it("RF-VEH-16: el alta envía sus campos y el coste; «hecho por mí» quita el taller", () => {
    const draft: ServiceRecordDraft = { ...newServiceRecordDraft(TODAY, [OIL], "oil"), odometer: "75.000", amount: "45", workshopContactId: "c1", isSelfService: true, warrantyUntilKm: "95000" };
    expect(serviceRecordCreateInput(draft, { paidByMemberId: "m1", createExpense: true })).toEqual({
      kind: "MAINTENANCE",
      serviceDate: TODAY,
      odometerKm: 75_000,
      title: "Cambio de aceite",
      workshopContactId: null,
      isSelfService: true,
      description: null,
      warrantyUntilDate: null,
      warrantyUntilKm: 95_000,
      servicePlanIds: ["oil"],
      amountCents: 4_500,
      cost: { paidByMemberId: "m1", createExpense: true },
    });
    expect(serviceRecordCreateInput({ ...draft, amount: "" })).not.toHaveProperty("amountCents");
  });

  it("RF-VEH-16 (edición): solo envía lo que cambia; los planes, como conjunto completo", () => {
    const draft = serviceRecordToDraft(record);
    expect(draft.amount).toBe("180,50");
    expect(serviceRecordUpdateInput(draft, record)).toEqual({});
    expect(serviceRecordUpdateInput({ ...draft, odometer: "", servicePlanIds: ["oil", "filter"] }, record)).toEqual({ odometerKm: null, servicePlanIds: ["oil", "filter"] });
  });

  it("RF-VEH-17 c (formulario): guardar sin cambios una «pendiente de completar» la da por completa", () => {
    const pending = { ...record, needsReview: true, amountCents: null };
    expect(serviceRecordUpdateInput(serviceRecordToDraft(pending), pending)).toEqual({ title: "Cambio de aceite" });
  });

  it("RF-VEH-39 c (formulario): sin cambios no toca el gasto; vaciar el importe lo quita", () => {
    expect(costInput("", undefined)).toEqual({});
    expect(costInput("9", { createExpense: true })).toEqual({ amountCents: 900, cost: { createExpense: true } });
    expect(costInput("180,50", undefined, 18_050)).toEqual({});
    expect(costInput("180,50", { createExpense: true }, 18_050)).toEqual({ cost: { createExpense: true } });
    expect(costInput("", { createExpense: true }, 18_050)).toEqual({ amountCents: null });
    expect(costInput("0", undefined, null)).toEqual({ amountCents: 0 });
  });
});
