import { applyPlan, entitiesOf, initialSyncState, nextSyncRequest, planSyncPage, restartSnapshot, type ReplicaPage, type ReplicaRows, type SyncState } from "@fogarr/core/lib/replica";
import { describe, expect, it } from "vitest";
import { autoAssignAisle } from "./aisles";
import { mergeOrder, sortByOrder } from "./ordering";
import {
  confirmListsWrite,
  listIndex,
  listSnapshotOf,
  listsReplicaFrom,
  listsWritesOf,
  parseListsChange,
  parseListsWrite,
  projectLists,
  targetOf,
  type ListsReplica,
  type ListsWrite,
  type QueuedListsWrite,
} from "./replica";
import type { ListItem, ListSnapshot, ListSummary, SyncList } from "./types";

const at = (second: number) => new Date(Date.UTC(2026, 11, 20, 10, 0, second)).toISOString();
const NOW = at(1_000);
const context = { memberId: "ana", now: NOW };

const list = (id: string, values: Partial<SyncList> = {}): SyncList => ({
  id,
  type: "SHOPPING",
  name: id,
  description: null,
  icon: null,
  color: null,
  visibility: "HOUSEHOLD",
  ownerMemberId: null,
  createdByMemberId: "ana",
  sortOrder: 1,
  revision: 5,
  archivedAt: null,
  createdAt: at(0),
  updatedAt: at(0),
  sharedWithMemberIds: [],
  ...values,
});
const item = (id: string, values: Partial<ListItem> = {}): ListItem => ({
  id,
  listId: "compra",
  name: id,
  quantity: null,
  unit: null,
  note: null,
  aisleKey: null,
  isChecked: false,
  checkedByMemberId: null,
  checkedAt: null,
  assignedToMemberId: null,
  sortOrder: 1,
  createdByMemberId: "ana",
  createdAt: at(0),
  updatedAt: at(0),
  sectionId: null,
  url: null,
  estimatedPriceCents: null,
  photoAttachmentId: null,
  dueDate: null,
  ...values,
});
const queued = (procedure: string, input: object, status: QueuedListsWrite["status"] = "PENDING"): QueuedListsWrite => ({
  householdId: "h1",
  procedure: `lists.${procedure}`,
  input: { householdId: "h1", ...input },
  status,
});
const onItem = (itemId: string, rest: object = {}) => ({ listId: "compra", itemId, ...rest });
const view = (replica: ListsReplica, ...entries: QueuedListsWrite[]) => projectLists(replica, listsWritesOf(entries, "h1"), context);
const snapshot = (replica: ListsReplica, ...entries: QueuedListsWrite[]): ListSnapshot => listSnapshotOf(view(replica, ...entries), "compra") as ListSnapshot;
const ids = (value: ListSnapshot) => value.items.map((entry) => entry.id);
const writeOf = (entry: QueuedListsWrite) => parseListsWrite(entry) as ListsWrite;

const base: ListsReplica = {
  lists: [list("compra")],
  items: [item("pan", { sortOrder: 1 }), item("leche", { sortOrder: 2, quantity: "2", note: "entera" }), item("sal", { sortOrder: 3 })],
};

describe("RF-LIS-17 (aplicación, lógica pura): datos replicados", () => {
  it("RF-LIS-17 (aplicación, lógica pura): un campo o un valor de un servidor más nuevo no rompe nada; lo que no valida se descarta solo", () => {
    expect(parseListsChange("list", { ...list("a"), type: "RECIPE", visibility: "GROUP", futuro: 1 })).toEqual({
      entityType: "list",
      data: list("a", { type: "RECIPE", visibility: "GROUP" }),
    });
    expect(parseListsChange("listItem", { ...item("a"), futuro: 1 })?.data).toEqual(item("a"));
    expect(parseListsChange("listItem", { id: "a" })).toBeNull();
    expect(parseListsChange("listItem", undefined)).toBeNull();
    expect(parseListsChange("listSection", { id: "a" })).toBeNull();
    expect(parseListsChange("toString", {})).toBeNull();
    expect(listsReplicaFrom([{ entityType: "list", data: list("a") }, { entityType: "list", data: null }, { entityType: "listItem", data: item("b") }])).toEqual({
      lists: [list("a")],
      items: [item("b")],
      sections: [],
    });
  });

  it("RF-LIS-17 CA1 (aplicación, lógica pura): índice con los recuentos calculados en local, activas y archivadas, en su orden", () => {
    const replica: ListsReplica = {
      lists: [list("b", { sortOrder: 2 }), list("a", { sortOrder: 2, createdAt: at(1) }), list("compra"), list("vieja", { archivedAt: at(3) }), list("tareas", { type: "TODO", sortOrder: 9 })],
      items: [
        item("1", { assignedToMemberId: "luis" }),
        item("2", { assignedToMemberId: "ana" }),
        item("3", { assignedToMemberId: "ana", isChecked: true }),
        item("4", { assignedToMemberId: "ana" }),
        item("5", { assignedToMemberId: "eva", isChecked: true }),
        item("huerfano", { listId: "desconocida" }),
      ],
    };
    const index = listIndex(view(replica));
    expect(index.map((entry) => entry.id)).toEqual(["compra", "b", "a", "tareas"]);
    expect(index[0]).toEqual({ ...list("compra"), itemCount: 5, checkedCount: 2, myPendingCount: 2, pendingAssigneeIds: ["ana", "luis"] });
    expect(index[1]).toMatchObject({ itemCount: 0, pendingAssigneeIds: [] });
    expect(listIndex(view(replica), { archived: true }).map((entry) => entry.id)).toEqual(["vieja"]);
    expect(listIndex(view(replica), { type: "TODO" }).map((entry) => entry.id)).toEqual(["tareas"]);
  });

  it("RF-LIS-17 CA1 (aplicación, lógica pura): el detalle ordena por sortOrder, createdAt e id; sin la lista no hay detalle ni elementos huérfanos", () => {
    const replica: ListsReplica = { lists: [list("compra")], items: [item("z", { sortOrder: 2 }), item("b"), item("a"), item("c", { createdAt: at(-1) })] };
    expect(snapshot(replica)).toMatchObject({ revision: 5, sections: [], list: { itemCount: 4 } });
    expect(ids(snapshot(replica))).toEqual(["c", "a", "b", "z"]);
    expect(listSnapshotOf(view({ lists: [], items: replica.items }), "compra")).toBeNull();
  });
});

describe("RF-LIS-18 (aplicación, lógica pura): la cola sobre la réplica", () => {
  it("RF-LIS-18 CA1 (aplicación, lógica pura): un alta y lo que se hace después con ella se encadenan sin el servidor", () => {
    const result = snapshot(
      base,
      queued("items.create", { listId: "compra", id: "nuevo", name: "  Tomate   frito ", quantity: "1,50", unit: " kg " }),
      queued("items.check", onItem("nuevo")),
      queued("items.update", onItem("nuevo", { note: "del bueno" })),
    );
    expect(result.items.at(-1)).toEqual(
      item("nuevo", {
        name: "Tomate frito",
        quantity: "1.5",
        unit: "kg",
        note: "del bueno",
        aisleKey: "pantry",
        isChecked: true,
        checkedByMemberId: "ana",
        checkedAt: NOW,
        sortOrder: 4,
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
    expect(result.list).toMatchObject({ itemCount: 4, checkedCount: 1 });
  });

  it("RF-LIS-18 CA2 (aplicación, lógica pura): un alta que ya ha llegado por la sincronización no se duplica ni pisa lo que cambió después", () => {
    const result = view(base, queued("items.create", { listId: "compra", id: "leche", name: "otra cosa" }));
    expect(listSnapshotOf(result, "compra")).toEqual(snapshot(base));
    expect([...result.pendingItemIds]).toEqual(["leche"]);
  });

  it("RF-LIS-18 CA3 (aplicación, lógica pura): la edición es campo a campo sobre lo último del servidor", () => {
    const edit = queued("items.update", onItem("leche", { note: "desnatada" }));
    const changed: ListsReplica = { ...base, items: base.items.map((entry) => (entry.id === "leche" ? { ...entry, quantity: "6" } : entry)) };
    expect(snapshot(changed, edit).items[1]).toMatchObject({ quantity: "6", note: "desnatada", unit: null });
    expect(snapshot(base, queued("items.update", onItem("leche", { quantity: null, note: " " }))).items[1]).toMatchObject({ quantity: null, note: null });
  });

  it("RF-LIS-23, RF-LIS-18 CA3 (aplicación, lógica pura): la fecha de una tarea se pinta al añadirla, cambiarla y quitarla, y editar otra cosa no la toca", () => {
    const create = queued("items.create", { listId: "compra", id: "itv", name: "Pedir cita", dueDate: "2026-12-31" });
    const dueOf = (...entries: QueuedListsWrite[]) => snapshot(base, create, ...entries).items.at(-1)?.dueDate;
    expect(dueOf()).toBe("2026-12-31");
    expect(dueOf(queued("items.update", onItem("itv", { note: "por la mañana" })))).toBe("2026-12-31");
    expect(dueOf(queued("items.update", onItem("itv", { dueDate: "2027-01-02" })))).toBe("2027-01-02");
    expect(dueOf(queued("items.update", onItem("itv", { dueDate: null })))).toBeNull();
    // Lo guardado antes de que existiera la fecha no la tiene, y se puede poner igual.
    const { dueDate: _, ...old } = item("vieja");
    const result = snapshot({ ...base, items: [old] }, queued("items.update", { listId: "compra", itemId: "vieja", dueDate: "2026-12-30" }));
    expect(result.items[0]?.dueDate).toBe("2026-12-30");
  });

  it("RF-LIS-26 (aplicación, lógica pura): con quién se comparte una lista llega con ella; de un servidor anterior, con nadie", () => {
    const shared = list("compra", { visibility: "RESTRICTED", sharedWithMemberIds: ["luis"] });
    expect(listsReplicaFrom([{ entityType: "list", data: shared }]).lists[0]?.sharedWithMemberIds).toEqual(["luis"]);
    const { sharedWithMemberIds: _, ...old } = list("compra");
    expect(listsReplicaFrom([{ entityType: "list", data: old }]).lists[0]?.sharedWithMemberIds).toEqual([]);
  });

  it("RF-LIS-18 CA3 (aplicación, lógica pura): un borrado gana: editar, marcar o borrar lo que ya no existe no hace nada", () => {
    const result = view(
      base,
      queued("items.check", onItem("pan")),
      queued("items.delete", onItem("pan")),
      queued("items.update", onItem("pan", { name: "Pan" })),
      queued("items.check", onItem("borrado")),
      queued("items.delete", onItem("borrado")),
    );
    expect(ids(listSnapshotOf(result, "compra") as ListSnapshot)).toEqual(["leche", "sal"]);
    expect(result.pendingItemIds.size).toBe(0);
    expect([...result.pendingListIds]).toEqual(["compra"]);
  });

  it("RF-LIS-10 CA1 (aplicación, lógica pura): marcar lo que otro ya marcó conserva su autor y su fecha", () => {
    const replica: ListsReplica = { ...base, items: [item("pan", { isChecked: true, checkedByMemberId: "luis", checkedAt: at(3) })] };
    expect(snapshot(replica, queued("items.check", onItem("pan"))).items).toEqual(replica.items);
    expect(snapshot(replica, queued("items.uncheck", onItem("pan"))).items[0]).toMatchObject({ isChecked: false, checkedByMemberId: null, checkedAt: null });
  });

  it("RF-LIS-14 CA1 y CA4 (aplicación, lógica pura): el pasillo se asigna como en el servidor", () => {
    const create = (input: object, replica = base) => snapshot(replica, queued("items.create", { listId: "compra", id: "n", name: "Leche", ...input })).items.at(-1)?.aisleKey;
    expect([create({}), create({ aisleKey: null }), create({ aisleKey: "" }), create({ aisleKey: "other" })]).toEqual(["dairy_eggs", null, null, "other"]);
    expect(create({}, { lists: [list("compra", { type: "TODO" })], items: [] })).toBeNull();

    const rename = (aisleKey: string | null, input: object) =>
      snapshot({ lists: base.lists, items: [item("x", { name: "Cosa", aisleKey })] }, queued("items.update", onItem("x", input))).items[0]?.aisleKey;
    expect(rename(null, { name: "Leche" })).toBe("dairy_eggs");
    expect(rename("bakery", { name: "Leche" })).toBe("bakery");
    expect(rename(null, { name: "Leche", aisleKey: null })).toBeNull();
  });

  it("RF-LIS-13 CA1 (aplicación, lógica pura): reordenar con un estado desfasado deja al final lo que no se incluyó", () => {
    const result = view(base, queued("items.reorder", { listId: "compra", order: ["sal", "borrado", "pan"] }));
    const { items } = listSnapshotOf(result, "compra") as ListSnapshot;
    expect(items.map((entry) => [entry.id, entry.sortOrder])).toEqual([["sal", 1], ["pan", 2], ["leche", 3]]);
    expect(result.pendingItemIds.size).toBe(0);
    expect([...result.pendingListIds]).toEqual(["compra"]);
  });

  it("RF-LIS-04 CA2 (aplicación, lógica pura): reordenar listas solo mueve las activas e ignora las desconocidas", () => {
    const replica: ListsReplica = { lists: [list("a", { sortOrder: 1 }), list("b", { sortOrder: 2 }), list("c", { sortOrder: 3 }), list("vieja", { sortOrder: 7, archivedAt: at(1) })], items: [] };
    const result = view(replica, queued("lists.reorder", { order: ["c", "vieja", "ajena", "a"] }));
    expect(listIndex(result).map((entry) => [entry.id, entry.sortOrder])).toEqual([["c", 1], ["a", 2], ["b", 3]]);
    expect(listIndex(result, { archived: true })[0]?.sortOrder).toBe(7);
  });

  it("RF-LIS-18 CA3 (aplicación, lógica pura): no se pinta lo fallido, lo de otro hogar, lo de otra forma ni lo de una lista archivada o que no está", () => {
    const check = queued("items.check", onItem("pan"));
    expect(listsWritesOf([{ ...check, status: "FAILED" }, { ...check, householdId: "h2" }, { ...check, input: { listId: "compra" } }, { ...check, procedure: "expenses.expenses.create" }], "h1")).toEqual([]);
    expect(listsWritesOf([{ ...check, status: "SENDING" }], "h1")).toHaveLength(1);

    const archived: ListsReplica = { ...base, lists: [list("compra", { archivedAt: at(1) })] };
    expect(snapshot(archived, check, queued("items.create", { listId: "compra", id: "n", name: "n" }))).toEqual(snapshot(archived));
    const elsewhere = view(base, queued("items.create", { listId: "otra", id: "n", name: "n" }));
    expect(listIndex(elsewhere)).toEqual(listIndex(view(base)));
    expect(elsewhere.pendingListIds.size).toBe(0);
  });
});

describe("RF-LIS-18 (aplicación, lógica pura): confirmación", () => {
  const confirm = (entry: QueuedListsWrite, result: unknown, replica = base) => {
    const write = writeOf(entry);
    const target = targetOf(write);
    return confirmListsWrite(
      { list: replica.lists.find((row) => row.id === target.listId) ?? null, item: replica.items.find((row) => row.id === target.itemId) ?? null },
      write,
      result,
      context,
    );
  };
  const nothing = { upsert: null, deleteId: null, keepUntilSync: false };
  const create = queued("items.create", { listId: "compra", id: "n", name: "n" });
  const saved = item("n", { sortOrder: 4, updatedAt: at(9) });

  it("RF-LIS-18 CA2 (aplicación, lógica pura): un alta o una edición confirmada entra como la dejó el servidor", () => {
    expect(confirm(create, { item: saved, revision: 6 })).toEqual({ ...nothing, upsert: saved });
    const edited = item("pan", { note: "x", updatedAt: at(9) });
    expect(confirm(queued("items.update", onItem("pan", { note: "x" })), { item: edited, revision: 6 })).toEqual({ ...nothing, upsert: edited });
  });

  it("RF-LIS-18 CA2 (aplicación, lógica pura): una respuesta que no es posterior a lo replicado no cambia nada", () => {
    for (const revision of [4, 5]) {
      expect(confirm(create, { item: saved, revision })).toEqual(nothing);
      expect(confirm(queued("items.delete", onItem("pan")), { deleted: true, revision })).toEqual(nothing);
      expect(confirm(queued("items.check", onItem("pan")), { changed: true, isChecked: true, revision })).toEqual(nothing);
      expect(confirm(queued("items.reorder", { listId: "compra", order: ["sal"] }), { reordered: 3, revision })).toEqual(nothing);
    }
  });

  it("RF-LIS-18 CA2 (aplicación, lógica pura): tampoco si la lista ya no está, si lo replicado es más nuevo o si la respuesta no se entiende", () => {
    expect(confirm(create, { item: saved, revision: 6 }, { lists: [], items: [] })).toEqual(nothing);
    const newer: ListsReplica = { ...base, items: [item("pan", { updatedAt: at(10) })] };
    expect(confirm(queued("items.update", onItem("pan", { note: "x" })), { item: item("pan", { updatedAt: at(9) }), revision: 6 }, newer)).toEqual(nothing);
    expect(confirm(create, { item: { id: "n" }, revision: 6 })).toEqual(nothing);
    expect(confirm(create, null)).toEqual(nothing);
  });

  it("RF-LIS-10 CA1 (aplicación, lógica pura): un marcado propio lleva autor; con `changed: false` lo hizo otro y no se sabe quién", () => {
    const check = queued("items.check", onItem("pan"));
    expect(confirm(check, { changed: true, isChecked: true, revision: 6 }).upsert).toEqual(item("pan", { isChecked: true, checkedByMemberId: "ana", checkedAt: NOW }));
    expect(confirm(check, { changed: false, isChecked: true, revision: 6 }).upsert).toEqual(item("pan", { isChecked: true }));
    const done: ListsReplica = { ...base, items: [item("pan", { isChecked: true, checkedByMemberId: "luis", checkedAt: at(2) })] };
    expect(confirm(check, { changed: false, isChecked: true, revision: 6 }, done)).toEqual(nothing);
    expect(confirm(queued("items.check", onItem("borrado")), { changed: true, isChecked: true, revision: 6 })).toEqual(nothing);
  });

  it("RF-LIS-18 CA2 (aplicación, lógica pura): un borrado confirmado quita el elemento si aún está", () => {
    expect(confirm(queued("items.delete", onItem("pan")), { deleted: true, revision: 6 })).toEqual({ ...nothing, deleteId: "pan" });
    expect(confirm(queued("items.delete", onItem("borrado")), { deleted: true, revision: 6 })).toEqual(nothing);
  });

  it("RF-LIS-13, RF-LIS-04 (aplicación, lógica pura): una reordenación confirmada se sigue pintando, sin contar como pendiente, hasta sincronizar", () => {
    const reorder = queued("items.reorder", { listId: "compra", order: ["sal"] });
    expect(confirm(reorder, { reordered: 3, revision: 6 })).toEqual({ ...nothing, keepUntilSync: true });
    expect(confirm(queued("lists.reorder", { order: ["compra"] }), { reordered: 1 })).toEqual({ ...nothing, keepUntilSync: true });
    const sent = view(base, { ...reorder, status: "SENT" });
    expect(ids(listSnapshotOf(sent, "compra") as ListSnapshot)).toEqual(["sal", "pan", "leche"]);
    expect(sent.pendingListIds.size + sent.pendingItemIds.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------
// Contra un servidor simulado: las reglas de `apps/server/src/modules/lists/server` y el registro
// de cambios del núcleo, con la lista anotada ANTES que sus elementos en cada escritura.

/** Generador pseudoaleatorio de semilla fija (mulberry32). */
function random(seed: number) {
  let value = seed;
  const next = () => {
    value = (value + 0x6d2b79f5) | 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (max: number) => Math.floor(next() * max);
  return { int, chance: (probability: number) => next() < probability, pick: <T>(values: readonly T[]): T => values[int(values.length)] as T };
}

type Reply = { status: number; result?: unknown };
type Ref = readonly ["list" | "listItem", string];

class FakeServer {
  readonly lists = new Map<string, SyncList>();
  readonly items = new Map<string, ListItem>();
  private log: { revision: number; ref: Ref; audience: string | null }[] = [];
  private revision = 0;
  private floor = 0;
  private clock = 0;

  private sees(member: string, row: SyncList | undefined): row is SyncList {
    return row !== undefined && (row.visibility === "HOUSEHOLD" || row.ownerMemberId === member);
  }
  private record(audience: string | null, refs: readonly Ref[]): void {
    for (const ref of refs) this.log.push({ revision: (this.revision += 1), ref, audience });
  }
  private itemsOf(listId: string): ListItem[] {
    return sortByOrder([...this.items.values()].filter((row) => row.listId === listId));
  }
  private bump(row: SyncList, refs: readonly Ref[]): number {
    const revision = row.revision + 1;
    this.lists.set(row.id, { ...row, revision });
    this.record(row.ownerMemberId, [["list", row.id], ...refs]);
    return revision;
  }

  createList(member: string, id: string): void {
    const now = at((this.clock += 1));
    this.lists.set(id, list(id, { sortOrder: this.lists.size + 1, revision: 1, createdByMemberId: member, createdAt: now, updatedAt: now }));
    this.record(null, [["list", id]]);
  }
  deleteList(id: string): void {
    const row = this.lists.get(id);
    if (!row) return;
    const children = this.itemsOf(id);
    this.lists.delete(id);
    for (const child of children) this.items.delete(child.id);
    this.record(row.ownerMemberId, [["list", id], ...children.map((child) => ["listItem", child.id] as const)]);
  }
  changeList(id: string, change: Partial<SyncList>): void {
    const row = this.lists.get(id);
    if (!row) return;
    this.lists.set(id, { ...row, ...change, revision: row.revision + 1 });
    // Al cambiar la visibilidad, la lista y todos sus elementos, para quienes la veían o la ven.
    const children = "visibility" in change ? this.itemsOf(id).map((child) => ["listItem", child.id] as const) : [];
    this.record("visibility" in change ? null : row.ownerMemberId, [["list", id], ...children]);
  }
  expire(): void {
    this.floor = this.revision;
    this.log = [];
  }

  write(member: string, { procedure, input }: ListsWrite): Reply {
    const now = at((this.clock += 1));
    if (procedure === "lists.lists.reorder") {
      const active = sortByOrder([...this.lists.values()].filter((row) => row.archivedAt === null && this.sees(member, row)));
      const order = mergeOrder(active.map((row) => row.id), input.order);
      order.forEach((id, index) => {
        const row = this.lists.get(id) as SyncList;
        if (row.sortOrder === index + 1) return;
        this.lists.set(id, { ...row, sortOrder: index + 1 });
        this.record(row.ownerMemberId, [["list", id]]);
      });
      return { status: 200, result: { reordered: order.length } };
    }
    const row = this.lists.get(input.listId);
    if (!this.sees(member, row)) return { status: 404 };
    if (row.archivedAt !== null) return { status: 409 };
    if (procedure === "lists.items.create") {
      const existing = this.items.get(input.id);
      if (existing) return existing.listId === row.id && existing.name === input.name ? { status: 201, result: { item: existing, revision: row.revision } } : { status: 409 };
      const sortOrder = Math.max(0, ...this.itemsOf(row.id).map((other) => other.sortOrder)) + 1;
      const created = item(input.id, { listId: row.id, name: input.name, aisleKey: autoAssignAisle(input.name), sortOrder, createdByMemberId: member, createdAt: now, updatedAt: now });
      this.items.set(input.id, created);
      return { status: 201, result: { item: created, revision: this.bump(row, [["listItem", input.id]]) } };
    }
    if (procedure === "lists.items.reorder") {
      const current = this.itemsOf(row.id);
      const order = mergeOrder(current.map((other) => other.id), input.order);
      const moved = order.filter((id, index) => this.items.get(id)?.sortOrder !== index + 1);
      for (const id of moved) this.items.set(id, { ...(this.items.get(id) as ListItem), sortOrder: order.indexOf(id) + 1, updatedAt: now });
      return { status: 200, result: { reordered: order.length, revision: moved.length > 0 ? this.bump(row, moved.map((id) => ["listItem", id] as const)) : row.revision } };
    }
    const existing = this.items.get(input.itemId);
    if (!existing || existing.listId !== row.id) return { status: 404 };
    const refs = [["listItem", existing.id]] as const;
    if (procedure === "lists.items.delete") {
      this.items.delete(existing.id);
      return { status: 200, result: { deleted: true, revision: this.bump(row, refs) } };
    }
    if (procedure === "lists.items.update") {
      const note = input.note ?? null;
      if (note === existing.note) return { status: 200, result: { item: existing, revision: row.revision } };
      const updated = { ...existing, note, updatedAt: now };
      this.items.set(existing.id, updated);
      return { status: 200, result: { item: updated, revision: this.bump(row, refs) } };
    }
    const isChecked = procedure === "lists.items.check";
    if (existing.isChecked === isChecked) return { status: 200, result: { changed: false, isChecked, revision: row.revision } };
    this.items.set(existing.id, { ...existing, isChecked, checkedByMemberId: isChecked ? member : null, checkedAt: isChecked ? now : null, updatedAt: now });
    return { status: 200, result: { changed: true, isChecked, revision: this.bump(row, refs) } };
  }

  private visible(member: string, [entityType, id]: Ref): unknown {
    const child = this.items.get(id);
    const row = this.lists.get(entityType === "list" ? id : (child?.listId ?? ""));
    return this.sees(member, row) ? (entityType === "list" ? row : child) : undefined;
  }
  pull(member: string, request: { since?: number; cursor?: string }, limit: number): ReplicaPage {
    const changeOf = (ref: Ref): ReplicaPage["changes"][number] => {
      const data = this.visible(member, ref);
      return { entityType: ref[0], id: ref[1], ...(data === undefined ? { op: "DELETE" } : { op: "UPSERT", data }) };
    };
    const { since } = request;
    if (request.cursor !== undefined || since === undefined || since < this.floor || since > this.revision) {
      const [revision, after] = request.cursor === undefined ? [this.revision, ""] : (JSON.parse(request.cursor) as [number, string]);
      const refs: Ref[] = [...[...this.lists.keys()].sort().map((id) => ["list", id] as const), ...[...this.items.keys()].sort().map((id) => ["listItem", id] as const)];
      const rest = refs.filter((ref) => this.visible(member, ref) !== undefined && ref.join("/") > after);
      const chunk = rest.slice(0, limit);
      const nextCursor = rest.length > limit ? JSON.stringify([revision, chunk.at(-1)?.join("/")]) : null;
      return { revision, reset: true, hasMore: nextCursor !== null, nextCursor, changes: chunk.map(changeOf) };
    }
    const rows = this.log.filter((entry) => entry.revision > since && (entry.audience === null || entry.audience === member));
    const hasMore = rows.length > limit;
    const chunk = rows.slice(0, limit);
    return { revision: hasMore ? (chunk.at(-1)?.revision ?? since) : this.revision, reset: false, hasMore, nextCursor: null, changes: chunk.map((entry) => changeOf(entry.ref)) };
  }

  /** Lo que responderían `lists.list` y `lists.get`, contado aparte de la proyección. */
  read(member: string, archived: boolean): { index: ListSummary[]; details: ListSnapshot[] } {
    const lists = sortByOrder([...this.lists.values()].filter((row) => this.sees(member, row) && (row.archivedAt !== null) === archived));
    const index = lists.map((row): ListSummary => {
      const summary: ListSummary = { ...row, itemCount: 0, checkedCount: 0, myPendingCount: 0, pendingAssigneeIds: [] };
      for (const child of this.itemsOf(row.id)) {
        summary.itemCount += 1;
        if (child.isChecked) summary.checkedCount += 1;
      }
      return summary;
    });
    return { index, details: index.map((row) => ({ list: row, items: this.itemsOf(row.id), sections: [], revision: row.revision })) };
  }
}

/** Un teléfono: réplica, estado y cola, como los llevará la aplicación. */
class Phone {
  rows: ReplicaRows = new Map();
  state: SyncState;
  queue: QueuedListsWrite[] = [];
  /** Reordenaciones confirmadas que esperan a un ciclo empezado después. */
  private sent: QueuedListsWrite[] = [];
  private covered: QueuedListsWrite[] = [];
  private inRound = false;

  constructor(readonly member: string) {
    this.state = initialSyncState(member);
  }
  replica(): ListsReplica {
    return listsReplicaFrom(this.rows.values());
  }
  view(now = NOW) {
    return projectLists(this.replica(), listsWritesOf([...this.sent, ...this.queue], "h1"), { memberId: this.member, now });
  }
  read(archived: boolean): { index: ListSummary[]; details: (ListSnapshot | null)[] } {
    const current = this.view();
    const index = listIndex(current, { archived });
    return { index, details: index.map((row) => listSnapshotOf(current, row.id)) };
  }
  /** Una página. Devuelve si el ciclo ha terminado. */
  pull(server: FakeServer, limit: number): boolean {
    if (!this.inRound) this.covered = [...this.sent];
    this.inRound = true;
    const plan = planSyncPage(this.state, server.pull(this.member, nextSyncRequest(this.state), limit), ["list", "listItem"]);
    expect(plan.incoherent).toBe(false);
    applyPlan(this.rows, plan);
    this.state = JSON.parse(JSON.stringify(plan.state)) as SyncState;
    if (plan.done) {
      this.inRound = false;
      this.sent = this.sent.filter((entry) => !this.covered.includes(entry));
    }
    return plan.done;
  }
  settle(entry: QueuedListsWrite, reply: Reply): void {
    this.queue = this.queue.filter((other) => other !== entry);
    if (reply.status >= 400) return;
    const write = writeOf(entry);
    const { listId, itemId } = targetOf(write);
    const listRow = this.rows.get(`list\u0000${listId}`);
    const itemRow = this.rows.get(`listItem\u0000${itemId}`);
    const { upsert, deleteId, keepUntilSync } = confirmListsWrite(
      { list: (listRow?.data as SyncList | undefined) ?? null, item: (itemRow?.data as ListItem | undefined) ?? null },
      write,
      reply.result,
      { memberId: this.member, now: NOW },
    );
    if (upsert) this.rows.set(`listItem\u0000${upsert.id}`, { entityType: "listItem", id: upsert.id, data: upsert, generation: Math.max(listRow?.generation ?? 0, itemRow?.generation ?? 0) });
    if (deleteId) this.rows.delete(`listItem\u0000${deleteId}`);
    if (keepUntilSync) this.sent.push({ ...entry, status: "SENT" });
  }
}

/** Sin los instantes: hasta confirmar, son los del teléfono. */
const withoutInstants = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, inner: unknown) => (["createdAt", "updatedAt", "checkedAt"].includes(key) ? undefined : inner)));

describe("RF-LIS-18 (aplicación, lógica pura): convergencia", () => {
  it("RF-LIS-18 CA2 (aplicación, lógica pura): vaciar la cola no cambia lo que se ve, ni al confirmar cada escritura ni al sincronizar", () => {
    const server = new FakeServer();
    server.createList("ana", "compra");
    server.createList("ana", "casa");
    const phone = new Phone("ana");
    phone.pull(server, 100);
    phone.queue = [
      queued("items.create", { listId: "compra", id: "a", name: "Leche" }),
      queued("items.create", { listId: "compra", id: "b", name: "Pan" }),
      queued("items.check", onItem("a")),
      queued("items.create", { listId: "compra", id: "c", name: "Sal" }),
      queued("items.reorder", { listId: "compra", order: ["c", "b"] }),
      queued("items.update", onItem("b", { note: "integral" })),
      queued("items.delete", onItem("a")),
      queued("lists.reorder", { order: ["casa", "compra"] }),
    ];
    const shown = () => withoutInstants(phone.read(false).details.map((detail) => ({ name: detail?.list.name, counts: [detail?.list.itemCount, detail?.list.checkedCount], items: detail?.items })));
    const before = shown();
    for (const entry of [...phone.queue]) {
      phone.settle(entry, server.write("ana", writeOf(entry)));
      expect(shown(), entry.procedure).toEqual(before);
    }
    expect(phone.view().pendingListIds.size).toBe(0);
    phone.pull(server, 100);
    expect(shown()).toEqual(before);
    expect(phone.read(false)).toEqual(server.read("ana", false));
  });

  it("RF-LIS-18 CA3 (aplicación, lógica pura): una respuesta que llega en medio de una instantánea no resucita un elemento que otro borró antes de que empezara", () => {
    const server = new FakeServer();
    for (const id of ["casa", "compra"]) server.createList("ana", id);
    const other = { listId: "compra", itemId: "a" };
    server.write("luis", writeOf(queued("items.create", { listId: "compra", id: "a", name: "Leche" })));
    const phone = new Phone("ana");
    phone.pull(server, 100);
    const edit = queued("items.update", { ...other, note: "x" });
    phone.queue = [edit];
    const reply = server.write("ana", writeOf(edit));
    server.write("luis", writeOf(queued("items.delete", other)));
    server.expire();
    phone.state = restartSnapshot(phone.state);
    // La primera página trae «casa»; «compra» sigue siendo la antigua, anterior a la respuesta.
    expect(phone.pull(server, 1)).toBe(false);
    phone.settle(edit, reply);
    expect(phone.read(false).index.map((row) => row.itemCount)).toEqual([0, 1]);
    while (!phone.pull(server, 1));
    expect(phone.read(false)).toEqual(server.read("ana", false));
  });

  it("RF-LIS-17 CA1 y RF-LIS-18 CA3 (aplicación, lógica pura): propiedad: con dos teléfonos escribiendo sin conexión, listas que se borran, se archivan o se hacen privadas, respuestas tardías o perdidas y descargas cortadas, los dos acaban viendo lo mismo que el servidor", () => {
    let late = 0;
    for (let seed = 1; seed <= 250; seed += 1) {
      const { int, chance, pick } = random(seed);
      const server = new FakeServer();
      const listIds = ["l1", "l2", "l3"];
      for (const id of listIds) server.createList("ana", id);
      const phones = [new Phone("ana"), new Phone("luis")];
      const inFlight = new Map<Phone, { entry: QueuedListsWrite; reply: Reply }>();
      let serial = 0;
      // Una red lenta y otra rápida: mientras uno espera su respuesta, el otro cambia lo mismo. Y en
      // unas semillas el registro no caduca: ninguna instantánea posterior tapa un error de la réplica.
      const answered = new Map(phones.map((phone, index) => [phone, index === int(2) ? 0.15 : 0.9]));
      const expiry = pick([0, 0, 0.03]);

      const compose = (phone: Phone): void => {
        const current = phone.view();
        const listId = chance(0.7) ? (listIds[0] as string) : pick(listIds);
        const known = [...(current.items.get(listId)?.keys() ?? []), "desconocido"];
        const target = { listId, itemId: pick(known) };
        const entry = pick([
          () => queued("items.create", { listId, id: `i${(serial += 1)}`, name: pick(["Leche", "Pan", "Cosa"]) }),
          () => queued("items.check", target),
          () => queued("items.uncheck", target),
          () => queued("items.update", { ...target, note: pick(["x", "y", null]) }),
          () => queued("items.delete", target),
          () => queued("items.reorder", { listId, order: [pick(known), pick(known)] }),
          () => queued("lists.reorder", { order: [pick(listIds), pick(listIds)] }),
        ])();
        phone.queue.push(entry);
      };
      const send = (phone: Phone): void => {
        const entry = phone.queue[0];
        if (!entry || inFlight.has(phone)) return;
        const reply = server.write(phone.member, writeOf(entry));
        if (chance(0.15)) return; // La respuesta se pierde: la escritura se reenviará.
        inFlight.set(phone, { entry, reply });
      };
      const receive = (phone: Phone): void => {
        const answer = inFlight.get(phone);
        if (!answer) return;
        inFlight.delete(phone);
        phone.settle(answer.entry, answer.reply);
      };

      for (let step = 0; step < 100; step += 1) {
        if (chance(0.04)) {
          const id = pick(listIds);
          const owner = pick(["ana", "luis"]);
          pick([
            () => server.deleteList(id),
            () => server.changeList(id, { archivedAt: chance(0.5) ? at(1) : null }),
            () => server.changeList(id, { visibility: "PRIVATE", ownerMemberId: owner }),
            () => server.changeList(id, { visibility: "HOUSEHOLD", ownerMemberId: null }),
            () => {
              // Una lista nueva en el sitio de la borrada, con OTRO id: los identificadores no se reutilizan.
              if (server.lists.has(id)) return;
              listIds[listIds.indexOf(id)] = `${id}+`;
              server.createList(owner, `${id}+`);
            },
          ])();
        }
        if (chance(expiry)) server.expire();
        for (const phone of phones) {
          if (chance(0.4)) compose(phone);
          if (chance(0.4)) send(phone);
          if (chance(0.4)) {
            if (inFlight.has(phone)) late += 1;
            phone.pull(server, chance(0.5) ? 100 : 1 + int(5));
          }
          if (chance(answered.get(phone) ?? 1)) receive(phone);
          if (phone.state.snapshot && chance(0.05)) phone.state = restartSnapshot(phone.state);
        }
      }
      for (const phone of phones) {
        while (phone.queue.length > 0) {
          send(phone);
          receive(phone);
        }
      }
      for (const phone of phones) {
        for (let rounds = 0; rounds < 3; rounds += 1) while (!phone.pull(server, 1 + int(5)));
        for (const archived of [false, true]) expect(phone.read(archived), `semilla ${seed}, ${phone.member}`).toEqual(server.read(phone.member, archived));
        // Tampoco quedan elementos huérfanos guardados, aunque no se pintaran.
        const shown = [false, true].flatMap((archived) => server.read(phone.member, archived).details.flatMap((detail) => detail.items.map((row) => row.id)));
        expect([...entitiesOf(phone.rows, "listItem").keys()].sort(), `semilla ${seed}`).toEqual(shown.sort());
      }
    }
    expect(late).toBeGreaterThan(500);
    // Plazo propio: son 250 simulaciones de 100 pasos (0,6 s a solas) y, con la máquina del CI cargada,
    // pasó de los 5 s por defecto. Las semillas son fijas: el resultado no depende de lo que tarde.
  }, 30_000);
});
