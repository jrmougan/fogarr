import { useBlocker, type ShouldBlockFn } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { ConfirmDialog } from "@/ui";

/** Cambiar solo los parámetros de la URL no sale de la pantalla. */
const leavesPage: ShouldBlockFn = ({ current, next }) => current.pathname !== next.pathname;

/**
 * Pregunta antes de salir de una pantalla con cambios sin guardar (`when`): al navegar dentro de la
 * web, «atrás» incluido, con este diálogo; al cerrar o recargar la pestaña, con el del navegador,
 * que no admite otro. Una sesión que se cierra no espera a la respuesta (`ignoreBlocker`).
 */
export function UnsavedChangesDialog({ when }: { when: boolean }) {
  const t = useTranslations();
  const blocker = useBlocker({ shouldBlockFn: leavesPage, disabled: !when, withResolver: true });
  // Si lo que se estaba guardando acaba con la pregunta abierta, ya no hay nada que perder.
  useEffect(() => {
    if (!when) blocker.proceed?.();
  }, [when, blocker]);

  return (
    <ConfirmDialog
      open={when && blocker.status === "blocked"}
      title={t("core.unsaved.title")}
      confirmLabel={t("core.unsaved.leave")}
      cancelLabel={t("core.unsaved.stay")}
      danger
      onCancel={() => blocker.reset?.()}
      onConfirm={() => blocker.proceed?.()}
    >
      <p>{t("core.unsaved.body")}</p>
    </ConfirmDialog>
  );
}
