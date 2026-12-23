import { entityRefKey, type EntityRef } from "@fogarr/core/kernel";
import type { AttachmentRole } from "@fogarr/core/lib/attachments";
import { link, listForMany, unlink } from "@/core/attachments";
import type { TenantDb } from "@/core/db";
import { countDocumentsOf, removeDocumentsFor } from "@/core/documents";
import type { HouseholdContext } from "@/core/kernel";
import { canDeleteRecord, type PetsEntity } from "./common";

// Adjuntos de los registros (docs/spec/04-mascotas.md, apartado 8.2): el cuerpo lleva el conjunto COMPLETO de cada papel.

/**
 * Deja enlazados a `ref` exactamente los adjuntos enviados, papel a papel; un papel que no se envía
 * no cambia. Van todos juntos porque `unlink` quita a la vez todos los papeles de un adjunto: al
 * que pasa de uno a otro, o se queda en alguno, se le repone el suyo. Los que sobran solo se
 * desenlazan (sin otro enlace, los recoge la purga del núcleo). Devuelve si cambió algo.
 */
export async function setAttachments(ctx: HouseholdContext, tx: TenantDb, ref: EntityRef, sent: Partial<Record<AttachmentRole, readonly string[] | undefined>>): Promise<boolean> {
  const inside = { ...ctx, db: tx };
  const roles = (Object.keys(sent) as AttachmentRole[]).filter((role) => sent[role] !== undefined);
  if (roles.length === 0) return false;
  const all = Object.keys(sent) as AttachmentRole[];
  const before = new Map<AttachmentRole, string[]>();
  for (const role of all) before.set(role, ((await listForMany(inside, [ref], role)).get(entityRefKey(ref)) ?? []).map((attachment) => attachment.id));
  const wantedOf = (role: AttachmentRole) => [...new Set(sent[role] ?? before.get(role) ?? [])];
  const dropped = new Set(roles.flatMap((role) => (before.get(role) ?? []).filter((id) => !wantedOf(role).includes(id))));
  for (const id of dropped) await unlink(inside, id, ref);
  let changed = dropped.size > 0;
  for (const role of all) {
    for (const id of wantedOf(role)) {
      if (before.get(role)?.includes(id) && !dropped.has(id)) continue;
      await link(inside, id, ref, role);
      changed = true;
    }
  }
  return changed;
}

/** Los documentos del archivador que se irían al borrar cada registro: se dice antes, sin títulos y solo a quien puede borrarlo. */
export async function documentCounts(ctx: HouseholdContext, entityType: PetsEntity, rows: ReadonlyArray<{ id: string; createdByMemberId: string | null }>): Promise<(id: string) => number> {
  const removable = rows.filter((row) => canDeleteRecord(ctx, row.createdByMemberId)).map((row) => row.id);
  const counts = await countDocumentsOf(ctx.db, { moduleId: "pets", entityType }, removable);
  return (id) => counts.get(id) ?? 0;
}

/** La suma de los documentos de varios registros: los que se van a la vez. */
export async function countDocumentsIn(db: TenantDb, groups: ReadonlyArray<readonly [PetsEntity, readonly string[]]>): Promise<number> {
  let total = 0;
  for (const [entityType, ids] of groups) for (const count of (await countDocumentsOf(db, { moduleId: "pets", entityType }, ids)).values()) total += count;
  return total;
}

/** Suelta todos los adjuntos de unas entidades, antes de borrarlas. */
export async function releaseAttachments(ctx: HouseholdContext, tx: TenantDb, refs: readonly EntityRef[]): Promise<void> {
  const inside = { ...ctx, db: tx };
  const linked = await listForMany(inside, refs);
  for (const ref of refs) for (const attachment of linked.get(entityRefKey(ref)) ?? []) await unlink(inside, attachment.id, ref);
}

/**
 * Borra los documentos del archivador de unas entidades que se borran. Toma el turno de los recordatorios: va
 * DESPUÉS de bloquear todas las filas del módulo que se vayan a tocar, las suyas incluidas, y los costes.
 */
export async function removeDocumentsOf(ctx: HouseholdContext, tx: TenantDb, refs: readonly EntityRef[]): Promise<void> {
  for (const ref of refs) await removeDocumentsFor(ctx, ref, { tx });
}
