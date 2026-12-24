import { useEffect, useRef } from "react";

const listeners = new Map<string, Set<() => void>>();

/**
 * Se ha elegido en el botón «+» la acción de la pantalla que ya está abierta (RF-NUC-66): la
 * navegación no cambia nada, así que se avisa a la pantalla. Se llama dentro de la pulsación:
 * el navegador solo deja abrir la cámara o el selector de ficheros en respuesta a una.
 */
export function repeatQuickAction(id: string): void {
  for (const listener of listeners.get(id) ?? []) listener();
}

/** Lo que hace la pantalla cuando se vuelve a elegir su acción rápida estando ya en ella. */
export function useQuickActionRepeat(id: string, onRepeat: () => void): void {
  const latest = useRef(onRepeat);
  useEffect(() => {
    latest.current = onRepeat;
  });
  useEffect(() => {
    const listener = () => latest.current();
    const group = listeners.get(id) ?? new Set();
    listeners.set(id, group.add(listener));
    return () => void group.delete(listener);
  }, [id]);
}
