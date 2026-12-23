import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { PACKAGE_UNITS } from "@fogarr/module-pets/client/supply-amounts";
import { orderedSupplyCategories, supplyCreateInput, supplyUpdateInput, useSupplyForm } from "@fogarr/module-pets/client/use-supply-form";
import { useCreateSupply, useRemoveSupply, useUpdateSupply } from "@fogarr/module-pets/client/use-supplies";
import { PET_RESTOCK_MODES, type Pet, type Supply } from "@fogarr/module-pets/domain/types";
import { ContactPicker, useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Card, CheckboxField, SelectField, TextField } from "@/ui";
import { RemoveRecord } from "./cost";
import { FormActions } from "./fields";
import { useEnumLabel, useFormat } from "./shared";

const SHOP_KINDS = ["petShop", "shop"] as const;

/** Alta y edición de un suministro (RF-MAS-91): solo se piden los datos del modo de reposición elegido. */
export function SupplyForm({ household, pets, petId, supply, onSaved, onCancel, onRemoved }: { household: HouseholdView; pets: readonly Pet[]; petId?: string | undefined; supply?: Supply; onSaved(supply: Supply): void; onCancel(): void; onRemoved?(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const today = useToday(household.timezone);
  const { day, decimal } = useFormat(household);
  // La del enlace si sigue en casa y, si no, la única que haya.
  const initialPet = pets.some((pet) => pet.id === petId) ? (petId ?? null) : pets.length === 1 ? (pets[0]?.id ?? null) : null;
  const form = useSupplyForm({ today, decimal, petId: initialPet, supply });
  const { draft, set, preview } = form;
  const create = useCreateSupply();
  const update = useUpdateSupply();
  const remove = useRemoveSupply();
  const mutation = supply ? update : create;
  const [tried, setTried] = useState(false);
  const hasPurchases = supply !== undefined && supply.lastPurchasedOn !== null;
  const categories = orderedSupplyCategories(pets.filter((pet) => draft.petId === null || pet.id === draft.petId).map((pet) => pet.speciesKey));
  const people = [{ value: "", label: t("pets.care.allPets") }, ...pets.map((pet) => ({ value: pet.id, label: pet.name }))];
  // La de un suministro guardado puede no estar ya en casa.
  if (supply?.petId && !pets.some((pet) => pet.id === supply.petId)) people.push({ value: supply.petId, label: supply.petName ?? t("pets.entity.pet") });

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setTried(true);
    if (form.problem) return;
    if (!supply) {
      create.mutate({ householdId: household.id, ...supplyCreateInput(draft) }, { onSuccess: onSaved });
      return;
    }
    const changes = supplyUpdateInput(draft, supply);
    if (Object.keys(changes).length === 0) onCancel();
    else update.mutate({ householdId: household.id, supplyId: supply.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="supply-form">
        <Card>
          <TextField label={t("pets.supplies.name")} value={draft.name} maxLength={120} required autoComplete="off" onChange={(event) => set({ name: event.target.value })} />
          <TextField label={t("pets.supplies.brand")} value={draft.brand} maxLength={80} autoComplete="off" onChange={(event) => set({ brand: event.target.value })} />
          <SelectField label={t("pets.supplies.category")} value={draft.category} options={categories.map((value) => ({ value, label: label("supplyCategory", value) }))} onChange={(event) => set({ category: categories.find((value) => value === event.target.value) ?? "OTHER" })} />
          <SelectField label={t("pets.care.pet")} value={draft.petId ?? ""} options={people} disabled={hasPurchases} {...(hasPurchases ? { hint: t("pets.supplies.petFixed") } : {})} onChange={(event) => set({ petId: event.target.value || null })} />
        </Card>
        <Card title={t("pets.supplies.restockTitle")}>
          <SelectField
            label={t("pets.supplies.mode")}
            hint={t(`pets.supplies.modeHint.${draft.restockMode}`)}
            value={draft.restockMode}
            options={PET_RESTOCK_MODES.map((value) => ({ value, label: label("restockMode", value) }))}
            onChange={(event) => set({ restockMode: PET_RESTOCK_MODES.find((value) => value === event.target.value) ?? "MANUAL" })}
          />
          {draft.restockMode === "ESTIMATED" ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <TextField label={t("pets.supplies.package")} value={draft.packageText} inputMode="decimal" required autoComplete="off" onChange={(event) => set({ packageText: event.target.value })} />
                <SelectField label={t("pets.supplies.unit")} value={draft.packageUnit} options={PACKAGE_UNITS.map((value) => ({ value, label: t(`pets.supplies.packageUnit.${value}`) }))} onChange={(event) => set({ packageUnit: PACKAGE_UNITS.find((value) => value === event.target.value) ?? "UNIT" })} />
              </div>
              <TextField label={t(`pets.supplies.daily.${draft.packageUnit}`)} hint={t("pets.supplies.dailyHint")} value={draft.daily} inputMode="numeric" required autoComplete="off" onChange={(event) => set({ daily: event.target.value })} />
            </>
          ) : null}
          {draft.restockMode === "FIXED_INTERVAL" ? <TextField label={t("pets.supplies.intervalDays")} value={draft.intervalDays} inputMode="numeric" required autoComplete="off" onChange={(event) => set({ intervalDays: event.target.value })} /> : null}
          {draft.restockMode === "MANUAL" ? null : <TextField label={t("pets.supplies.leadDays")} hint={t("pets.supplies.leadDaysHint")} value={draft.leadDays} inputMode="numeric" required autoComplete="off" onChange={(event) => set({ leadDays: event.target.value })} />}
          {preview ? (
            <output className="block text-sm font-medium" data-testid="supply-preview">
              {t("pets.supplies.preview", { count: preview.days, date: day(preview.runOutOn) })}
            </output>
          ) : null}
        </Card>
        <Card title={t("pets.supplies.shopTitle")}>
          {can(household, "core.contact.read") ? <ContactPicker household={household} value={draft.shopContactId} onChange={(shopContactId) => set({ shopContactId })} kinds={SHOP_KINDS} label={t("pets.supplies.shop")} /> : null}
          {can(household, "pets.cost.read") ? <TextField label={t("pets.supplies.usualPrice")} hint={t("pets.supplies.usualPriceHint")} value={draft.price} inputMode="decimal" autoComplete="off" onChange={(event) => set({ price: event.target.value })} /> : null}
        </Card>
        {supply ? <CheckboxField label={t("pets.supplies.active")} description={t("pets.supplies.activeHint")} checked={draft.isActive} onChange={(event) => set({ isActive: event.target.checked })} /> : null}
        <FormActions problem={tried && form.problem ? t(`pets.supplies.problem.${form.problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
      </form>
      {supply?.canDelete ? (
        <RemoveRecord
          title={t("pets.supplies.removeTitle", { name: supply.name })}
          description={t("pets.supplies.removeHint")}
          documentCount={supply.documentCount}
          expenseDocumentCount={supply.expenseDocumentCount}
          // Qué compras tienen gasto no se sabe aquí: se pregunta si puede haber alguna.
          linked={supply.lastPurchasedOn !== null && can(household, "pets.cost.read")}
          expensesLabel={t("pets.supplies.removeExpenses")}
          pending={remove.isPending}
          error={remove.error}
          onRemove={(options) => remove.mutate({ householdId: household.id, supplyId: supply.id, ...options }, { onSuccess: () => onRemoved?.() })}
        />
      ) : null}
    </>
  );
}
