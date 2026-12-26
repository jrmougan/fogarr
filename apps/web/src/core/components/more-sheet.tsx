import { useEffect, useId, useRef, type MouseEvent, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/ui";

/**
 * Hoja «Más» de la barra inferior (RF-NUC-62) y, con otro título, la de las acciones rápidas
 * (RF-NUC-66), que en escritorio sale centrada. Es el elemento `<dialog>` del navegador,
 * anclado abajo: atrapa el foco, se cierra con Escape o al pulsar fuera y no inyecta
 * estilos (la CSP es `style-src 'self'`). El contenido solo existe mientras está abierta.
 */
export function MoreSheet({ open, onClose, title, testId = "nav-more-sheet", children }: { open: boolean; onClose(): void; title?: string; testId?: string; children: ReactNode }) {
  const t = useTranslations();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || typeof dialog.showModal !== "function") return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // Pulsar el fondo (el propio `<dialog>`, no su contenido) cierra la hoja.
  function closeOnBackdrop(event: MouseEvent<HTMLDialogElement>): void {
    if (event.target === event.currentTarget) onClose();
  }

  return (
    // El teclado ya tiene Escape y el botón «Cerrar»: pulsar el fondo es un atajo de puntero.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={closeOnBackdrop}
      className="mx-auto mt-auto mb-0 w-full max-w-lg rounded-t-card border border-b-0 border-border bg-surface p-0 text-text backdrop:bg-black/50 lg:mb-auto lg:rounded-card lg:border-b"
      data-testid={testId}
    >
      {open ? (
        <div className="flex flex-col gap-2 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <div className="flex items-center justify-between gap-3">
            <h2 id={titleId} className="min-w-0 text-base font-semibold break-words">
              {title ?? t("core.nav.moreTitle")}
            </h2>
            <Button variant="ghost" onClick={onClose}>
              {t("core.nav.close")}
            </Button>
          </div>
          {children}
        </div>
      ) : null}
    </dialog>
  );
}
