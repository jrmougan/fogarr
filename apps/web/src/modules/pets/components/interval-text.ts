import { useTranslations } from "use-intl";
import type { CarePlan } from "@fogarr/module-pets/domain/types";

/** «Cada 5 meses». */
export function useIntervalText(): (plan: Pick<CarePlan, "intervalValue" | "intervalUnit">) => string {
  const t = useTranslations();
  return ({ intervalValue, intervalUnit }) => (t.has(`pets.carePlans.every.${intervalUnit}`) ? t(`pets.carePlans.every.${intervalUnit}`, { count: intervalValue }) : String(intervalValue));
}
