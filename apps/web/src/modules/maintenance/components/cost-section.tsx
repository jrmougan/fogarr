import { useState } from "react";
import { useTranslations } from "use-intl";
import { useCostField, type CostFieldState } from "@fogarr/core/client";
import type { Cost } from "@fogarr/core/contract";
import type { PlainDate } from "@fogarr/core/lib/dates";
import type { CostInput } from "@fogarr/module-maintenance/domain/types";
import { CostField } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { CheckboxField } from "@/ui";
import { useFormat } from "./shared";

export interface CostSectionState {
  field: CostFieldState;
  /** ¿Lleva coste? Desmarcado, no se envía (o se quita el que había). */
  on: boolean;
  setOn(on: boolean): void;
  /** Sin permiso para ver importes no se ofrece: tampoco se puede escribir. */
  offered: boolean;
  /** Falta algo para poder guardar. */
  invalid: boolean;
  /** Lo que se envía; `undefined`, sin coste. */
  output: CostInput | undefined;
  /** El día del trabajo cambia: la fecha del coste lo sigue mientras no se haya elegido otra. */
  follow(from: string, to: string): void;
}

export function useCostSection(household: HouseholdView, today: PlainDate, cost?: Cost | null): CostSectionState {
  const { decimal } = useFormat();
  const field = useCostField({ householdId: household.id, today, cost, decimalSeparator: decimal });
  const [on, setOn] = useState(Boolean(cost));
  const offered = can(household, "maintenance.intervention.readCosts");
  const active = offered && on;
  return {
    field,
    on,
    setOn,
    offered,
    invalid: active && field.output === null,
    output: active && field.output ? { ...field.output, createExpense: field.output.createExpense } : undefined,
    follow: (from, to) => {
      if (!cost && field.values.date === from) field.set({ date: to });
    },
  };
}

/** Casilla «Añadir coste» y, marcada, `<CostField>` (RF-MAN-41). */
export function CostSection({ cost, label }: { cost: CostSectionState; label?: string }) {
  const t = useTranslations();
  if (!cost.offered) return null;
  return (
    <div className="flex flex-col gap-3">
      <CheckboxField label={label ?? t("maintenance.work.addCost")} checked={cost.on} onChange={(event) => cost.setOn(event.target.checked)} data-testid="maintenance-cost-toggle" />
      {cost.on ? <CostField field={cost.field} /> : null}
    </div>
  );
}
