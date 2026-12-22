import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import type { Cost } from "@fogarr/core/contract";

// Lo que solo dice la respuesta de una escritura: avisos que no impiden guardar y por qué el coste no
// llegó a Gastos. Al dar de alta se pasa a otra pantalla, así que se guarda para que lo enseñe la ficha.

interface Saved {
  id: string;
  warnings: readonly string[];
  cost: Cost | null;
}
export interface Notice {
  warnings: readonly string[];
  costWarning: Cost["warning"];
}
const kept = new Map<string, Notice>();
const toNotice = ({ warnings, cost }: Saved): Notice => ({ warnings, costWarning: cost?.warning });

/** Al dar de alta, antes de abrir la ficha del registro. */
export const keepNotice = (saved: Saved): void => void kept.set(saved.id, toNotice(saved));

/** El de esta ficha: el del alta de la que se viene o el de su última edición. Se olvida al salir. */
export function useSavedNotice(id: string): [Notice | undefined, (saved: Saved) => void] {
  const [notice, setNotice] = useState(() => kept.get(id));
  useEffect(() => () => void kept.delete(id), [id]);
  return [notice, (saved) => setNotice(toNotice(saved))];
}

const KNOWN = ["ODOMETER_JUMP", "POLICY_OVERLAP"];

export function SavedWarnings({ notice }: { notice: Notice | undefined }) {
  const t = useTranslations();
  return notice?.warnings
    .filter((warning) => KNOWN.includes(warning))
    .map((warning) => (
      <output key={warning} className="block rounded-card border border-primary p-3 text-sm" data-testid="saved-warning" data-warning={warning}>
        {t(`vehicles.warning.${warning}`)}
      </output>
    ));
}

/** El coste con el aviso de la escritura, que la lectura posterior ya no trae. */
export const costWithNotice = (cost: Cost | null, notice: Notice | undefined): Cost | null => (cost && notice?.costWarning && cost.status !== "LINKED" ? { ...cost, warning: notice.costWarning } : cost);
