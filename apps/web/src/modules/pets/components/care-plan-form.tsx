import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { carePlanCreateInput, carePlanUpdateInput, useCarePlanForm, type CarePlanFormState } from "@fogarr/module-pets/client/use-care-plan-form";
import { useCreateCarePlan, useUpdateCarePlan } from "@fogarr/module-pets/client/use-care-plans";
import { PET_CARE_PLAN_KINDS, PET_INTERVAL_UNITS, type CarePlan, type PetCarePlanKind, type PetDetail } from "@fogarr/module-pets/domain/types";
import { LeadTimesField, TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, CheckboxField, SelectField, TextField } from "@/ui";
import { DateField, FormActions, Section } from "./fields";
import { useFormat, usePetsConfig } from "./shared";

const DAY = 1_440;

/** Tipo, nombre, periodicidad y última vez: lo que pide el alta de la mascota y también la pantalla de la pauta. */
export function CarePlanBasics({ form, today }: { form: CarePlanFormState; today: PlainDate }) {
  const t = useTranslations();
  const { draft } = form;
  return (
    <>
      <SelectField label={t("pets.carePlans.kind")} value={draft.kind} options={PET_CARE_PLAN_KINDS.map((value) => ({ value, label: t(`pets.carePlanKind.${value}`) }))} onChange={(event) => form.set({ kind: PET_CARE_PLAN_KINDS.find((value) => value === event.target.value) ?? "OTHER" })} />
      <TextField label={t("pets.carePlans.name")} value={draft.name} maxLength={100} autoComplete="off" required onChange={(event) => form.set({ name: event.target.value })} />
      <div className="grid grid-cols-2 gap-3">
        <TextField label={t("pets.carePlans.interval")} value={draft.interval} inputMode="numeric" maxLength={3} autoComplete="off" required onChange={(event) => form.set({ interval: event.target.value })} />
        <SelectField label={t("pets.carePlans.unit")} value={draft.unit} options={PET_INTERVAL_UNITS.map((value) => ({ value, label: t(`pets.intervalUnit.${value}`) }))} onChange={(event) => form.set({ unit: PET_INTERVAL_UNITS.find((value) => value === event.target.value) ?? "MONTH" })} />
      </div>
      <DateField label={t("pets.carePlans.baselineDoneOn")} hint={t("pets.carePlans.baselineHint")} value={draft.baselineDoneOn} max={today} onChange={(baselineDoneOn) => form.set({ baselineDoneOn })} />
    </>
  );
}

/** «Próxima: …» o por qué no la hay. */
export function NextDue({ household, date }: { household: HouseholdView; date: PlainDate | null }) {
  const t = useTranslations();
  const { day } = useFormat(household);
  return (
    <output className="block text-sm font-medium" data-testid="next-due">
      {date ? t("pets.carePlans.next", { date: day(date) }) : t("pets.carePlans.noNext")}
    </output>
  );
}

/** Alta y edición de una pauta (RF-MAS-30, 33 y 34): fogarr no propone ni el nombre ni la periodicidad. */
export function CarePlanForm({ household, pet, plan, kind, onSaved, onCancel }: { household: HouseholdView; pet: PetDetail; plan?: CarePlan; kind?: PetCarePlanKind | undefined; onSaved(saved: CarePlan): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { settings } = usePetsConfig(household.id);
  const form = useCarePlanForm({ today, leadTimeDays: settings.defaultLeadTimeDays, plan, kind });
  const create = useCreateCarePlan();
  const update = useUpdateCarePlan();
  const mutation = plan ? update : create;
  const [tried, setTried] = useState(false);
  const { draft } = form;
  const leads = draft.leadTimeDays.map((days) => days * DAY);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setTried(true);
    if (form.problem) return;
    if (!plan) {
      create.mutate({ householdId: household.id, ...carePlanCreateInput(draft, pet.id) }, { onSuccess: onSaved });
      return;
    }
    const changes = carePlanUpdateInput(draft, plan);
    if (Object.keys(changes).length === 0) onCancel();
    else update.mutate({ householdId: household.id, carePlanId: plan.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="care-plan-form">
      <Card>
        <CarePlanBasics form={form} today={today} />
        <NextDue household={household} date={form.nextDueDate} />
        <CheckboxField label={t("pets.carePlans.isRequired")} description={t("pets.common.checkRules")} checked={draft.isRequired} onChange={(event) => form.set({ isRequired: event.target.checked })} />
      </Card>
      <Section title={t("pets.carePlans.more")} open={plan !== undefined}>
        <DateField label={t("pets.carePlans.manualDueDate")} hint={t("pets.carePlans.manualHint")} value={draft.nextDueDate} onChange={(nextDueDate) => form.set({ nextDueDate })} />
        <LeadTimesField value={leads} saved={[...leads, ...(plan?.leadTimeDays ?? settings.defaultLeadTimeDays).map((days) => days * DAY)]} legend={t("pets.carePlans.leads")} onChange={(minutes) => form.set({ leadTimeDays: minutes.map((value) => value / DAY) })} />
        <TextAreaField label={t("pets.common.notes")} value={draft.notes} maxLength={2_000} onChange={(event) => form.set({ notes: event.target.value })} />
      </Section>
      <FormActions problem={tried && form.problem ? t(`pets.carePlans.error.${form.problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
