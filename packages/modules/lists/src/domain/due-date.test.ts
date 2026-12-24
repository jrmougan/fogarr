import { describe, expect, it } from "vitest";
import { dueState, sortByDueDate } from "./due-date";

const task = (id: string, dueDate: string | null | undefined, sortOrder: number, isChecked = false) => ({ id, dueDate, sortOrder, isChecked, createdAt: "2026-12-24T10:00:00.000Z" });

describe("RF-LIS-23 (vista): fecha de una tarea", () => {
  it("RF-LIS-23 CA4: vencida, hoy, mañana o más tarde, también al cambiar de año", () => {
    expect(dueState("2026-12-30", "2026-12-31")).toBe("overdue");
    expect(dueState("2026-12-31", "2026-12-31")).toBe("today");
    expect(dueState("2027-01-01", "2026-12-31")).toBe("tomorrow");
    expect(dueState("2027-01-02", "2026-12-31")).toBe("later");
  });

  it("RF-LIS-23 CA4: «por fecha», lo vencido primero, lo que no tiene fecha al final y lo marcado después de todo", () => {
    const items = [
      task("sin fecha 2", undefined, 6),
      task("hecha", "2020-01-01", 1, true),
      task("lejana", "2027-03-01", 2),
      task("sin fecha 1", null, 3),
      task("misma fecha, detrás", "2026-12-20", 5),
      task("misma fecha, delante", "2026-12-20", 4),
      task("hecha sin fecha", null, 0, true),
    ];
    expect(sortByDueDate(items).map((item) => item.id)).toEqual(["misma fecha, delante", "misma fecha, detrás", "lejana", "sin fecha 1", "sin fecha 2", "hecha", "hecha sin fecha"]);
    expect(items[0]?.id).toBe("sin fecha 2");
  });
});
