import { useState } from "react";
import { useTranslations } from "use-intl";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { useCreateTask, useTaskTemplates } from "@fogarr/module-maintenance/client/use-tasks";
import type { Template } from "@fogarr/module-maintenance/domain/types";
import type { HouseholdView } from "@/core/household";
import { CheckboxField, ConfirmDialog, TextField } from "@/ui";
import { ErrorNote, mayDo } from "./shared";
import { useRecurrenceText } from "./task-text";

/**
 * «¿Quieres programar su mantenimiento?» (RF-MAN-24, F-01 y F-06): las plantillas aplicables, SIN
 * marcar, cada una con su primera fecha. Crea una tarea por plantilla marcada; si alguna falla,
 * las creadas dejan de ofrecerse y se puede reintentar el resto.
 */
export function TemplateSuggestions({ household, templates, target, onClose }: { household: HouseholdView; templates: readonly Template[]; target: { propertyId: string; assetId?: string }; onClose(): void }) {
  const t = useTranslations();
  const recurrenceText = useRecurrenceText();
  const create = useCreateTask();
  const [chosen, setChosen] = useState<Readonly<Record<string, string>>>({});
  const [created, setCreated] = useState<readonly string[]>([]);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const [saving, setSaving] = useState(false);
  const offered = templates.filter((template) => !created.includes(template.key));
  const picked = offered.filter((template) => chosen[template.key] !== undefined);
  const invalid = picked.some((template) => !isPlainDate(chosen[template.key] ?? ""));

  async function save(): Promise<void> {
    setSaving(true);
    setFailure(null);
    try {
      for (const template of picked) {
        await create.mutateAsync({ householdId: household.id, ...target, templateKey: template.key, dueDate: chosen[template.key] ?? template.suggestedDueDate });
        setCreated((current) => [...current, template.key]);
      }
      onClose();
    } catch (error) {
      setFailure({ error });
    } finally {
      setSaving(false);
    }
  }

  return (
    <ConfirmDialog
      open
      title={t("maintenance.suggestions.title")}
      confirmLabel={t("maintenance.suggestions.confirm", { count: picked.length })}
      cancelLabel={t("maintenance.suggestions.later")}
      pending={saving}
      confirmDisabled={picked.length === 0 || invalid}
      onConfirm={() => void save()}
      onCancel={onClose}
    >
      <p>{t("maintenance.suggestions.body")}</p>
      <div className="flex flex-col gap-3 text-text" data-testid="template-suggestions">
        {offered.map((template) => {
          const date = chosen[template.key];
          return (
            <div key={template.key} className="flex flex-col gap-2">
              <CheckboxField
                label={template.title}
                description={recurrenceText(template.recurrence)}
                checked={date !== undefined}
                onChange={(event) =>
                  setChosen(({ [template.key]: _removed, ...rest }) => (event.target.checked ? { ...rest, [template.key]: template.suggestedDueDate } : rest))
                }
              />
              {date === undefined ? null : (
                <TextField
                  label={t("maintenance.form.firstDate")}
                  aria-label={t("maintenance.suggestions.dateOf", { title: template.title })}
                  type="date"
                  value={date}
                  required
                  onChange={(event) => setChosen((current) => ({ ...current, [template.key]: event.target.value }))}
                />
              )}
            </div>
          );
        })}
      </div>
      <ErrorNote error={failure?.error} />
    </ConfirmDialog>
  );
}

/** Las que se sugieren para un elemento recién guardado; sin ninguna (o sin permiso), sigue sin preguntar. */
export function useAssetSuggestions(household: HouseholdView, categoryKey: string | undefined): { ready: boolean; templates: readonly Template[] } {
  const enabled = categoryKey !== undefined && mayDo(household, "maintenance.task.create");
  const list = useTaskTemplates(household.id, categoryKey ? { assetCategoryKey: categoryKey } : {}, { enabled });
  return { ready: !enabled || !list.isPending, templates: enabled ? (list.data?.items ?? []) : [] };
}
