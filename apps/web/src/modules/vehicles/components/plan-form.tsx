import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateServicePlan, useUpdateServicePlan } from "@fogarr/module-vehicles/client/use-service-plans";
import type { ServicePlan, VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, CheckboxField, TextField } from "@/ui";
import { DateField, FormActions, OdometerField } from "./fields";
import { kmText } from "@fogarr/module-vehicles/client/use-service-record-form";
import { newPlanDraft, planCreateInput, planProblem, planToDraft, planUpdateInput, type PlanDraft, type PlanProblem } from "./plan-draft";
import { TemplatePicker } from "./plan-templates";

/** Alta y edición de un plan (RF-VEH-13). */
export function PlanForm({ household, vehicle, plan, onSaved, onCancel }: { household: HouseholdView; vehicle: VehicleDetail; plan?: ServicePlan; onSaved(planId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const create = useCreateServicePlan();
  const update = useUpdateServicePlan();
  const mutation = plan ? update : create;
  const [draft, setDraft] = useState<PlanDraft>(() => (plan ? planToDraft(plan) : newPlanDraft()));
  const [template, setTemplate] = useState("");
  const [problem, setProblem] = useState<PlanProblem | null>(null);
  const set = (patch: Partial<PlanDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };
  // Lo que ya tenía kilómetros se puede seguir viendo aunque la sección se haya quitado.
  const byKm = vehicle.tracksOdometer || (plan !== undefined && plan.intervalKm !== null);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const found = planProblem(draft, today);
    setProblem(found);
    if (found) return;
    const target = { householdId: household.id, vehicleId: vehicle.id };
    if (!plan) {
      create.mutate({ ...target, ...planCreateInput(draft) }, { onSuccess: (saved) => onSaved(saved.id) });
      return;
    }
    const changes = planUpdateInput(draft, plan);
    if (Object.keys(changes).length === 0) onSaved(plan.id);
    else update.mutate({ ...target, servicePlanId: plan.id, ...changes }, { onSuccess: () => onSaved(plan.id) });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="plan-form">
      {plan ? null : (
        <TemplatePicker
          householdId={household.id}
          vehicle={vehicle}
          value={template}
          onPick={(picked) => {
            setTemplate(picked?.key ?? "");
            set({ title: picked?.name ?? "", intervalKm: kmText(picked?.intervalKm ?? null), intervalMonths: kmText(picked?.intervalMonths ?? null) });
          }}
        />
      )}
      <Card>
        <TextField label={t("vehicles.plans.field.title")} value={draft.title} maxLength={80} required onChange={(event) => set({ title: event.target.value })} />
        {byKm ? <OdometerField label={t("vehicles.plans.field.intervalKm")} value={draft.intervalKm} onChange={(intervalKm) => set({ intervalKm })} /> : null}
        <TextField
          label={t("vehicles.plans.field.intervalMonths")}
          inputMode="numeric"
          autoComplete="off"
          value={draft.intervalMonths}
          onChange={(event) => set({ intervalMonths: event.target.value })}
          {...(byKm ? { hint: t("vehicles.plans.field.intervalHint") } : { required: true })}
        />
      </Card>
      <Card title={t("vehicles.plans.field.baseline")}>
        {plan && plan.lastServiceRecordId !== null ? (
          <p className="text-sm text-muted">{t("vehicles.plans.field.baselineFromRecord")}</p>
        ) : (
          <>
            <DateField label={t("vehicles.plans.field.baselineDate")} value={draft.baselineDate} max={today} onChange={(baselineDate) => set({ baselineDate })} {...(plan ? {} : { hint: t("vehicles.plans.field.baselineHint") })} />
            {byKm ? <OdometerField vehicle={vehicle} label={t("vehicles.plans.field.baselineOdometer")} value={draft.baselineOdometer} onChange={(baselineOdometer) => set({ baselineOdometer })} /> : null}
          </>
        )}
      </Card>
      <Card>
        <TextAreaField label={t("vehicles.plans.field.notes")} value={draft.notes} maxLength={2_000} onChange={(event) => set({ notes: event.target.value })} />
        {plan ? <CheckboxField label={t("vehicles.plans.field.isActive")} description={t("vehicles.plans.field.isActiveHint")} checked={draft.isActive} onChange={(event) => set({ isActive: event.target.checked })} /> : null}
      </Card>
      <FormActions problem={problem ? t(`vehicles.plans.error.${problem}`) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
