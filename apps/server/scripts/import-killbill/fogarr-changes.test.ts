// Fusión campo a campo de lo cambiado en fogarr (docs/spec/07-migracion-desde-killbill.md, 8.3), sin bases de datos.
import { describe, expect, it } from "vitest";
import { deletedInFogarr, keepOwners, keepsEmail, mergeRow, settleTagNames, type Merged } from "./fogarr-changes";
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

describe("el correo de la cuenta", () => {
  const user = (values: Partial<Row> = {}): Row => ({ id: "u1", name: "Ana", email: "ana@killbill.test", emailVerified: true, image: null, locale: null, updatedAt: OLD, ...values });
  const withState = (baseline: Record<string, string> | null): ImportState => ({ ...state(baseline ? { core_user: { u1: baseline } } : undefined), counts: { core_user: 1 }, ids: { core_user: ["u1"] } });
  const imported = mergeRow("core_user", user(), undefined, null).baseline;
  const { email: _, ...before } = imported;
  const incoming = user({ email: "ana2@killbill.test" });
  /** Lo que se escribe, y si el control previo diría lo mismo. */
  const run = (current: Row, previous: ImportState | null) => {
    const { row, kept } = mergeRow("core_user", incoming, current, previous);
    expect(keepsEmail({ email: "ana2@killbill.test", emailVerified: true }, current, previous)).toBe(row["email"] !== incoming["email"]);
    return [row["email"], row["emailVerified"], kept.map((item) => `${item.field}${item.known ? "" : "?"}`)];
  };

  it("RF-GAS-59 CA2 · RF-NUC-177: el cambiado en fogarr se queda; el que nadie ha tocado sigue llegando de killbill, también si solo se cambió el nombre", () => {
    expect(run(user({ email: "ana@fogarr.test", updatedAt: LATER }), withState(imported))).toEqual(["ana@fogarr.test", true, ["email"]]);
    expect(run(user({ name: "Anita", updatedAt: LATER }), withState(imported))).toEqual(["ana2@killbill.test", true, ["name"]]);
    // Y en las siguientes, también.
    const again = mergeRow("core_user", user(), user({ email: "ana@fogarr.test", updatedAt: LATER }), withState(imported)).baseline;
    expect(run(user({ email: "ana@fogarr.test", updatedAt: LATER }), withState(again))).toEqual(["ana@fogarr.test", true, ["email"]]);
  });

  it("RF-GAS-59 CA2 · RF-NUC-177 (importado sin huella del correo): decide si la fila se ha escrito; ante la duda, el de fogarr", () => {
    expect(run(user(), withState(before))).toEqual(["ana2@killbill.test", true, []]);
    expect(run(user({ email: "ana@fogarr.test", updatedAt: LATER }), withState(before))).toEqual(["ana@fogarr.test", true, ["email?"]]);
    // Si coincide con killbill no hay nada que dudar, y desde ahora tiene huella.
    const same = mergeRow("core_user", user(), user({ updatedAt: LATER }), withState(before));
    expect(same.kept).toEqual([]);
    expect(same.baseline["email"]).toBe(imported["email"]);
    // Una cuenta sin correo no lo ha cambiado: sin el de killbill no podría entrar.
    expect(run(user({ email: null, emailVerified: false, updatedAt: LATER }), withState(before))).toEqual(["ana2@killbill.test", true, []]);
  });
});

describe("listas, artículos y categorías", () => {
  const list = (values: Partial<Row> = {}): Row => ({ id: "l1", householdId: "h1", name: "Compra", description: null, sortOrder: 1, visibility: "HOUSEHOLD", ownerMemberId: null, archivedAt: null, icon: null, color: null, dueDate: null, revision: 0, updatedAt: OLD, ...values });
  const item = (values: Partial<Row> = {}): Row => ({ id: "i1", householdId: "h1", listId: "l1", name: "Leche", quantity: "2.000", unit: "l", note: null, aisleKey: null, isChecked: false, checkedByMemberId: null, checkedAt: null, assignedToMemberId: null, sortOrder: 1, updatedAt: OLD, ...values });

  it("RF-LIS-02: la visibilidad, el dueño y la revisión de una lista que ya existe no se escriben nunca, con huella, sin ella o sin estado", () => {
    const own = { visibility: "PRIVATE", ownerMemberId: "m1", revision: 7 };
    for (const previous of [state({ lists_list: { l1: mergeRow("lists_list", list(), undefined, null).baseline } }), state(undefined), null]) {
      // También con la fecha sin mover: no se decide por ella.
      const { row, kept } = mergeRow("lists_list", list({ name: "Otra" }), list(own), previous);
      for (const column of Object.keys(own)) expect(row).not.toHaveProperty(column);
      expect(kept.map((entry) => entry.field)).toContain("visibility");
    }
    expect(mergeRow("lists_list", list(), undefined, null).row).toMatchObject({ visibility: "HOUSEHOLD" });
  });

  it("RF-GAS-59 CA2: cantidad y unidad van juntas, y la marca con quién y cuándo", () => {
    const previous = state({ lists_item: { i1: mergeRow("lists_item", item(), undefined, null).baseline } });
    const { row } = mergeRow("lists_item", item({ unit: "kg", isChecked: true, checkedByMemberId: "m2", checkedAt: LATER, note: "fría" }), item({ quantity: "3.000", updatedAt: LATER }), previous);
    expect(row).toMatchObject({ quantity: "3.000", unit: "l", isChecked: true, checkedByMemberId: "m2", note: "fría" });
  });

  it("RF-GAS-59 CA2: el orden de las listas, sin huella, se conserva siempre: cambiarlo no mueve la fecha de la fila", () => {
    const previous: ImportState = { ...state(undefined), counts: { core_household: 1 }, ids: { core_household: ["h1"] } };
    const { row, kept } = mergeRow("lists_list", list({ name: "Otra", sortOrder: 1 }), list({ sortOrder: 3 }), previous);
    expect(row).toMatchObject({ name: "Otra", sortOrder: 3 });
    expect(kept).toMatchObject([{ field: "sortOrder", known: false }]);
  });

  it("RF-GAS-59 CA2: lo importado que ya no está se borró en fogarr; una categoría en uso vuelve", () => {
    const previous: ImportState = { ...state(undefined), ids: { lists_item: ["i1"], expenses_category: ["c1", "c2"] } };
    const ids = (rows: Row[]) => rows.map((row) => row.id);
    expect(ids(deletedInFogarr("lists_item", [item(), item({ id: "nuevo" })], new Set(), previous).deleted)).toEqual(["i1"]);
    expect(ids(deletedInFogarr("lists_item", [item({ id: "nuevo" })], new Set(), previous, { lists: new Set(["l1"]) }).deleted)).toEqual(["nuevo"]);
    const { deleted, returned } = deletedInFogarr("expenses_category", [{ id: "c1" }, { id: "c2" }, { id: "c3" }], new Set(), previous, { used: new Set(["c2"]) });
    expect([ids(deleted), returned]).toEqual([["c1"], ["c2"]]);
    // Un miembro no entra en esto: su baja es un estado.
    expect(deletedInFogarr("core_member", [member()], new Set(), state(undefined)).deleted).toEqual([]);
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

describe("keepOwners sin el propietario de killbill, que borró su cuenta en fogarr", () => {
  const former = member({ id: "m0", userId: null, role: "OWNER", status: "LEFT", leftAt: LEFT_AT, joinedAt: OLD });
  const rows = [former, member({ id: "m1", userId: null, joinedAt: OLD }), member({ id: "m2", userId: "u2", role: "LIMITED", joinedAt: OLD }), member({ id: "m3", userId: "u3", role: "ADMIN", joinedAt: LATER }), member({ id: "m4", userId: "u4", joinedAt: LEFT_AT })];
  const mergedOf = () => new Map(rows.map((row) => [row.id, mergeRow("core_member", row, undefined, null)]));

  it("RF-NUC-17 · RF-NUC-35: en un hogar nuevo lo es quien lleve más tiempo, con cuenta y sin acceso limitado", () => {
    const merged = mergedOf();
    expect(keepOwners(merged, [], rows, new Set())).toEqual(["m3"]);
    expect(merged.get("m3")?.row["role"]).toBe("OWNER");
    // Una cuenta desactivada o de invitado, solo si no hay nadie más.
    expect(keepOwners(mergedOf(), [], rows, new Set(), new Set(["u3"]))).toEqual(["m4"]);
  });

  it("RF-NUC-17 · RF-NUC-35: si en fogarr ya manda alguien, nadie asciende", () => {
    const merged = mergedOf();
    expect(keepOwners(merged, [member({ id: "solo_fogarr", role: "OWNER" })], rows, new Set())).toEqual([]);
    expect(merged.get("m3")?.row["role"]).toBe("ADMIN");
  });
});

describe("settleTagNames", () => {
  const tag = (id: string, name: string, householdId = "h1"): Row => ({ id, householdId, name, nameNormalized: name.toLowerCase(), color: null, updatedAt: OLD });
  const mergedOf = (...rows: Row[]) => new Map(rows.map((row): [string, Merged] => [row.id, { row: { ...row }, kept: [], baseline: {} }]));

  it("RF-GAS-59 CA2 (etiquetas): una nueva que se llama como otra de fogarr no se crea y la sustituye esa; en otro hogar, sí", () => {
    const merged = mergedOf(tag("t2", "Viaje"), tag("t3", "Viaje", "h2"));
    expect([...settleTagNames(merged, [tag("mia", "viaje")])]).toEqual([["t2", "mia"]]);
    expect([...merged.keys()]).toEqual(["t3"]);
  });

  it("RF-GAS-59 CA2 (etiquetas): la que ya está conserva su nombre si el que le toca lo tiene otra, y lo recuerda como de fogarr", () => {
    const merged = mergedOf(tag("t1", "Cenas"));
    expect(settleTagNames(merged, [tag("t1", "Café"), tag("mia", "Cenas")]).size).toBe(0);
    expect(merged.get("t1")?.row).toMatchObject({ name: "Café", nameNormalized: "café" });
    expect(merged.get("t1")?.kept).toMatchObject([{ table: "expenses_tag", id: "t1", field: "name" }]);
    // Con el nombre libre, llega el de killbill.
    const free = mergedOf(tag("t1", "Cenas"));
    settleTagNames(free, [tag("t1", "Café")]);
    expect(free.get("t1")?.row["name"]).toBe("Cenas");
  });
});
