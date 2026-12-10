// Bandeja de notificaciones de la aplicación (RF-NUC-90). Puro: lo que la pantalla necesita
// de las páginas que devuelve `notifications.list` (hook compartido `useNotifications`).
import type { Notification } from "@fogarr/core/contract";

/** Páginas de la bandeja → lista única, sin duplicados (una página nueva puede repetir la frontera). */
export function inboxItems(pages: ReadonlyArray<{ items: Notification[] }> | undefined): Notification[] {
  const seen = new Set<string>();
  const items: Notification[] = [];
  for (const page of pages ?? []) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }
  return items;
}

/** Texto del contador de la campana: nada con 0, «99+» por encima de 99. */
export function badgeText(count: number | undefined): string | null {
  if (!count || count <= 0) return null;
  return count > 99 ? "99+" : String(count);
}

/**
 * Adónde lleva tocar una notificación de la bandeja: su ruta si es de ESTE hogar y tiene la
 * forma de una ruta de la aplicación; si no, a ningún sitio (`null`). Una ruta que esta versión
 * no tiene cae en «Abrir en la web».
 */
export function inboxTarget(item: Pick<Notification, "path">, householdId: string): string | null {
  const path = item.path;
  if (!path) return null;
  const match = /^\/h\/([A-Za-z0-9_-]{1,64})(\/[A-Za-z0-9_-]{1,64}){0,6}$/.exec(path);
  return match?.[1] === householdId ? path : null;
}
