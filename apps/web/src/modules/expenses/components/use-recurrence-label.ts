import { useTranslations } from "use-intl";
import { EXPENSE_RECURRING_UNITS } from "@fogarr/module-expenses/domain/recurring";

const KNOWN_UNITS: readonly string[] = EXPENSE_RECURRING_UNITS;

/** «Cada mes», «Cada 2 semanas»…; una periodicidad que esta versión no conoce no rompe la pantalla. */
export function useRecurrenceLabel(): (unit: string, every: number) => string {
  const t = useTranslations();
  return (unit, every) => (KNOWN_UNITS.includes(unit) ? t(`expenses.recurring.rule.${unit}`, { every }) : t("expenses.recurring.rule.unknown"));
}
