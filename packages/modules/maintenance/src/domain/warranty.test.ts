import { describe, expect, it } from "vitest";
import { proposeLegalWarranty, warrantyStatus } from "./warranty";

describe("garantías", () => {
  const today = "2026-06-10";
  const of = (...dates: string[]) => warrantyStatus(dates.map((endDate) => ({ endDate })), today, 30);

  it("RF-MAN-14 (a, b y c): manda la que termina más tarde; «vence pronto» son los días configurados", () => {
    expect(of()).toEqual({ status: "NONE", endDate: null });
    expect(of("2026-06-09")).toEqual({ status: "EXPIRED", endDate: "2026-06-09" });
    expect(of("2026-06-10")).toEqual({ status: "EXPIRING", endDate: "2026-06-10" });
    expect(of("2026-07-10")).toEqual({ status: "EXPIRING", endDate: "2026-07-10" });
    expect(of("2026-06-12", "2026-07-11", "2025-01-01")).toEqual({ status: "ACTIVE", endDate: "2026-07-11" });
  });

  it("RF-MAN-13 (a): propone una garantía legal con la duración del ajuste, recortada a fin de mes", () => {
    expect(proposeLegalWarranty("2026-01-15", 36)).toEqual({ startDate: "2026-01-15", endDate: "2029-01-15" });
    expect(proposeLegalWarranty("2024-02-29", 36)?.endDate).toBe("2027-02-28");
    expect(proposeLegalWarranty("2026-01-15", 0)).toBeNull();
  });
});
