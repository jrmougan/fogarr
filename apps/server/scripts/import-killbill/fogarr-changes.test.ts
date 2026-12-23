// Fusión campo a campo de lo cambiado en fogarr (docs/spec/07-migracion-desde-killbill.md, 8.3), sin bases de datos.
import { describe, expect, it } from "vitest";
import { keepOwners, mergeRow, type Merged } from "./fogarr-changes";
import type { Row } from "./plan";
import type { ImportState } from "./types";

const OLD = new Date("2026-01-01T00:00:00.000Z");
const IMPORTED = "2026-06-01T00:00:00.000Z";
const LATER = new Date("2026-07-01T00:00:00.000Z");
const LEFT_AT = new Date("2026-07-02T00:00:00.000Z");

const member = (values: Partial<Row> = {}): Row => ({ id: "m1", householdId: "h1", displayName: "Ana", avatar: "🦊", color: null, role: "MEMBER", status: "ACTIVE", leftAt: null, preferences: null, updatedAt: OLD, ...values });

function state(baseline: ImportState["baseline"], counts = 1, ids = ["m1"]): ImportState {
  return { toolVersion: 1, importedAt: IMPORTED, source: { lastMigration: "", counts: {}, maxUpdatedAt: {} }, counts: { core_member: counts }, ids: { core_member: ids }, ...(baseline ? { baseline } : {}) };
}
/** Estado tras importar `planned` por primera vez. */
const after = (planned: Row, current?: Row, previous: ImportState | null = null) => state({ core_member: { m1: mergeRow("core_member", planned, current, previous).baseline } });
const keptOf = (merged: Merged) => merged.kept.map((item) => `${item.field}${item.known ? "" : "?"}`);

describe("mergeRow", () => {
  it("RF-GAS-59 CA2: solo se queda el campo cambiado en fogarr; los demás de la misma fila llegan de killbill", () => {
    const merged = mergeRow("core_member", member({ displayName: "Ana K", avatar: "🐢", role: "ADMIN" }), member({ displayName: "Anita", updatedAt: LATER }), after(member()));
    expect(merged.row).toMatchObject({ displayName: "Anita", avatar: "🐢", role: "ADMIN", updatedAt: LATER });
    expect(merged.kept).toEqual([{ table: "core_member", id: "m1", householdId: "h1", field: "displayName", known: true }]);
  });

  it("RF-GAS-59 CA2: el estado y su fecha de baja van juntos", () => {
    const { row, kept } = mergeRow("core_member", member({ status: "LEFT", leftAt: OLD }), member({ status: "REMOVED", leftAt: LEFT_AT }), after(member()));
    expect(row).toMatchObject({ status: "REMOVED", leftAt: LEFT_AT });
    expect(kept).toMatchObject([{ field: "status", fogarr: "REMOVED", killbill: "LEFT" }]);
  });

  it("RF-GAS-59 CA2: lo cambiado en fogarr sigue siendo de fogarr aunque un día coincida con killbill", () => {
    const first = after(member({ displayName: "Anita" }), member({ displayName: "Anita" }), after(member()));
    const coincides = mergeRow("core_member", member({ displayName: "Anita" }), member({ displayName: "Anita" }), after(member()));
    expect(coincides.kept).toEqual([]);
    const { row } = mergeRow("core_member", member({ displayName: "Ana K" }), member({ displayName: "Anita" }), first);
    expect(row["displayName"]).toBe("Anita");
  });

  it("RF-GAS-59 CA2: lo que killbill no tiene no se escribe nunca", () => {
    const { row, kept } = mergeRow("core_member", member(), member({ preferences: { firstSteps: "closed" }, color: "red" }), after(member()));
    expect(row).not.toHaveProperty("preferences");
    expect(row).not.toHaveProperty("color");
    expect(kept.map((item) => item.field)).toEqual(["color"]);
    // Al crear la fila sí van, a nulo.
    expect(mergeRow("core_member", member(), undefined, null).row).toHaveProperty("preferences", null);
  });

  it("RF-GAS-59 CA2 (sin huellas): decide si la fila se ha escrito después de importar; ante la duda, fogarr", () => {
    const incoming = member({ displayName: "Ana K" });
    const untouched = member();
    const touched = member({ updatedAt: LATER });
    expect(mergeRow("core_member", incoming, untouched, state(undefined)).row["displayName"]).toBe("Ana K");
    expect(keptOf(mergeRow("core_member", incoming, touched, state(undefined)))).toEqual(["displayName?"]);
    // Sin estado, o tras una importación parcial (menos filas que identificadores), la fecha no dice nada.
    expect(keptOf(mergeRow("core_member", incoming, untouched, null))).toEqual(["displayName?"]);
    expect(keptOf(mergeRow("core_member", incoming, untouched, state(undefined, 1, ["m1", "m2"])))).toEqual(["displayName?"]);
    // Y la duda se recuerda.
    expect(keptOf(mergeRow("core_member", incoming, touched, after(incoming, touched, state(undefined))))).toEqual(["displayName?"]);
  });
});

describe("keepOwners", () => {
  const OWNER = { role: "OWNER" };
  const run = (planned: Row[], current: Row[], last: Row[], empty: string[] = []) => {
    const previous = state({ core_member: Object.fromEntries(last.map((row) => [row.id, mergeRow("core_member", row, undefined, null).baseline])) });
    const merged = new Map(planned.map((row) => [row.id, mergeRow("core_member", row, current.find((item) => item.id === row.id), previous)]));
    return { held: keepOwners(merged, current, planned, new Set(empty)), merged };
  };
  const left = { status: "LEFT", leftAt: LEFT_AT };

  it("RF-NUC-35: retiene al propietario que killbill da de baja si en fogarr no queda otro, sin apropiárselo", () => {
    const last = [member(OWNER), member({ id: "m2" })];
    const { held, merged } = run([member({ ...OWNER, ...left }), member({ id: "m2", ...OWNER })], [member(OWNER), member({ id: "m2", status: "REMOVED", leftAt: LATER })], last);
    expect(held).toEqual(["m1"]);
    expect(merged.get("m1")?.row).toMatchObject({ role: "OWNER", status: "ACTIVE", leftAt: null });
    expect(merged.get("m2")?.row).toMatchObject({ role: "OWNER", status: "REMOVED" });
    // La huella es la de lo que queda escrito: la próxima vez vuelve a mandar killbill.
    expect(merged.get("m1")?.baseline["status"]).toBe(mergeRow("core_member", member(OWNER), undefined, null).baseline["status"]);
  });

  it("RF-NUC-35: vale un propietario que solo existe en fogarr, y un hogar vacío en los dos lados se queda vacío", () => {
    const gone = member({ ...OWNER, ...left });
    expect(run([gone], [member(OWNER), member({ id: "solo_fogarr", ...OWNER })], [member(OWNER)]).held).toEqual([]);
    expect(run([gone], [member(OWNER)], [member(OWNER)], ["h1"]).held).toEqual([]);
    // Vacío en killbill, pero con alguien que entró por fogarr: no se le deja sin propietario.
    expect(run([gone], [member(OWNER), member({ id: "solo_fogarr" })], [member(OWNER)], ["h1"]).held).toEqual(["m1"]);
  });

  it("RF-NUC-35: en un hogar que se había vaciado, quien vuelve en killbill recupera allí su papel, salvo que esté de baja en fogarr", () => {
    const gone = member({ ...OWNER, ...left });
    const back = member({ id: "m2", ...OWNER });
    // A Bea solo le habían cambiado el papel en fogarr: vuelve, y de propietaria.
    const role = run([gone, back], [gone, member({ id: "m2", ...left })], [gone, member({ id: "m2", ...OWNER, ...left })]);
    expect(role.held).toEqual(["m2"]);
    expect(role.merged.get("m2")?.row).toMatchObject({ role: "OWNER", status: "ACTIVE" });
    // La habían expulsado: el hogar se queda vacío.
    const expelled = run([gone, back], [gone, member({ id: "m2", status: "REMOVED", leftAt: LATER })], [gone, member({ id: "m2" })]);
    expect(expelled.held).toEqual([]);
    expect(expelled.merged.get("m2")?.row).toMatchObject({ status: "REMOVED" });
  });
});
