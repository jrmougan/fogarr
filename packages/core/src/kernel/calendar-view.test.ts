import { describe, expect, it } from "vitest";
import {
  calendarItemsOn,
  calendarMonthGrid,
  calendarSourcesFromSearch,
  countCalendarByDay,
  endOfIsoWeek,
  groupCalendarAgenda,
  isoWeekday,
  monthBounds,
  parseCalendarSearch,
  shiftMonth,
  startOfIsoWeek,
  toggleCalendarSource,
} from "./calendar-view";

const item = (id: string, date: string, overdue = false) => ({ id, date, overdue });

describe("RF-NUC-100: secciones de la vista Agenda", () => {
  it("separa Vencido, Hoy, Mañana, Esta semana (hasta el domingo) y después un mes por sección", () => {
    // Lunes 21 de diciembre de 2026.
    const today = "2026-12-21";
    const sections = groupCalendarAgenda(
      [
        item("v", "2026-12-01", true),
        item("h", "2026-12-21"),
        item("h2", "2026-12-21"),
        item("m", "2026-12-22"),
        item("s", "2026-12-27"),
        item("d", "2026-12-28"),
        item("e", "2027-01-15"),
        item("f", "2027-02-01"),
      ],
      today,
    );
    expect(sections.map((section) => [section.id, section.items.map((entry) => entry.id)])).toEqual([
      ["overdue", ["v"]],
      ["today", ["h", "h2"]],
      ["tomorrow", ["m"]],
      ["thisWeek", ["s"]],
      ["month:2026-12", ["d"]],
      ["month:2027-01", ["e"]],
      ["month:2027-02", ["f"]],
    ]);
    expect(sections[4]?.month).toBe("2026-12");
  });

  it("en domingo «Esta semana» no existe: mañana ya es la semana siguiente", () => {
    const sections = groupCalendarAgenda([item("a", "2026-12-28"), item("b", "2026-12-29")], "2026-12-27");
    expect(sections.map((section) => section.id)).toEqual(["tomorrow", "month:2026-12"]);
  });

  it("lo que empieza antes de hoy sin estar vencido va en «Antes», tras los vencidos; un vencido de hoy sigue vencido", () => {
    const sections = groupCalendarAgenda([item("x", "2026-12-20"), item("v", "2026-12-21", true), item("h", "2026-12-21")], "2026-12-21");
    expect(sections.map((section) => [section.id, section.items.map((entry) => entry.id)])).toEqual([
      ["overdue", ["v"]],
      ["earlier", ["x"]],
      ["today", ["h"]],
    ]);
  });

  it("sin elementos, sin secciones", () => {
    expect(groupCalendarAgenda([], "2026-12-21")).toEqual([]);
  });
});

describe("RF-NUC-101: cuadrícula de la vista Mes", () => {
  it("semanas de lunes a domingo, con los días de relleno marcados", () => {
    expect(isoWeekday("2026-12-21")).toBe(1);
    expect(isoWeekday("2026-12-27")).toBe(7);
    expect(startOfIsoWeek("2026-12-27")).toBe("2026-12-21");
    expect(endOfIsoWeek("2026-12-21")).toBe("2026-12-27");
    // Diciembre de 2026 empieza en martes y acaba en jueves.
    const weeks = calendarMonthGrid("2026-12");
    expect(weeks).toHaveLength(5);
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks[0]?.[0]).toEqual({ date: "2026-11-30", inMonth: false });
    expect(weeks[0]?.[1]).toEqual({ date: "2026-12-01", inMonth: true });
    expect(weeks[4]?.[3]).toEqual({ date: "2026-12-31", inMonth: true });
    expect(weeks[4]?.[6]).toEqual({ date: "2027-01-03", inMonth: false });
    // Febrero de 2027 empieza en lunes y acaba en domingo: cuatro semanas justas.
    expect(calendarMonthGrid("2027-02")).toHaveLength(4);
    // Mayo de 2027 (sábado 1, lunes 31): seis semanas.
    expect(calendarMonthGrid("2027-05")).toHaveLength(6);
  });

  it("límites del mes, meses vecinos, cuenta por día y lista de un día", () => {
    expect(monthBounds("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");
    const items = [item("a", "2026-12-21"), item("b", "2026-12-21"), item("c", "2026-12-22")];
    expect([...countCalendarByDay(items)]).toEqual([
      ["2026-12-21", 2],
      ["2026-12-22", 1],
    ]);
    expect(calendarItemsOn(items, "2026-12-21").map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(() => monthBounds("2026-13")).toThrow(RangeError);
  });
});

describe("RF-NUC-102: filtros en la URL", () => {
  it("se queda con lo que entiende y descarta el resto", () => {
    expect(parseCalendarSearch({ view: "month", month: "2027-01", day: "2027-01-05", modules: "expenses,core,nope,core", mine: "yes" })).toEqual({
      view: "month",
      month: "2027-01",
      day: "2027-01-05",
      modules: "core,expenses",
      mine: "yes",
    });
    expect(parseCalendarSearch({ view: "agenda", month: "2027-1", day: "2027-02-30", modules: "", mine: true })).toEqual({});
    expect(calendarSourcesFromSearch(undefined)).toEqual([]);
  });

  it("marcar todas las fuentes, o ninguna, quita el filtro", () => {
    const available = ["core", "expenses", "lists"] as const;
    expect(toggleCalendarSource([], "core", available)).toBe("core");
    expect(toggleCalendarSource(["core"], "lists", available)).toBe("core,lists");
    expect(toggleCalendarSource(["core", "lists"], "expenses", available)).toBeUndefined();
    expect(toggleCalendarSource(["core"], "core", available)).toBeUndefined();
  });
});
