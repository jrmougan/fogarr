// Estado de la red para las consultas (nativo): TanStack Query sabe si hay conexión
// (`expo-network`) y cuándo vuelve la aplicación a primer plano (`AppState`). Sin conexión,
// las consultas no fallan: esperan y enseñan lo último guardado; al volver la red o el primer
// plano, se vuelven a pedir las que estén caducadas.
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { focusManager, onlineManager } from "@tanstack/react-query";
import * as Network from "expo-network";

/** `false` solo si el sistema sabe que no hay conexión (lo desconocido cuenta como conectado). */
export function isOnlineState(state: Network.NetworkState): boolean {
  return state.isConnected !== false && state.isInternetReachable !== false;
}

let connected = false;

/** Conecta TanStack Query con la red y el primer plano (una vez por proceso). */
export function connectQueryNetwork(): void {
  if (connected) return;
  connected = true;
  onlineManager.setEventListener((setOnline) => {
    void Network.getNetworkStateAsync()
      .then((state) => setOnline(isOnlineState(state)))
      .catch(() => undefined);
    const subscription = Network.addNetworkStateListener((state) => setOnline(isOnlineState(state)));
    return () => subscription.remove();
  });
  focusManager.setEventListener((handleFocus) => {
    const subscription = AppState.addEventListener("change", (next) => handleFocus(next === "active"));
    return () => subscription.remove();
  });
}

/** ¿Hay conexión? (Lo que sabe TanStack Query: `onlineManager`.) */
export function useOnline(): boolean {
  return useSyncExternalStore(
    (listener) => onlineManager.subscribe(listener),
    () => onlineManager.isOnline(),
  );
}

/** Avisa al pasar la aplicación a segundo plano. */
export function onBackground(listener: () => void): () => void {
  const subscription = AppState.addEventListener("change", (next) => {
    if (next !== "active") listener();
  });
  return () => subscription.remove();
}
