import { useEffect } from "react";

/**
 * Mantiene la pantalla encendida mientras el componente está montado (RF-LIS-19 CA2), si el navegador
 * sabe hacerlo y lo permite: que falte o se niegue (batería baja, sin HTTPS) no es un error. El navegador
 * lo suelta al ocultar la página, así que se pide otra vez cuando vuelve a verse.
 */
export function useWakeLock(): void {
  useEffect(() => {
    const wakeLock = (navigator as { wakeLock?: WakeLock }).wakeLock;
    if (!wakeLock) return;
    let sentinel: WakeLockSentinel | null = null;
    let left = false;
    const release = (held: WakeLockSentinel | null) => void held?.release().catch(() => undefined);

    async function request(): Promise<void> {
      if (document.visibilityState !== "visible") return;
      try {
        const next = await wakeLock?.request("screen");
        if (!next) return;
        // Se salió del modo mientras se pedía: se suelta en el acto.
        if (left) release(next);
        else sentinel = next;
      } catch {
        // No concedido: la pantalla se apagará como siempre.
      }
    }

    const onVisibility = () => void request();
    void request();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      left = true;
      document.removeEventListener("visibilitychange", onVisibility);
      release(sentinel);
    };
  }, []);
}
