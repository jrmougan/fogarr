import { useMemo, useState } from "react";
import { previewSplit, toggleParticipant, withStrategy, withValue, type SplitDraft, type SplitPreview } from "../domain/split-draft";
import type { SplitProfile } from "../domain/splits";
import type { SupportedSplitStrategy } from "../domain/types";

export interface SplitEditor {
  draft: SplitDraft;
  /** Vista previa con las reglas del servidor para el importe actual. */
  preview: SplitPreview;
  setStrategy(strategy: SupportedSplitStrategy): void;
  toggle(memberId: string, included: boolean): void;
  setValue(memberId: string, text: string): void;
  reset(draft: SplitDraft): void;
}

/**
 * Estado del editor de reparto de un gasto (apartado 6 de la especificación): estrategia,
 * participantes y valores tecleados, con la vista previa de las partes. Sin interfaz: la
 * web y la aplicación pintan lo que devuelve. `allowed` son los miembros que pueden
 * participar, en orden canónico.
 */
export function useSplitEditor(initial: SplitDraft, amountCents: number | null, allowed: readonly string[], profiles: readonly SplitProfile[] = []): SplitEditor {
  const [draft, setDraft] = useState(initial);
  const preview = useMemo(() => previewSplit(amountCents, draft, allowed), [amountCents, draft, allowed]);
  return {
    draft,
    preview,
    setStrategy: (strategy) => setDraft((current) => withStrategy(current, strategy, profiles)),
    toggle: (memberId, included) => setDraft((current) => toggleParticipant(current, memberId, included)),
    setValue: (memberId, text) => setDraft((current) => withValue(current, memberId, text)),
    reset: setDraft,
  };
}
