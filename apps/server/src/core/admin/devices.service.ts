import type { AdminDevice } from "@fogarr/core/contract";
import { NotFoundError } from "@fogarr/core/kernel";
import { instantFromDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { revokeUserDevice } from "@/core/devices";
import { recordAdminEvent, requireInstanceAdmin } from "@/core/instance";
import type { AdminCall, ConfirmableCall } from "./config";
import { confirmedTransaction, requireConfirmedAdmin } from "./confirmation.service";
import { userNotFound } from "./users-read";
import { notifyAccountOwner } from "./users-write";

/** Dispositivos vinculados de una cuenta, el más reciente primero. Ni IP ni *tokens*. */
export async function listAdminDevices(call: AdminCall, userId: string): Promise<{ items: AdminDevice[]; nextCursor: null }> {
  await requireInstanceAdmin(call.actor);
  const root = getRootDb();
  const user = await root.selectFrom("core_user").select("id").where("id", "=", userId).where("isGuest", "=", false).executeTakeFirst();
  if (!user) throw userNotFound();
  const rows = await root
    .selectFrom("core_device")
    .select(["id", "name", "platform", "appVersion", "lastSeenAt", "createdAt"])
    .where("userId", "=", userId)
    .where("revokedAt", "is", null)
    .orderBy("createdAt", "desc")
    .orderBy("id", "desc")
    .execute();
  return { items: rows.map((row) => ({ ...row, lastSeenAt: instantFromDb(row.lastSeenAt), createdAt: instantFromDb(row.createdAt) })), nextCursor: null };
}

/** Desvincula un dispositivo de ESA cuenta. Repetirlo no cambia, anota ni avisa de nada. */
export async function revokeAdminDevice(call: ConfirmableCall, userId: string, deviceId: string): Promise<{ id: string; revoked: true }> {
  const byUserId = await requireConfirmedAdmin(call);
  const { now, clientIp } = call;
  await confirmedTransaction(call, byUserId, async (trx) => {
    const device = await revokeUserDevice(trx, { userId, deviceId }, { reason: "ADMIN", now, ip: clientIp });
    if (!device) throw new NotFoundError("Dispositivo no encontrado");
    if (!device.revoked) return;
    await recordAdminEvent(trx, { kind: "admin.deviceRevoked", userId, byUserId, ip: clientIp, deviceId, now });
    await notifyAccountOwner(trx, "adminDeviceRevoked", { userId, byUserId, now, params: { device: device.name } });
  });
  return { id: deviceId, revoked: true };
}
