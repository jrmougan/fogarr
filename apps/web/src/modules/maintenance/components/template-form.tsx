import { useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useCreateTemplate, useUpdateTemplate } from "@fogarr/module-maintenance/client/use-tasks";
import { MAX_RECURRENCE_EVERY } from "@fogarr/module-maintenance/domain/schedule";
import { MAX_CHECKLIST_STEPS, MAX_SUPPLIES, type Template } from "@fogarr/module-maintenance/domain/types";
import { TextAreaField, toggled } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, CheckboxField, SelectField, TextField } from "@/ui";
import { useCategoryLabels } from "./asset-form";
import { LinesField, RecurrenceFields } from "./fields";
import { FormActions } from "./form-actions";
import { changedFields, MAX_MINUTES, templateDraftError, templateInput, templateToDraft, type TaskDraftError, type TemplateDraft } from "./task-draft";

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);

/** Plantilla propia del hogar (RF-MAN-25). */
export function TemplateForm({ household, template, onDone }: { household: HouseholdView; template?: Template; onDone(): void }) {
  const t = useTranslations();
  const format = useFormatter();
  const categories = useCategoryLabels();
  const create = useCreateTemplate();
  const update = useUpdateTemplate();
  const [original] = useState(() => templateToDraft(template ?? null));
  const [draft, setDraft] = useState<TemplateDraft>(original);
  const [problem, setProblem] = useState<TaskDraftError | null>(null);
  const mutation = template ? update : create;
  const set = (patch: Partial<TemplateDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const found = templateDraftError(draft);
    setProblem(found);
    if (found) return;
    if (!template) {
      create.mutate({ householdId: household.id, ...templateInput(draft) }, { onSuccess: onDone });
      return;
    }
    const changes = changedFields(templateInput(draft), templateInput(original));
    if (Object.keys(changes).length === 0) onDone();
    else update.mutate({ householdId: household.id, templateId: template.id, ...changes }, { onSuccess: onDone });
  }
  return (
    <Card>
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="template-form">
        <TextField label={t("maintenance.form.title")} value={draft.title} maxLength={120} required onChange={(event) => set({ title: event.target.value })} />
        <RecurrenceFields draft={draft} set={set} />
        <SelectField
          label={t("maintenance.templates.month")}
          value={draft.month}
          options={[{ value: "", label: t("maintenance.templates.noMonth") }, ...MONTHS.map((month) => ({ value: String(month), label: format.dateTime(new Date(Date.UTC(2024, month - 1, 1)), { month: "long", timeZone: "UTC" }) }))]}
          onChange={(event) => set({ month: event.target.value })}
        />
        <TextAreaField label={t("maintenance.form.instructions")} value={draft.description} maxLength={4_000} onChange={(event) => set({ description: event.target.value })} />
        <LinesField legend={t("maintenance.tasks.steps")} itemLabel={(number) => t("maintenance.form.step", { number })} addLabel={t("maintenance.form.addStep")} max={MAX_CHECKLIST_STEPS} maxLength={200} value={draft.steps} onChange={(steps) => set({ steps })} />
        <LinesField legend={t("maintenance.supplies.title")} itemLabel={(number) => t("maintenance.form.supply", { number })} addLabel={t("maintenance.form.addSupply")} max={MAX_SUPPLIES} maxLength={120} value={draft.supplies} onChange={(supplies) => set({ supplies })} />
        <TextField label={t("maintenance.form.minutes")} type="number" inputMode="numeric" min={1} max={MAX_MINUTES} value={draft.minutes} onChange={(event) => set({ minutes: event.target.value })} />
        <CheckboxField label={t("maintenance.form.professional")} checked={draft.requiresProfessional} onChange={(event) => set({ requiresProfessional: event.target.checked })} />
        <details open={draft.categoryKeys.length > 0 || undefined}>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm">{t("maintenance.templates.categories", { count: draft.categoryKeys.length })}</summary>
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="mb-2 text-sm text-muted">{t("maintenance.templates.categoriesHint")}</legend>
            {categories.map(({ key, label }) => (
              <CheckboxField key={key} label={label} checked={draft.categoryKeys.includes(key)} onChange={(event) => set({ categoryKeys: toggled(draft.categoryKeys, key, event.target.checked) })} />
            ))}
          </fieldset>
        </details>
        <FormActions problem={problem ? t(`maintenance.form.error.${problem}`, { max: MAX_RECURRENCE_EVERY }) : null} error={mutation.error} pending={mutation.isPending} onCancel={onDone} />
      </form>
    </Card>
  );
}
