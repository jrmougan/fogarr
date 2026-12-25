import { describe, expect, it } from "@jest/globals";
import { item } from "./fixtures";
import { assignableMembers, itemSections, listPermissions, showMineFilter, typesInUse, type HouseholdFacts } from "./view";

const ALL = ["lists.list.read", "lists.list.create", "lists.list.update", "lists.list.delete", "lists.item.create", "lists.item.check", "lists.item.update", "lists.item.delete"];
const household = (overrides: Partial<HouseholdFacts> = {}): HouseholdFacts => ({ type: "HOME", status: "ACTIVE", member: { id: "m-ana", role: "MEMBER" }, permissions: ALL, ...overrides });
const list = { type: "SHOPPING", archivedAt: null, visibility: "HOUSEHOLD", ownerMemberId: null, createdByMemberId: "m-ana", sharedWithMemberIds: [] };

describe("RF-LIS-14 CA5: agrupación por pasillo en la aplicación", () => {
  const items = [
    item({ id: "x", name: "Detergente", aisleKey: "household_hygiene", sortOrder: 1 }),
    item({ id: "y", name: "Pan", aisleKey: "bakery", sortOrder: 2, isChecked: true }),
    item({ id: "z", name: "Baguette", aisleKey: "bakery", sortOrder: 5 }),
    item({ id: "w", name: "Algo", aisleKey: null, sortOrder: 3 }),
    item({ id: "v", name: "Manzanas", aisleKey: "produce", sortOrder: 4 }),
  ];

  it("un grupo por pasillo en el orden del vocabulario, «Sin pasillo» al final y los marcados al final de su grupo", () => {
    const { sections, visibleCount } = itemSections(items, { listType: "SHOPPING", memberId: "m-ana", filter: "all" });
    expect(sections.map((section) => section.key)).toEqual(["produce", "bakery", "household_hygiene", "none"]);
    expect(sections.map((section) => section.titleKey)).toEqual(["lists.aisle.produce", "lists.aisle.bakery", "lists.aisle.household_hygiene", "lists.aisle.none"]);
    expect(sections[1]?.items.map((entry) => entry.id)).toEqual(["z", "y"]);
    expect(visibleCount).toBe(5);
  });

  it("sin cabeceras si solo hay «Sin pasillo» o la lista no tiene pasillos; lo oculto («Deshacer») no se pinta", () => {
    const plain = itemSections([item({ id: "a", name: "A" })], { listType: "SHOPPING", memberId: "m-ana", filter: "all" });
    expect(plain.sections).toEqual([{ key: "none", titleKey: null, items: [expect.objectContaining({ id: "a" })] }]);
    const todo = itemSections(items, { listType: "TODO", memberId: "m-ana", filter: "all", hidden: new Set(["x"]) });
    expect(todo.sections).toHaveLength(1);
    expect(todo.sections[0]?.titleKey).toBeNull();
    expect(todo.visibleCount).toBe(4);
  });

  it("RF-LIS-15 CA3: «Lo mío» enseña lo asignado a mí y lo no asignado; «Solo asignado a mí», solo lo mío", () => {
    const mixed = [item({ id: "a", name: "A", assignedToMemberId: "m-ana" }), item({ id: "b", name: "B", assignedToMemberId: "m-dani" }), item({ id: "c", name: "C" })];
    expect(itemSections(mixed, { listType: "TODO", memberId: "m-ana", filter: "mine" }).visibleCount).toBe(2);
    expect(itemSections(mixed, { listType: "TODO", memberId: "m-ana", filter: "onlyMine" }).visibleCount).toBe(1);
    expect(showMineFilter("HOME", mixed)).toBe(true);
    expect(showMineFilter("PERSONAL", mixed)).toBe(false);
  });
});

describe("permisos de la pantalla (solo ocultan: decide el servidor)", () => {
  it("pregunta 4: LIMITED añade y marca, pero no edita ni borra", () => {
    const limited = listPermissions(household({ member: { id: "m-ana", role: "LIMITED" }, permissions: ["lists.list.read", "lists.item.create", "lists.item.check"] }), list);
    expect(limited).toMatchObject({ add: true, check: true, edit: false, remove: false, editList: false, deleteList: false });
  });

  it("RF-LIS-03 CA2, RF-LIS-32: archivada, en un hogar archivado o de un tipo desconocido, solo lectura", () => {
    expect(listPermissions(household(), { ...list, archivedAt: "2026-12-01T00:00:00.000Z" })).toMatchObject({ writable: false, add: false, check: false, editList: true });
    expect(listPermissions(household({ status: "ARCHIVED" }), list)).toMatchObject({ writable: false, editList: false, deleteList: false });
    expect(listPermissions(household(), { ...list, type: "RECIPES" }).writable).toBe(false);
    expect(listPermissions(household({ status: "SETTLING" }), list).writable).toBe(true);
  });

  it("RF-LIS-03 CA4, RF-LIS-02 CA2 y CA4: MEMBER borra solo lo suyo; la visibilidad no se ofrece en el hogar personal", () => {
    expect(listPermissions(household(), { ...list, createdByMemberId: "m-dani" }).deleteList).toBe(false);
    expect(listPermissions(household({ member: { id: "m-ana", role: "ADMIN" } }), { ...list, createdByMemberId: "m-dani" }).deleteList).toBe(true);
    expect(listPermissions(household(), list).changeVisibility).toBe(true);
    expect(listPermissions(household({ type: "PERSONAL" }), list).changeVisibility).toBe(false);
  });

  it("RF-LIS-15 CA2: en una lista privada solo se asigna a su propietario; nunca a invitados ni a quien se fue", () => {
    const members = [
      { id: "m-ana", status: "ACTIVE", role: "MEMBER" },
      { id: "m-dani", status: "ACTIVE", role: "MEMBER" },
      { id: "m-gue", status: "ACTIVE", role: "GUEST" },
      { id: "m-ido", status: "LEFT", role: "MEMBER" },
    ];
    expect(assignableMembers(members, list).map((member) => member.id)).toEqual(["m-ana", "m-dani"]);
    expect(assignableMembers(members, { ...list, visibility: "PRIVATE", ownerMemberId: "m-ana" }).map((member) => member.id)).toEqual(["m-ana"]);
  });

  it("apartado 6.1: el filtro por tipo solo ofrece los tipos con alguna lista (lo desconocido cuenta como «Otras»)", () => {
    expect(typesInUse([{ type: "TODO" }, { type: "SHOPPING" }, { type: "RECIPES" }])).toEqual(["SHOPPING", "TODO", "GENERIC"]);
  });
});
