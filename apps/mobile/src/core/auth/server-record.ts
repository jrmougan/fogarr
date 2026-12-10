// El servidor emparejado, tal como se guarda en el almacén clave-valor (no es secreto: la
// dirección, el nombre de la instancia y el identificador local que particiona el resto del
// almacenamiento). Las credenciales van aparte, en el almacén seguro. Puro.
import { z } from "zod";

export const SERVER_RECORD_KEY = "connection.server";
export const LAST_HOUSEHOLD_KEY = "connection.lastHousehold";
/** Avisos push (`@/core/push`): `on`/`off` según «Este dispositivo», y si ya se pidió el permiso tras emparejar. Se borran al desvincular. */
export const PUSH_CHOICE_KEY = "push.choice";
export const PUSH_ASKED_KEY = "push.asked";
/** Clave antigua (esqueleto anterior): solo guardaba la dirección. Se borra al arrancar. */
export const LEGACY_SERVER_URL_KEY = "connection.serverUrl";

const serverRecordSchema = z.object({
  url: z.string().min(1),
  serverId: z.string().regex(/^[A-Za-z0-9_-]+$/),
  instanceName: z.string(),
  insecureLocal: z.boolean(),
});
export type ServerRecord = z.infer<typeof serverRecordSchema>;

export function parseServerRecord(raw: string | null): ServerRecord | null {
  if (!raw) return null;
  try {
    const parsed = serverRecordSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
