// Entrada de los enlaces `fogarr://pair` que abre el sistema (`+native-intent`), antes de que
// lleguen al enrutador. Puro: sin React ni React Native.
//
// - Ningún código, `state` ni verificador entra en el estado de navegación: el enlace se
//   entrega aquí y el enrutador solo ve `/pair` (o nada).
// - Vuelta del flujo A (`code` + `state`): se entrega al emparejamiento en curso, si lo hay;
//   si no, se ignora.
// - QR del flujo B (`server` + `code`) que abre otra aplicación (la cámara del sistema): se
//   guarda para que `/pair` enseñe el servidor y pida confirmación. Con la aplicación ya
//   emparejada se ignora (v1 admite un servidor por instalación).
import { PAIR_RETURN_TARGET } from "@fogarr/core/kernel";
import { isPairLink, parsePairLink, type PairLink } from "./pair-link";

type QrLink = Extract<PairLink, { kind: "qr" }>;

let returnHandler: ((link: string) => void) | null = null;
let acceptQr = false;
let pendingQr: QrLink | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

/** `+native-intent` puede recibir la URL completa o solo la ruta: se reconstruye. */
function asPairUrl(path: string): string {
  const text = path.trim();
  if (text.startsWith(PAIR_RETURN_TARGET)) return text;
  const match = /^\/?pair(\?.*)?$/.exec(text);
  return match ? `${PAIR_RETURN_TARGET}${match[1] ?? ""}` : text;
}

export const pairLinkInbox = {
  /** Lo registra la capa de conexión: entrega la vuelta del flujo A al emparejamiento. */
  setReturnHandler(handler: ((link: string) => void) | null) {
    returnHandler = handler;
  },
  /** Solo se aceptan QR externos mientras la aplicación no está emparejada. */
  setAcceptQr(accept: boolean) {
    acceptQr = accept;
    if (!accept && pendingQr) {
      pendingQr = null;
      notify();
    }
  },
  /** Ofrece un QR (escaneado dentro de la aplicación o abierto por el sistema). */
  offerQr(link: QrLink): boolean {
    if (!acceptQr) return false;
    pendingQr = link;
    notify();
    return true;
  },
  peekQr(): QrLink | null {
    return pendingQr;
  },
  /** Descarta el QR pendiente (canjeado, rechazado o cancelado). */
  clearQr() {
    if (!pendingQr) return;
    pendingQr = null;
    notify();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/**
 * Para `src/app/+native-intent.tsx`: decide a qué ruta lleva un enlace que abre el sistema.
 * Los que no son de emparejamiento pasan sin cambios.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  try {
    const url = asPairUrl(path);
    if (!isPairLink(url)) return path;
    const link = parsePairLink(url);
    if (link?.kind === "return") {
      returnHandler?.(url);
      return initial ? "/" : null;
    }
    if (link?.kind === "qr" && pairLinkInbox.offerQr(link)) return "/pair";
    return initial ? "/" : null;
  } catch {
    return initial ? "/" : null;
  }
}

/** Solo pruebas: vuelve al estado inicial. */
export function resetPairLinkInbox() {
  returnHandler = null;
  acceptQr = false;
  pendingQr = null;
  listeners.clear();
}
