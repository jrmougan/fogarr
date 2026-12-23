import { useTranslations } from "use-intl";
import { formatAmount } from "@fogarr/module-pets/client/supply-amounts";
import type { Supply } from "@fogarr/module-pets/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { useFormat } from "./shared";

/** Cómo se cuenta un suministro con palabras: cantidades legibles y cuándo se acaba, nunca solo con color. */
export function useSupplyText(household: HouseholdView) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { day, locale } = useFormat(household);
  const amount = (quantity: number, unit: string): string => formatAmount(quantity, unit, locale) ?? t("pets.supplies.units", { count: quantity });
  return {
    /** «12 kg», «30 unidades». */
    amount,
    owner: (supply: Pick<Supply, "petId" | "petName">): string => (supply.petId === null ? t("pets.care.allPets") : (supply.petName ?? t("pets.entity.pet"))),
    /** «12 kg · 350 g al día» o «Cada 30 días». */
    usage: (supply: Supply): string =>
      [
        ...(supply.packageQuantity === null ? [] : [amount(supply.packageQuantity, supply.packageUnit)]),
        ...(supply.restockMode === "ESTIMATED" && supply.dailyConsumption !== null ? [t("pets.supplies.perDay", { amount: amount(supply.dailyConsumption, supply.packageUnit) })] : []),
        ...(supply.restockMode === "FIXED_INTERVAL" && supply.restockIntervalDays !== null ? [t("pets.supplies.everyDays", { count: supply.restockIntervalDays })] : []),
      ].join(" · "),
    runOut: ({ estimatedRunOutDate, restockMode }: Supply): string => {
      if (estimatedRunOutDate === null) return t(restockMode === "MANUAL" ? "pets.supplies.noForecast" : "pets.supplies.noPurchase");
      return t(estimatedRunOutDate < today ? "pets.supplies.ranOut" : "pets.supplies.runsOut", { date: day(estimatedRunOutDate) });
    },
    /** Ya toca comprarlo: ha llegado el día del aviso. */
    isDue: (supply: Supply): boolean => supply.isActive && supply.restockOn !== null && supply.restockOn <= today,
  };
}
