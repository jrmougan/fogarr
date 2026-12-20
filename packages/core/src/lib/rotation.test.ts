import { describe, expect, it } from "vitest";
import { assigneeFor, followingAssignee, nextAssignee, rotationPeriodIndex, withoutMember, type RotationState } from "./rotation";

const ABC = ["ana", "berta", "carlos"] as const;
const byDay = (anchorDate = "2027-03-01"): RotationState => ({ mode: "DAY", memberIds: ABC, anchorDate, currentMemberId: null });
const byWeek = (anchorDate = "2027-03-03"): RotationState => ({ mode: "WEEK", memberIds: ABC, anchorDate, currentMemberId: null });
const byOccurrence = (currentMemberId: string | null): RotationState => ({ mode: "OCCURRENCE", memberIds: ABC, anchorDate: null, currentMemberId });

describe("RF-NUC-168 (d): turno por día y por semana", () => {
  it("RF-NUC-168 (d): por día, índice = días desde la partida mod n, también antes de la fecha de partida", () => {
    const rotation = byDay();
    expect(["2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04"].map((date) => assigneeFor(rotation, date))).toEqual(["ana", "berta", "carlos", "ana"]);
    // Antes de la partida, el ciclo sigue hacia atrás, sin índices negativos.
    expect(["2027-02-28", "2027-02-27", "2027-02-26", "2027-02-25"].map((date) => assigneeFor(rotation, date))).toEqual(["carlos", "berta", "ana", "carlos"]);
    // Cruza el fin de año y un febrero bisiesto sin saltos.
    expect(assigneeFor(byDay("2027-12-31"), "2028-01-01")).toBe("berta");
    expect(assigneeFor(byDay("2028-02-28"), "2028-03-01")).toBe("carlos");
  });

  it("RF-NUC-168 (a, d): por semana, de lunes a domingo: la semana de la partida (aunque empiece en miércoles) es la primera", () => {
    const rotation = byWeek(); // miércoles 3 de marzo de 2027
    expect(rotationPeriodIndex("WEEK", "2027-03-03", "2027-03-01")).toBe(0);
    expect(["2027-03-01", "2027-03-07"].map((date) => assigneeFor(rotation, date))).toEqual(["ana", "ana"]);
    expect(["2027-03-08", "2027-03-14"].map((date) => assigneeFor(rotation, date))).toEqual(["berta", "berta"]);
    expect(assigneeFor(rotation, "2027-03-15")).toBe("carlos");
    expect(assigneeFor(rotation, "2027-03-22")).toBe("ana");
    // La semana anterior a la de partida, el último de la lista.
    expect(["2027-02-22", "2027-02-28"].map((date) => assigneeFor(rotation, date))).toEqual(["carlos", "carlos"]);
  });

  it("RF-NUC-168 (d): sin fecha de partida, o con una fecha no válida, no hay a quién", () => {
    expect(assigneeFor({ ...byDay(), anchorDate: null }, "2027-03-01")).toBeNull();
    expect(assigneeFor(byDay(), "2027-02-30")).toBeNull();
    expect(assigneeFor({ ...byDay(), memberIds: [] }, "2027-03-01")).toBeNull();
  });

  it("RF-NUC-168 (d): quien no puede tenerlo se salta y le toca al siguiente de la lista", () => {
    const notBerta = (id: string) => id !== "berta";
    expect(assigneeFor(byDay(), "2027-03-02", notBerta)).toBe("carlos");
    expect(assigneeFor(byDay(), "2027-03-03", notBerta)).toBe("carlos");
    expect(assigneeFor(byDay(), "2027-03-02", () => false)).toBeNull();
    expect(followingAssignee(byDay(), "2027-03-01", notBerta)).toBe("carlos");
    expect(followingAssignee(byWeek(), "2027-03-15")).toBe("ana");
  });
});

describe("RF-NUC-168 (c): turno por ocurrencia", () => {
  it("RF-NUC-168 (c): le toca a quien tiene el turno; sin turno, o si ya no está en la lista, al primero", () => {
    expect(assigneeFor(byOccurrence("berta"), "2027-03-01")).toBe("berta");
    expect(assigneeFor(byOccurrence(null), "2027-03-01")).toBe("ana");
    expect(assigneeFor(byOccurrence("zoe"), "2027-03-01")).toBe("ana");
    expect(assigneeFor(byOccurrence("berta"), "2027-03-01", (id) => id !== "berta")).toBe("carlos");
  });

  it("RF-NUC-168 (c): el siguiente da la vuelta a la lista y salta a quien no puede tenerlo", () => {
    expect(nextAssignee(ABC, "ana")).toBe("berta");
    expect(nextAssignee(ABC, "carlos")).toBe("ana");
    expect(nextAssignee(ABC, null)).toBe("ana");
    expect(nextAssignee(ABC, "zoe")).toBe("ana");
    expect(nextAssignee(ABC, "ana", (id) => id !== "berta")).toBe("carlos");
    expect(nextAssignee(ABC, "ana", () => false)).toBeNull();
    expect(nextAssignee([], "ana")).toBeNull();
    expect(nextAssignee(["ana"], "ana")).toBe("ana");
    expect(followingAssignee(byOccurrence("carlos"), "2027-03-01")).toBe("ana");
  });
});

describe("RF-NUC-168 (g): baja de un miembro", () => {
  it("RF-NUC-168 (g): si era su turno pasa al siguiente; si no, el turno no cambia", () => {
    expect(withoutMember(byOccurrence("berta"), "berta")).toEqual({ memberIds: ["ana", "carlos"], currentMemberId: "carlos" });
    expect(withoutMember(byOccurrence("carlos"), "carlos")).toEqual({ memberIds: ["ana", "berta"], currentMemberId: "ana" });
    expect(withoutMember(byOccurrence("ana"), "berta")).toEqual({ memberIds: ["ana", "carlos"], currentMemberId: "ana" });
    expect(withoutMember({ ...byOccurrence("ana"), memberIds: ["ana"] }, "ana")).toEqual({ memberIds: [], currentMemberId: null });
  });

  it("RF-NUC-168 (g): por día o semana solo cambia la lista (el turno sale de la fecha)", () => {
    expect(withoutMember(byDay(), "berta")).toEqual({ memberIds: ["ana", "carlos"], currentMemberId: null });
    expect(assigneeFor({ ...byDay(), memberIds: ["ana", "carlos"] }, "2027-03-02")).toBe("carlos");
  });
});
