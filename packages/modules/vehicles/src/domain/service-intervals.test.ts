import { describe, expect, it } from "vitest";
import { dateDueStatus, lastDoneOf, planDue, planReminderDate, type DueContext, type PlanInput } from "./service-intervals";

const plan: PlanInput = { intervalKm: 15_000, intervalMonths: 12, lastDoneDate: "2026-03-01", lastDoneTotalKm: 60_000 };
const at = (today: string, km: number | null, options: Partial<DueContext> = {}): DueContext => ({
  today,
  current: km === null ? null : { totalKm: km, date: today },
  usage: null,
  dueSoonKm: 1000,
  dueSoonDays: 30,
  ...options,
});

describe("vencimiento de un plan", () => {
  it("RF-VEH-14 a: 15.000 km o 12 meses desde el 01-03-2026 a 60.000 km vence a 75.000 km o el 01-03-2027", () => {
    expect(planDue(plan, at("2026-06-01", 65_000))).toMatchObject({ nextDueTotalKm: 75_000, nextDueDate: "2027-03-01", remainingKm: 10_000, status: "OK" });
  });

  it("RF-VEH-14 b: con 74.200 km y umbral de 1.000 km está próximo, aunque por tiempo falte mucho", () => {
    expect(planDue(plan, at("2026-06-01", 74_200)).status).toBe("DUE_SOON");
    expect(planDue(plan, at("2026-06-01", 73_999)).status).toBe("OK");
  });

  it("RF-VEH-14 c: vence por lo que llegue antes: los kilómetros o el día siguiente a la fecha", () => {
    expect(planDue(plan, at("2026-06-01", 75_001)).status).toBe("OVERDUE");
    expect(planDue(plan, at("2027-03-01", 61_000)).status).toBe("DUE_SOON");
    expect(planDue(plan, at("2027-03-02", 61_000)).status).toBe("OVERDUE");
  });

  it("RF-VEH-14 (fin de mes): seis meses desde el 31 de agosto vencen el 28 de febrero", () => {
    expect(planDue({ ...plan, intervalKm: null, intervalMonths: 6, lastDoneDate: "2026-08-31" }, at("2026-09-01", null)).nextDueDate).toBe("2027-02-28");
  });

  it("RF-VEH-36: los kilómetros se traducen a una fecha contada desde la última lectura, y manda la más temprana", () => {
    const usage = { km: 3000, days: 30, source: "READINGS" as const };
    const due = planDue(plan, at("2026-06-20", null, { usage, current: { totalKm: 65_000, date: "2026-06-01" } }));
    // 10.000 km a 100 km diarios: 100 días desde el 1 de junio.
    expect(due).toMatchObject({ estimatedKmDueDate: "2026-09-09", effectiveDueDate: "2026-09-09" });
    const slow = planDue(plan, at("2026-06-01", 65_000, { usage: { km: 1, days: 365, source: "DECLARED" } }));
    expect(slow).toMatchObject({ estimatedKmDueDate: null, effectiveDueDate: "2027-03-01" });
    // Más allá de diez años no hay fecha.
    const inDays = (days: number) => planDue(plan, at("2026-06-01", 65_000, { usage: { km: 10_000, days, source: "DECLARED" } })).estimatedKmDueDate;
    expect([inDays(3650), inDays(3651)]).toEqual(["2036-05-29", null]);
  });

  it("RF-VEH-07b b: solo por kilómetros y sin uso estimado, faltan kilómetros pero no hay fecha", () => {
    expect(planDue({ ...plan, intervalMonths: null }, at("2026-06-01", 65_000))).toMatchObject({ effectiveDueDate: null, remainingKm: 10_000, status: "OK" });
    expect(planDue({ ...plan, intervalMonths: null }, at("2026-06-01", null))).toMatchObject({ effectiveDueDate: null, remainingKm: null, status: "OK" });
  });

  it("RF-VEH-34: una fecha límite vence al día siguiente", () => {
    expect(["2026-05-31", "2026-05-01", "2026-04-30", "2026-06-01"].map((today) => dateDueStatus("2026-05-31", today, 30))).toEqual(["DUE_SOON", "DUE_SOON", "OK", "OVERDUE"]);
  });
});

describe("fecha del recordatorio", () => {
  const estimated = (date: string, status: "OK" | "DUE_SOON" | "OVERDUE" = "OK") => ({ nextDueTotalKm: 1, nextDueDate: null, estimatedKmDueDate: date, effectiveDueDate: date, remainingKm: 1, status });
  const today = "2026-06-01";

  it("RF-VEH-36 a: una estimación solo la mueve si cambia 7 días o más, en cualquier sentido", () => {
    expect(planReminderDate(estimated("2026-09-07"), "2026-09-01", today)).toBe("2026-09-01");
    expect(planReminderDate(estimated("2026-09-08"), "2026-09-01", today)).toBe("2026-09-08");
    expect(planReminderDate(estimated("2026-08-25"), "2026-09-01", today)).toBe("2026-08-25");
  });

  it("RF-VEH-36 a (por tiempo): la fecha del intervalo es exacta y se sigue aunque cambie un día", () => {
    expect(planReminderDate({ ...estimated("2026-09-02"), nextDueDate: "2026-09-02" }, "2026-09-01", today)).toBe("2026-09-02");
  });

  it("RF-VEH-36 a (vencido): pasa al primer día que aún puede avisar, y ahí se queda aunque se repase cada día", () => {
    const first = planReminderDate(estimated("2026-05-20", "OVERDUE"), "2026-09-01", today);
    expect(first).toBe(today);
    expect(planReminderDate(estimated("2026-05-20", "OVERDUE"), first, "2026-06-02")).toBe(today);
    expect(planReminderDate(estimated("2026-05-20", "OVERDUE"), first, "2026-07-15")).toBe(today);
  });

  it("RF-VEH-36 c: sin fecha no hay recordatorio", () => {
    expect(planReminderDate({ ...estimated("2026-09-01"), effectiveDueDate: null }, null, today)).toBeNull();
  });
});

describe("última vez", () => {
  const baseline = { date: "2026-01-01", odometerKm: 10_000 };
  it("RF-VEH-17 b: la intervención más reciente o, sin ninguna, el punto de partida; registrar tarde una antigua no la mueve", () => {
    expect(lastDoneOf(baseline, [])).toEqual({ ...baseline, fromRecord: false });
    const recent = { date: "2026-06-01", odometerKm: 20_000 };
    expect(lastDoneOf(baseline, [recent, { date: "2026-03-01", odometerKm: 15_000 }])).toEqual({ ...recent, fromRecord: true });
    expect(lastDoneOf(baseline, [{ date: "2025-06-01", odometerKm: 5000 }])).toEqual({ ...baseline, fromRecord: false });
  });
});
