import { describe, expect, it } from "@jest/globals";
import { item, snapshot, T1 } from "./fixtures";
import { applyWrites, confirmQueuedWrite, failedWritesFor, ITEM_PROCEDURES, listsWithPendingWrites, pendingWritesFor, waitingWritesFor, type QueuedWrite } from "./pending-writes";

const ctx = { memberId: "m-ana", now: T1 };
const H = "h1";

let counter = 0;
function queued(procedure: string, input: Record<string, unknown>, status: QueuedWrite["status"] = "PENDING", householdId = H): QueuedWrite {
  counter += 1;
  return { id: `o${counter}`, householdId, procedure, input: { householdId, listId: "l1", ...input }, status };
}

const base = () =>
  snapshot([
    item({ id: "leche", name: "Leche", aisleKey: "dairy_eggs", sortOrder: 1 }),
    item({ id: "pan", name: "Pan", aisleKey: "bakery", sortOrder: 2, isChecked: true, checkedByMemberId: "m-dani", checkedAt: "2026-12-10T08:00:00.000Z" }),
  ]);

const view = (entries: QueuedWrite[], current = base()) => applyWrites(current, pendingWritesFor(entries, H, "l1"), ctx);

describe("RF-LIS-07 CA1, RF-LIS-18: cambio optimista a partir de la cola", () => {
  it("RF-LIS-07 CA1, RF-LIS-14 CA1: un alta aparece al instante, al final, con su pasillo autoasignado y marcada como pendiente de enviar", () => {
    const result = view([queued(ITEM_PROCEDURES.create, { id: "c1", name: "Tomates", quantity: "1,5", unit: "kg" })]);
    const added = result.snapshot.items.find((entry) => entry.id === "c1");
    expect(added).toMatchObject({ name: "Tomates", quantity: "1.5", unit: "kg", aisleKey: "produce", isChecked: false, sortOrder: 3, createdByMemberId: "m-ana" });
    expect(result.snapshot.list.itemCount).toBe(3);
    expect([...result.pendingItemIds]).toEqual(["c1"]);
  });

  it("RF-LIS-14 CA1: con aisleKey null en la petición queda sin pasillo; en una lista sin pasillos no se autoasigna", () => {
    expect(view([queued(ITEM_PROCEDURES.create, { id: "c1", name: "Tomates", aisleKey: null })]).snapshot.items.at(-1)?.aisleKey).toBeNull();
    const todo = applyWrites(snapshot([], { type: "TODO" }), pendingWritesFor([queued(ITEM_PROCEDURES.create, { id: "c2", name: "Tomates" })], H, "l1"), ctx);
    expect(todo.snapshot.items[0]?.aisleKey).toBeNull();
  });

  it("RF-LIS-18 CA1: un alta y un marcado posterior del mismo elemento se encadenan sin esperar al servidor", () => {
    const result = view([queued(ITEM_PROCEDURES.create, { id: "c1", name: "Huevos" }), queued(ITEM_PROCEDURES.check, { itemId: "c1" })]);
    expect(result.snapshot.items.find((entry) => entry.id === "c1")).toMatchObject({ isChecked: true, checkedByMemberId: "m-ana", checkedAt: T1 });
    expect(result.snapshot.list.checkedCount).toBe(2);
  });

  it("RF-LIS-10 CA1: marcar lo ya marcado no cambia ni el autor ni la fecha; desmarcar los borra", () => {
    const again = view([queued(ITEM_PROCEDURES.check, { itemId: "pan" })]).snapshot.items.find((entry) => entry.id === "pan");
    expect(again).toMatchObject({ isChecked: true, checkedByMemberId: "m-dani", checkedAt: "2026-12-10T08:00:00.000Z" });
    const off = view([queued(ITEM_PROCEDURES.uncheck, { itemId: "pan" })]).snapshot.items.find((entry) => entry.id === "pan");
    expect(off).toMatchObject({ isChecked: false, checkedByMemberId: null, checkedAt: null });
  });

  it("RF-LIS-10: marcar y desmarcar en cola se aplican en orden: gana la última intención", () => {
    const result = view([queued(ITEM_PROCEDURES.check, { itemId: "leche" }), queued(ITEM_PROCEDURES.uncheck, { itemId: "leche" }), queued(ITEM_PROCEDURES.check, { itemId: "leche" })]);
    expect(result.snapshot.items.find((entry) => entry.id === "leche")?.isChecked).toBe(true);
  });

  it("RF-LIS-09 CA1, RF-LIS-14 CA4: editar es campo a campo; renombrar no recalcula el pasillo salvo que no tuviera", () => {
    const current = snapshot([item({ id: "a", name: "Cosa", aisleKey: null }), item({ id: "b", name: "Leche", aisleKey: "dairy_eggs", note: "entera" })]);
    const result = view([queued(ITEM_PROCEDURES.update, { itemId: "a", name: "Tomate frito" }), queued(ITEM_PROCEDURES.update, { itemId: "b", name: "Pan", quantity: "2" })], current);
    expect(result.snapshot.items.find((entry) => entry.id === "a")?.aisleKey).toBe("pantry");
    expect(result.snapshot.items.find((entry) => entry.id === "b")).toMatchObject({ name: "Pan", quantity: "2", aisleKey: "dairy_eggs", note: "entera" });
  });

  it("RF-LIS-09: borrar lo quita; una escritura sobre un elemento que ya no está no cambia nada (el servidor dirá 404)", () => {
    const result = view([queued(ITEM_PROCEDURES.delete, { itemId: "leche" }), queued(ITEM_PROCEDURES.check, { itemId: "leche" }), queued(ITEM_PROCEDURES.check, { itemId: "nadie" })]);
    expect(result.snapshot.items.map((entry) => entry.id)).toEqual(["pan"]);
    expect(result.snapshot.list).toMatchObject({ itemCount: 1, checkedCount: 1 });
  });

  it("una alta repetida con el mismo id (reenvío) no duplica el elemento", () => {
    const current = snapshot([item({ id: "c1", name: "Huevos" })]);
    expect(view([queued(ITEM_PROCEDURES.create, { id: "c1", name: "Huevos" })], current).snapshot.items).toHaveLength(1);
  });
});

describe("RF-LIS-18 CA3: reversión del cambio optimista", () => {
  it("una escritura FAILED, de otra lista u otro hogar no se pinta: lo que se ve vuelve a ser lo del servidor", () => {
    const entries = [
      queued(ITEM_PROCEDURES.check, { itemId: "leche" }, "FAILED"),
      queued(ITEM_PROCEDURES.create, { id: "x", name: "Otra", listId: "l2" }),
      queued(ITEM_PROCEDURES.check, { itemId: "leche" }, "PENDING", "h2"),
      queued("core.attachments.upload", {}),
    ];
    const result = view(entries);
    expect(result.snapshot).toEqual(base());
    expect(result.pendingItemIds.size).toBe(0);
    expect(failedWritesFor(entries, H, "l1")).toBe(1);
    expect([...listsWithPendingWrites(entries, H)]).toEqual(["l2"]);
  });

  it("al salir de la cola (enviada o descartada) deja de aplicarse sin tocar la instantánea guardada", () => {
    const check = queued(ITEM_PROCEDURES.check, { itemId: "leche" });
    expect(view([check]).snapshot.items[0]?.isChecked).toBe(true);
    expect(view([]).snapshot.items[0]?.isChecked).toBe(false);
  });
});

describe("RF-LIS-18: confirmación del servidor (sin parpadeo)", () => {
  it("un alta confirmada pasa a la instantánea con el elemento que devolvió el servidor y su revisión", () => {
    const write = queued(ITEM_PROCEDURES.create, { id: "c1", name: "Huevos" });
    const server = item({ id: "c1", name: "Huevos", aisleKey: "dairy_eggs", sortOrder: 3, createdAt: T1, updatedAt: T1 });
    const next = confirmQueuedWrite(base(), write, { item: server, revision: 9 }, { memberId: null, now: T1 });
    expect(next?.items.at(-1)).toEqual(server);
    expect(next?.revision).toBe(9);
    // Con la cola ya vacía, se ve igual que con el cambio optimista.
    expect(next ? applyWrites(next, [], ctx).snapshot.items.map((entry) => entry.id) : null).toEqual(["leche", "pan", "c1"]);
  });

  it("un marcado confirmado toma el estado que dice el servidor; `changed: false` no cambia el autor anterior", () => {
    const next = confirmQueuedWrite(base(), queued(ITEM_PROCEDURES.check, { itemId: "pan" }), { changed: false, isChecked: true, revision: 3 }, { memberId: null, now: T1 });
    expect(next?.items.find((entry) => entry.id === "pan")).toMatchObject({ isChecked: true, checkedByMemberId: "m-dani" });
    const checked = confirmQueuedWrite(base(), queued(ITEM_PROCEDURES.check, { itemId: "leche" }), { changed: true, isChecked: true, revision: 4 }, { memberId: null, now: T1 });
    expect(checked?.items.find((entry) => entry.id === "leche")?.isChecked).toBe(true);
  });

  it("lo que no es de elementos de Listas no se toca", () => {
    expect(confirmQueuedWrite(base(), { procedure: "core.me.update", input: {} }, {}, { memberId: null, now: T1 })).toBeNull();
    expect(confirmQueuedWrite(base(), queued(ITEM_PROCEDURES.check, { itemId: "leche", listId: "l2" }), {}, { memberId: null, now: T1 })).toBeNull();
  });
});

describe("RF-LIS-18 CA4: avisos de la lista abierta", () => {
  it("una escritura que espera porque el servidor no responde (PENDING tras un intento) se pinta y cuenta como «pendiente de enviar», no como fallida", () => {
    const waiting = { ...queued(ITEM_PROCEDURES.create, { id: "c1", name: "Huevos" }), attempts: 1 };
    const entries = [waiting];
    expect(view(entries).snapshot.items.map((entry) => entry.name)).toContain("Huevos");
    expect(view(entries).pendingItemIds.has("c1")).toBe(true);
    expect(waitingWritesFor(entries, H, "l1", true)).toBe(1);
    expect(failedWritesFor(entries, H, "l1")).toBe(0);
  });

  it("con conexión, lo que sale al momento no avisa; sin conexión, todo lo de la cola avisa; lo FAILED va aparte", () => {
    const fresh = queued(ITEM_PROCEDURES.check, { itemId: "leche" });
    const failed = { ...queued(ITEM_PROCEDURES.check, { itemId: "pan" }, "FAILED"), attempts: 1 };
    expect(waitingWritesFor([fresh, failed], H, "l1", true)).toBe(0);
    expect(waitingWritesFor([fresh, failed], H, "l1", false)).toBe(1);
    expect(failedWritesFor([fresh, failed], H, "l1")).toBe(1);
  });
});
