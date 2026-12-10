// Piezas nativas de la cola: aleatoriedad criptográfica (`expo-crypto`), estado de la red
// (`expo-network`) y paso a primer plano (`AppState`).
import { AppState } from "react-native";
import * as Crypto from "expo-crypto";
import * as Network from "expo-network";
import type { RandomBytes } from "./keys";

/** Generador criptográfico del sistema (SecRandomCopyBytes / SecureRandom). */
export const secureRandom: RandomBytes = (count) => Crypto.getRandomBytes(count);

/** `false` solo si el sistema sabe que no hay conexión (lo desconocido cuenta como conectado). */
function isOnline(state: Network.NetworkState): boolean {
  return state.isConnected !== false && state.isInternetReachable !== false;
}

/** Avisa al recuperar la conexión. Devuelve la función que deja de escuchar. */
export function onReconnect(listener: () => void): () => void {
  let online: boolean | null = null;
  void Network.getNetworkStateAsync()
    .then((state) => {
      online ??= isOnline(state);
    })
    .catch(() => undefined);
  const subscription = Network.addNetworkStateListener((state) => {
    const next = isOnline(state);
    if (next && online === false) listener();
    online = next;
  });
  return () => subscription.remove();
}

/** Avisa al volver la aplicación a primer plano. */
export function onForeground(listener: () => void): () => void {
  let previous = AppState.currentState;
  const subscription = AppState.addEventListener("change", (next) => {
    if (next === "active" && previous !== "active") listener();
    previous = next;
  });
  return () => subscription.remove();
}
