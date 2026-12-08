import { useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** Aviso de que el navegador no tiene conexión: la web NO funciona sin conexión. */
export function OfflineBanner() {
  const t = useTranslations();
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  if (online) return null;
  return (
    <p role="alert" className="bg-danger px-4 py-2 text-center text-sm text-on-primary">
      {t("core.server.unreachable")}
    </p>
  );
}
