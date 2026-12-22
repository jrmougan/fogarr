import { describe, expect, it } from "vitest";
import { fineAmountOn, suggestReducedFine } from "./fines";

describe("multas", () => {
  it("RF-VEH-27 a: con perfil ES propone la mitad en 20 días naturales desde la notificación", () => {
    expect(suggestReducedFine("ES", { notifiedOn: "2026-02-15", fullAmountCents: 20_001 })).toEqual({ reducedUntilDate: "2026-03-07", reducedAmountCents: 10_001 });
    expect(suggestReducedFine("ES", { notifiedOn: null, fullAmountCents: 20_000 })).toBeNull();
    expect(suggestReducedFine("GENERIC", { notifiedOn: "2026-02-15", fullAmountCents: 20_000 })).toBeNull();
  });

  it("RF-VEH-27 c: al pagar propone el importe reducido hasta su último día", () => {
    const fine = { fullAmountCents: 20_000, reducedAmountCents: 10_000, reducedUntilDate: "2026-03-07" };
    expect([fineAmountOn(fine, "2026-03-07"), fineAmountOn(fine, "2026-03-08"), fineAmountOn({ ...fine, reducedUntilDate: null }, "2026-03-01")]).toEqual([10_000, 20_000, 20_000]);
  });
});
