import { useState } from "react";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { PET_FOOD_TYPES, type CreateDietInput, type Diet, type PetFoodType, type UpdateDietInput } from "../domain/types";
import { changedValues, presentValues, textOrNull } from "./form-values";
import { parseWhole } from "./supply-amounts";

// Formulario de una dieta (RF-MAS-90) sin interfaz, común a la web y la aplicación.

export const MAX_MEAL_TIMES = 12;

export interface DietDraft {
  foodName: string;
  brand: string;
  foodType: PetFoodType;
  /** Gramos al día. */
  amount: string;
  meals: string;
  /** Una casilla vacía no cuenta: las horas son opcionales. */
  times: string[];
  supplyId: string | null;
  startDate: string;
  /** Vacía: sigue vigente. Solo se cambia al editar. */
  endDate: string;
  notes: string;
}
export type DietProblem = "foodName" | "amount" | "meals" | "timesRepeated" | "startDate" | "notAfterCurrent" | "endDate";

export const newDietDraft = (today: PlainDate): DietDraft => ({ foodName: "", brand: "", foodType: "DRY", amount: "", meals: "", times: [""], supplyId: null, startDate: today, endDate: "", notes: "" });
export const dietToDraft = (diet: Diet): DietDraft => ({
  foodName: diet.foodName,
  brand: diet.brand ?? "",
  foodType: isKnownValue(PET_FOOD_TYPES, diet.foodType) ? diet.foodType : "OTHER",
  amount: diet.dailyAmountGrams === null ? "" : String(diet.dailyAmountGrams),
  meals: diet.mealsPerDay === null ? "" : String(diet.mealsPerDay),
  times: diet.mealTimes.length > 0 ? [...diet.mealTimes] : [""],
  supplyId: diet.supplyId,
  startDate: diet.startDate,
  endDate: diet.endDate ?? "",
  notes: diet.notes ?? "",
});

/** La abierta y la que se come hoy: con un cambio previsto para más adelante, no son la misma. */
export const openDiet = (diets: readonly Diet[]): Diet | null => diets.find((diet) => diet.endDate === null) ?? null;
export const currentDiet = (diets: readonly Diet[], today: PlainDate): Diet | null => diets.find((diet) => diet.startDate <= today && (diet.endDate === null || diet.endDate >= today)) ?? null;

const timesOf = (draft: DietDraft): string[] => draft.times.filter((time) => time !== "").sort();

/** `closes`: la dieta que terminará el día antes de que empiece esta. */
export function dietProblem(draft: DietDraft, closes: Diet | null): DietProblem | null {
  if (draft.foodName.trim() === "") return "foodName";
  if (draft.amount.trim() !== "" && parseWhole(draft.amount, 1, 100_000) === null) return "amount";
  if (draft.meals.trim() !== "" && parseWhole(draft.meals, 1, 24) === null) return "meals";
  const times = timesOf(draft);
  if (new Set(times).size !== times.length) return "timesRepeated";
  if (!isPlainDate(draft.startDate)) return "startDate";
  if (closes && draft.startDate <= closes.startDate) return "notAfterCurrent";
  return draft.endDate === "" || (isPlainDate(draft.endDate) && draft.endDate >= draft.startDate) ? null : "endDate";
}

const fields = (draft: DietDraft) => ({
  foodName: draft.foodName.trim(),
  brand: textOrNull(draft.brand),
  foodType: draft.foodType,
  dailyAmountGrams: parseWhole(draft.amount, 1, 100_000),
  mealsPerDay: parseWhole(draft.meals, 1, 24),
  mealTimes: timesOf(draft),
  supplyId: draft.supplyId,
  startDate: draft.startDate,
  notes: textOrNull(draft.notes),
});
export const dietCreateInput = (draft: DietDraft, petId: string): CreateDietInput => ({ ...presentValues(fields(draft)), petId, foodName: draft.foodName.trim(), foodType: draft.foodType });
/** Solo lo que cambia. */
export const dietUpdateInput = (draft: DietDraft, diet: Diet): UpdateDietInput => changedValues({ ...fields(draft), endDate: draft.endDate || null }, { ...fields(dietToDraft(diet)), endDate: diet.endDate });

export function useDietForm({ today, diet, closes }: { today: PlainDate; diet?: Diet | undefined; closes: Diet | null }) {
  const [draft, setDraft] = useState(() => (diet ? dietToDraft(diet) : newDietDraft(today)));
  const set = (patch: Partial<DietDraft>) => setDraft((current) => ({ ...current, ...patch }));
  return {
    draft,
    set,
    canAddTime: draft.times.length < MAX_MEAL_TIMES,
    setTime: (index: number, time: string) => set({ times: draft.times.map((value, i) => (i === index ? time : value)) }),
    addTime: () => set({ times: [...draft.times, ""] }),
    removeTime: (index: number) => set({ times: draft.times.filter((_, i) => i !== index) }),
    problem: dietProblem(draft, closes),
  };
}
