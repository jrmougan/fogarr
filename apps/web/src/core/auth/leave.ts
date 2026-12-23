import { resetSession, type SessionContext } from "./session";

/**
 * Sale a `path` (ruta interna) con una página NUEVA, tras borrar la cuenta o un hogar. Navegar dentro de
 * la SPA dejaría consultas de la pantalla abierta pidiendo lo que ya no existe (404, o un 401 que
 * llevaría a `/login` sin el aviso). La caché se vacía al irse: el navegador puede guardar esta página
 * entera para el botón «Atrás».
 */
export function leaveWithFreshPage(path: string, context: SessionContext): void {
  window.addEventListener("pagehide", () => resetSession(context), { once: true });
  window.location.replace(path);
}
