// Al tocar un aviso push (docs/spec/01-nucleo.md, RF-NUC-91 d). Puro: sin React Native.
//
// El aviso solo trae `{ notificationId, path }` (el contenido real NO viaja por el servicio
// push). La aplicación pide la notificación real con `notificationId` —también para saber
// adónde lleva hoy—, la marca como leída y abre su ruta. Una ruta que esta versión de la
// aplicación no tiene cae en «Abrir en la web» (la ruta no encontrada del enrutador).
//
// Lo que llega en los datos de un aviso NO es de fiar: solo se acepta una ruta `/h/<id>/…`
// con caracteres de identificador; cualquier otra cosa no navega a ningún sitio.

/** Ruta de la aplicación que puede abrir un aviso. La misma forma que admite el servidor. */
const SAFE_PATH = /^\/h\/([A-Za-z0-9_-]{1,64})(\/[A-Za-z0-9_-]{1,64}){0,6}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface PushTarget {
  notificationId: string;
  householdId: string;
  path: string;
}

/** Hogar de una ruta segura, o `null`. */
export function householdOfPath(path: unknown): string | null {
  if (typeof path !== "string") return null;
  return SAFE_PATH.exec(path)?.[1] ?? null;
}

/** Lee los datos de un aviso; `null` si no son de una notificación de fogarr (p. ej. el aviso de prueba). */
export function parsePushData(data: unknown): PushTarget | null {
  if (typeof data !== "object" || data === null) return null;
  const { notificationId, path } = data as { notificationId?: unknown; path?: unknown };
  if (typeof notificationId !== "string" || !SAFE_ID.test(notificationId)) return null;
  const householdId = householdOfPath(path);
  if (!householdId) return null;
  return { notificationId, householdId, path: path as string };
}

export interface OpenPushDeps {
  /** `notifications.get`: la notificación real (su `path` es el de hoy). */
  getNotification(householdId: string, notificationId: string): Promise<{ path: string | null }>;
  /** `notifications.markRead` con ese identificador. */
  markRead(householdId: string, notificationId: string): Promise<unknown>;
  navigate(path: string): void;
}

export type OpenPushOutcome = "ignored" | "opened" | "inbox" | "fallback";

/** El estado HTTP de un error del cliente del contrato, si lo tiene. */
function statusOf(error: unknown): number | null {
  return typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : null;
}

/**
 * Abre el destino de un aviso tocado:
 *  - `opened`: la notificación existe; se marca leída y se abre su ruta (o la bandeja si no
 *    lleva a ninguna entidad);
 *  - `inbox`: ya no existe o ya no se puede ver (404): se abre la bandeja del hogar;
 *  - `fallback`: no se ha podido preguntar (sin red): se abre la ruta que traía el aviso;
 *  - `ignored`: datos que no son de una notificación o con una ruta no válida.
 */
export async function openFromPush(data: unknown, deps: OpenPushDeps): Promise<OpenPushOutcome> {
  const target = parsePushData(data);
  if (!target) return "ignored";
  const inbox = `/h/${target.householdId}/notifications`;
  let notification: { path: string | null };
  try {
    notification = await deps.getNotification(target.householdId, target.notificationId);
  } catch (error) {
    const status = statusOf(error);
    if (status === 404 || status === 403) {
      deps.navigate(inbox);
      return "inbox";
    }
    deps.navigate(target.path);
    return "fallback";
  }
  await deps.markRead(target.householdId, target.notificationId).catch(() => undefined);
  const path = notification.path && householdOfPath(notification.path) === target.householdId ? notification.path : inbox;
  deps.navigate(path);
  return "opened";
}
