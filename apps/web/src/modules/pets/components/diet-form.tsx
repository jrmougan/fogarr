import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { addToPlainDate, isPlainDate } from "@fogarr/core/lib/dates";
import { useCreateDiet, useRemoveDiet, useUpdateDiet } from "@fogarr/module-pets/client/use-diets";
import { dietCreateInput, dietUpdateInput, useDietForm } from "@fogarr/module-pets/client/use-diet-form";
import { PET_FOOD_TYPES, type Diet, type PetDetail, type Supply } from "@fogarr/module-pets/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, SelectField, TextField } from "@/ui";
import { RemoveRecord } from "./cost";
import { DateField, FormActions } from "./fields";
import { useEnumLabel, useFormat } from "./shared";
import { TimesField } from "./times-field";

/** Alta y edición de una dieta (RF-MAS-90). `closes`: la vigente, que terminará el día antes de que empiece la nueva. */
export function DietForm({ household, pet, supplies, diet, closes, onDone }: { household: HouseholdView; pet: PetDetail; supplies: readonly Supply[]; diet?: Diet; closes: Diet | null; onDone(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const today = useToday(household.timezone);
  const { day } = useFormat(household);
  const form = useDietForm({ today, diet, closes });
  const { draft, set } = form;
  const create = useCreateDiet();
  const update = useUpdateDiet();
  const remove = useRemoveDiet();
  const mutation = diet ? update : create;
  const [tried, setTried] = useState(false);
  const food = supplies.filter((supply) => supply.category === "FOOD" || supply.id === draft.supplyId).map((supply) => ({ value: supply.id, label: supply.name }));
  // El guardado puede estar desactivado: sigue siendo el suyo.
  if (diet?.supplyId && !food.some((option) => option.value === diet.supplyId)) food.push({ value: diet.supplyId, label: diet.supplyName ?? t("pets.entity.supply") });

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setTried(true);
    if (form.problem) return;
    if (!diet) {
      create.mutate({ householdId: household.id, ...dietCreateInput(draft, pet.id) }, { onSuccess: onDone });
      return;
    }
    const changes = dietUpdateInput(draft, diet);
    if (Object.keys(changes).length === 0) onDone();
    else update.mutate({ householdId: household.id, dietId: diet.id, ...changes }, { onSuccess: onDone });
  }

  return (
    <Card title={t(diet ? "pets.diets.edit" : closes ? "pets.diets.change" : "pets.diets.new")}>
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="diet-form">
        {closes ? (
          <output className="block text-sm font-medium" data-testid="diet-closes">
            {isPlainDate(draft.startDate) && draft.startDate > closes.startDate
              ? t("pets.diets.closes", { name: closes.foodName, date: day(addToPlainDate(draft.startDate, { days: -1 })) })
              : t("pets.diets.problem.notAfterCurrent", { name: closes.foodName, date: day(closes.startDate) })}
          </output>
        ) : null}
        <TextField label={t("pets.diets.foodName")} value={draft.foodName} maxLength={120} required autoComplete="off" onChange={(event) => set({ foodName: event.target.value })} />
        <TextField label={t("pets.supplies.brand")} value={draft.brand} maxLength={80} autoComplete="off" onChange={(event) => set({ brand: event.target.value })} />
        <SelectField label={t("pets.diets.foodType")} value={draft.foodType} options={PET_FOOD_TYPES.map((value) => ({ value, label: label("foodType", value) }))} onChange={(event) => set({ foodType: PET_FOOD_TYPES.find((value) => value === event.target.value) ?? "OTHER" })} />
        <div className="grid grid-cols-2 items-end gap-3">
          <TextField label={t("pets.diets.amount")} value={draft.amount} inputMode="numeric" autoComplete="off" onChange={(event) => set({ amount: event.target.value })} />
          <TextField label={t("pets.diets.meals")} value={draft.meals} inputMode="numeric" autoComplete="off" onChange={(event) => set({ meals: event.target.value })} />
        </div>
        <TimesField legend={t("pets.diets.times")} form={form} />
        {food.length > 0 ? <SelectField label={t("pets.diets.supply")} value={draft.supplyId ?? ""} options={[{ value: "", label: t("pets.common.none") }, ...food]} onChange={(event) => set({ supplyId: event.target.value || null })} /> : null}
        <DateField label={t("pets.diets.startDate")} value={draft.startDate} required onChange={(startDate) => set({ startDate })} />
        {diet ? <DateField label={t("pets.diets.endDate")} hint={t("pets.diets.endDateHint")} value={draft.endDate} min={draft.startDate} onChange={(endDate) => set({ endDate })} /> : null}
        <TextAreaField label={t("pets.common.notes")} value={draft.notes} maxLength={2_000} onChange={(event) => set({ notes: event.target.value })} />
        <FormActions problem={tried && form.problem ? t(`pets.diets.problem.${form.problem}`, closes ? { name: closes.foodName, date: day(closes.startDate) } : {}) : null} error={mutation.error} pending={mutation.isPending} onCancel={onDone} />
      </form>
      {diet?.canDelete ? <RemoveRecord title={t("pets.diets.removeTitle")} description={t("pets.diets.removeHint")} pending={remove.isPending} error={remove.error} onRemove={() => remove.mutate({ householdId: household.id, dietId: diet.id }, { onSuccess: onDone })} /> : null}
    </Card>
  );
}
