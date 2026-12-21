import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import { ROOM_KINDS } from "@fogarr/module-maintenance/domain/catalogs";
import type { Room } from "@fogarr/module-maintenance/domain/types";
import { createId } from "@fogarr/core/lib/ids";
import type { TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { propertyRef } from "./default-property";
import { invalid, isUniqueViolation, notFound, roomNameTaken } from "./errors";
import { findRooms, lockProperty, selectRooms, toRooms } from "./properties.repo";

// Estancias (RF-MAN-03). Bloquean su vivienda: el orden y los nombres son de ella.

type In = InferContractRouterInputs<typeof maintenanceContract>["rooms"];
type Out = InferContractRouterOutputs<typeof maintenanceContract>["rooms"];

export const ROOM_NAME_KEY = "maintenance_room_propertyId_name_key";

/** El catálogo es cerrado: una clave inventada se rechaza al escribir. */
export function assertRoomKind(kindKey: string | null | undefined): void {
  if (kindKey && !(ROOM_KINDS as readonly string[]).includes(kindKey)) throw invalid("kindKey", "Tipo de estancia desconocido");
}

/** Escribe en una transacción; un nombre repetido (sin distinguir mayúsculas) es 409. */
async function writing<T>(ctx: HouseholdContext, run: (tx: TenantDb) => Promise<T>): Promise<T> {
  try {
    return await ctx.db.transaction(run);
  } catch (error) {
    throw isUniqueViolation(error, ROOM_NAME_KEY) ? roomNameTaken() : error;
  }
}

async function announce(ctx: HouseholdContext, tx: TenantDb, property: { id: string; name: string }): Promise<void> {
  await emit(ctx, "maintenance.property.updated", { propertyId: property.id }, { tx, ref: propertyRef(property.id), summaryParams: { name: property.name } });
}

/** La estancia y su vivienda, con la vivienda bloqueada. */
async function lockRoom(tx: TenantDb, roomId: string) {
  const found = await tx.selectFrom("maintenance_room").select("propertyId").where("id", "=", roomId).executeTakeFirst();
  if (!found) throw notFound("Estancia");
  const property = await lockProperty(tx, found.propertyId);
  const room = await selectRooms(tx).where("id", "=", roomId).executeTakeFirst();
  if (!room) throw notFound("Estancia");
  return { property, room };
}

export async function createRoom(ctx: HouseholdContext, input: In["create"], t: Translate): Promise<Out["create"]> {
  requirePermission(ctx, "maintenance.property.update");
  assertRoomKind(input.kindKey);
  return writing(ctx, async (tx) => {
    const property = await lockProperty(tx, input.propertyId);
    const rooms = await findRooms(tx, [property.id]);
    const row = await tx
      .insertInto("maintenance_room")
      .values({
        id: createId(),
        propertyId: property.id,
        name: input.name,
        kindKey: input.kindKey ?? null,
        floor: input.floor ?? null,
        sortOrder: (rooms.at(-1)?.sortOrder ?? -1) + 1,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await announce(ctx, tx, property);
    return (await toRooms(tx, [row], t))[0] as Room;
  });
}

export async function updateRoom(ctx: HouseholdContext, input: In["update"], t: Translate): Promise<Out["update"]> {
  requirePermission(ctx, "maintenance.property.update");
  assertRoomKind(input.kindKey);
  return writing(ctx, async (tx) => {
    const { property, room } = await lockRoom(tx, input.roomId);
    const patch = {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.kindKey === undefined ? {} : { kindKey: input.kindKey }),
      ...(input.floor === undefined ? {} : { floor: input.floor }),
    };
    if (Object.keys(patch).length === 0) return (await toRooms(tx, [room], t))[0] as Room;
    const row = await tx.updateTable("maintenance_room").set({ ...patch, updatedAt: ctx.now }).where("id", "=", room.id).returningAll().executeTakeFirstOrThrow();
    await announce(ctx, tx, property);
    return (await toRooms(tx, [row], t))[0] as Room;
  });
}

/** Las que no se envían van detrás, en el orden que tenían. */
export async function reorderRooms(ctx: HouseholdContext, input: In["reorder"], t: Translate): Promise<Out["reorder"]> {
  requirePermission(ctx, "maintenance.property.update");
  return ctx.db.transaction(async (tx) => {
    const property = await lockProperty(tx, input.propertyId);
    const rooms = await findRooms(tx, [property.id]);
    const wanted = [...new Set(input.roomIds)];
    if (wanted.some((id) => !rooms.some((room) => room.id === id))) throw invalid("roomIds", "Hay una estancia que no es de esa vivienda");
    const order = [...wanted, ...rooms.map((room) => room.id).filter((id) => !wanted.includes(id))];
    let changed = false;
    for (const [sortOrder, id] of order.entries()) {
      if (rooms.find((room) => room.id === id)?.sortOrder === sortOrder) continue;
      changed = true;
      await tx.updateTable("maintenance_room").set({ sortOrder, updatedAt: ctx.now }).where("id", "=", id).execute();
    }
    if (changed) await announce(ctx, tx, property);
    return { items: await toRooms(tx, await findRooms(tx, [property.id]), t) };
  });
}

/** Sus elementos y tareas se quedan sin estancia: lo hacen las claves ajenas (RF-MAN-03 c). */
export async function removeRoom(ctx: HouseholdContext, input: In["remove"], _t: Translate): Promise<Out["remove"]> {
  requirePermission(ctx, "maintenance.property.update");
  return ctx.db.transaction(async (tx) => {
    // Antes sus elementos: quien edita uno lo bloquea a él y después a su vivienda.
    await tx.selectFrom("maintenance_asset").select("id").where("roomId", "=", input.roomId).orderBy("id").forUpdate().execute();
    const { property, room } = await lockRoom(tx, input.roomId);
    await tx.deleteFrom("maintenance_room").where("id", "=", room.id).execute();
    await announce(ctx, tx, property);
    return { id: room.id, deleted: true };
  });
}
