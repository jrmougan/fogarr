import { useMemo, useRef, useState } from "react";
import { previewSplit, sharesAmong, toggleParticipant, withoutParticipants, withStrategy, withValue, type SplitDraft, type SplitPreview } from "../domain/split-draft";
import type { ItemizedLine } from "../domain/receipt";
import type { SplitProfile } from "../domain/splits";
import type { InputSplitStrategy } from "../domain/types";

export interface SplitEditor {
  draft: SplitDraft;
  /** Vista previa con las reglas del servidor para el importe actual. */
  preview: SplitPreview;
  setStrategy(strategy: InputSplitStrategy): void;
  toggle(memberId: string, included: boolean): void;
  setValue(memberId: string, text: string): void;
  reset(draft: SplitDraft): void;
  /** «Repartir por pesos entre los adultos» (RF-GAS-18 CA4): `SHARES` solo entre `memberIds`. */
  shareAmong(memberIds: readonly string[]): void;
  /** Quita a esos miembros del reparto, con la misma estrategia (RF-GAS-18 CA4). */
  exclude(memberIds: readonly string[]): void;
}

export interface SplitEditorOptions {
  /**
   * Se llama con los participantes nuevos cada vez que cambian ellos o la estrategia (marcar,
   * desmarcar, cambiar de estrategia o `reset`). El formulario la conecta a `ReceiptReview.keepParticipants` para
   * quitar de las líneas del ticket a quien deja de participar (RF-GAS-26 CA4): así nunca se
   * envían asignados que el servidor rechazaría con `RECEIPT_ASSIGNEE_INVALID`.
   */
  onParticipantsChange?: (participants: readonly string[]) => void;
}

const sameMembers = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((memberId) => b.includes(memberId));

/**
 * Estado del editor de reparto de un gasto (apartado 6 de la especificación): estrategia,
 * participantes y valores tecleados, con la vista previa de las partes. Sin interfaz: la
 * web y la aplicación pintan lo que devuelve. `allowed` son los miembros que pueden
 * participar, en orden canónico; `lines`, el desglose del ticket (para «Por líneas» y para
 * comprobar que sus asignados participan).
 */
export function useSplitEditor(
  initial: SplitDraft,
  amountCents: number | null,
  allowed: readonly string[],
  profiles: readonly SplitProfile[] = [],
  lines: readonly ItemizedLine[] = [],
  options: SplitEditorOptions = {},
): SplitEditor {
  const [draft, setDraft] = useState(initial);
  // Último borrador, también entre dos cambios del mismo manejador (antes de volver a pintar).
  const latest = useRef(draft);
  const preview = useMemo(() => previewSplit(amountCents, draft, allowed, lines), [amountCents, draft, allowed, lines]);

  const change = (update: (current: SplitDraft) => SplitDraft) => {
    const current = latest.current;
    const next = update(current);
    if (next === current) return;
    latest.current = next;
    setDraft(next);
    if (next.strategy !== current.strategy || !sameMembers(current.participants, next.participants)) options.onParticipantsChange?.(next.participants);
  };

  return {
    draft,
    preview,
    setStrategy: (strategy) => change((current) => withStrategy(current, strategy, profiles)),
    toggle: (memberId, included) => change((current) => toggleParticipant(current, memberId, included)),
    setValue: (memberId, text) => change((current) => withValue(current, memberId, text)),
    reset: (next) => change(() => next),
    shareAmong: (memberIds) => change((current) => sharesAmong(current, memberIds, profiles)),
    exclude: (memberIds) => change((current) => withoutParticipants(current, memberIds)),
  };
}
