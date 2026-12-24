import type { PageQuery, SecurityEvent } from "@fogarr/core/contract";
import { API_KEY_REVOKED_REASONS, DEVICE_REVOKED_REASONS } from "@fogarr/core/kernel";
import { instantFromDb, keysetPage, toPage } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { requireWebActor } from "@/core/identity";
import type { Actor } from "@/core/kernel";

/** Motivos que se pueden decir. `HOUSEHOLD_DELETED`: la clave estaba limitada a un hogar borrado. */
const REASONS: ReadonlySet<string> = new Set([...DEVICE_REVOKED_REASONS, ...API_KEY_REVOKED_REASONS, "HOUSEHOLD_DELETED"]);
/** Los deja un administrador en las filas que acompañan a la suya: al desactivar la cuenta o desvincular un dispositivo. */
const ADMIN_REASONS: ReadonlySet<string> = new Set(["ADMIN", "USER_DISABLED"]);

/** `detail` es interno: de él solo salen los campos que se nombran aquí. */
function readDetail(detail: unknown): Record<string, unknown> {
  return typeof detail === "object" && detail !== null && !Array.isArray(detail) ? (detail as Record<string, unknown>) : {};
}

const textOf = (value: unknown): string | null => (typeof value === "string" ? value : null);

/**
 * ¿Lo hizo otra persona? `byUserId` lo escribe `recordAdminEvent`: es la propia cuenta en lo que uno
 * administra, y `null` si quien lo hizo ha borrado la suya. `by`: el segundo factor quitado por un
 * administrador o por la consola del servidor.
 */
function isByAdmin(detail: Record<string, unknown>, userId: string): boolean {
  if ("byUserId" in detail) return detail["byUserId"] !== userId;
  return detail["by"] === "admin" || detail["by"] === "cli" || ADMIN_REASONS.has(textOf(detail["reason"]) ?? "");
}

/**
 * Historial de seguridad de MI cuenta, lo más reciente primero (RF-NUC-156). Solo sesión web. De lo
 * que hizo quien administra se dice qué, pero no quién, ni desde qué IP: sería la suya.
 */
export async function listSecurityEvents(actor: Actor, input: PageQuery): Promise<{ items: SecurityEvent[]; nextCursor: string | null }> {
  const userId = requireWebActor(actor);
  const root = getRootDb();
  // El cursor es el `id` de una fila MÍA: con el de otra persona, la página diría cuándo ocurrió la suya.
  if (input.cursor !== undefined && !(await root.selectFrom("core_security_event").select("id").where("id", "=", input.cursor).where("userId", "=", userId).executeTakeFirst())) {
    return { items: [], nextCursor: null };
  }
  const rows = await keysetPage(
    root.selectFrom("core_security_event").select(["core_security_event.id", "core_security_event.kind", "core_security_event.createdAt", "core_security_event.ip", "core_security_event.deviceId", "core_security_event.detail"]).where("core_security_event.userId", "=", userId),
    {
      table: "core_security_event",
      orderBy: [
        { column: "createdAt", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      query: input,
    },
  ).execute();

  const names = new Map<string, string>();
  const deviceIds = rows.flatMap((row) => (row.deviceId === null ? [] : [row.deviceId]));
  const keyIds = rows.flatMap((row) => textOf(readDetail(row.detail)["apiKeyId"]) ?? []);
  if (deviceIds.length > 0) for (const device of await root.selectFrom("core_device").select(["id", "name"]).where("userId", "=", userId).where("id", "in", deviceIds).execute()) names.set(device.id, device.name);
  if (keyIds.length > 0) for (const key of await root.selectFrom("core_api_key").select(["id", "name"]).where("userId", "=", userId).where("id", "in", keyIds).execute()) names.set(key.id, key.name);

  return toPage(rows, input, (row) => {
    const detail = readDetail(row.detail);
    const byAdmin = isByAdmin(detail, userId);
    const reason = textOf(detail["reason"]);
    const subjectId = row.deviceId ?? textOf(detail["apiKeyId"]);
    return {
      id: row.id,
      kind: row.kind,
      createdAt: instantFromDb(row.createdAt),
      ip: byAdmin ? null : row.ip,
      byAdmin,
      // El hogar borrado ya no existe: su nombre solo queda en la propia entrada.
      subject: row.kind.startsWith("household.") ? textOf(detail["household"]) : subjectId === null ? null : (names.get(subjectId) ?? null),
      reason: reason !== null && REASONS.has(reason) ? reason : null,
    };
  });
}
