import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "./button";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  /** Explicación de lo que va a pasar. */
  children?: ReactNode;
  /** Sin `confirmLabel` ni `onConfirm` no hay botón de confirmar: decide lo que se elige dentro. */
  confirmLabel?: string;
  cancelLabel: string;
  /** La acción destruye o retira algo: el botón de confirmar va en color de peligro. */
  danger?: boolean;
  pending?: boolean;
  /** Falta algo para poder confirmar (p. ej. elegir un destino): solo se desactiva «confirmar». */
  confirmDisabled?: boolean;
  onConfirm?(): void;
  onCancel(): void;
}

/**
 * Confirmación modal (RF-NUC-69: sin `confirm()` nativo). Es el elemento `<dialog>` del
 * navegador: atrapa el foco, se cierra con Escape y no inyecta estilos, así que no choca
 * con la política de seguridad de contenido (`style-src 'self'`).
 */
export function ConfirmDialog({ open, title, children, confirmLabel, cancelLabel, danger = false, pending = false, confirmDisabled = false, onConfirm, onCancel }: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || typeof dialog.showModal !== "function") return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // Escape cierra el diálogo por su cuenta: se avisa a quien lleva el estado.
      onCancel={(event) => {
        // El `cancel` de un selector de ficheros o de otro diálogo de dentro sube hasta aquí.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (!pending) onCancel();
      }}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-card border border-border bg-surface p-5 text-text backdrop:bg-black/50"
    >
      {open ? (
        <div className="flex flex-col gap-4">
          <h2 id={titleId} className="text-lg font-semibold">
            {title}
          </h2>
          {children ? <div className="flex flex-col gap-3 text-sm text-muted">{children}</div> : null}
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={onCancel} disabled={pending}>
              {cancelLabel}
            </Button>
            {onConfirm ? (
              <Button variant={danger ? "danger" : "primary"} onClick={onConfirm} disabled={pending || confirmDisabled}>
                {confirmLabel}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
