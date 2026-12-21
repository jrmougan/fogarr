import { useState } from "react";
import { useTranslations } from "use-intl";
import { useAsset } from "@fogarr/module-maintenance/client/use-assets";
import { useIssue } from "@fogarr/module-maintenance/client/use-issues";
import { useProperties } from "@fogarr/module-maintenance/client/use-properties";
import { useTask, useTaskTemplates } from "@fogarr/module-maintenance/client/use-tasks";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import { normalizeText } from "@fogarr/core/lib/text";
import type { Property, Template } from "@fogarr/module-maintenance/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, Icon, TextField } from "@/ui";
import { ChildPage, ReadOnlyNote } from "../components/page";
import { Loaded, mayDo } from "../components/shared";
import { applyTemplate, newTaskDraft, type TaskDraft } from "../components/task-draft";
import { TaskForm } from "../components/task-form";
import { useRecurrenceText } from "../components/task-text";
import type { PresetSearch } from "./search";


/** Primer paso del alta (RF-MAN-23): «En blanco» o una plantilla; con elemento, primero las suyas. */
export function TemplateChooser({ templates, categoryKey, onChoose }: { templates: readonly Template[]; categoryKey?: string | undefined; onChoose(template: Template | null): void }) {
  const t = useTranslations();
  const recurrenceText = useRecurrenceText();
  const [query, setQuery] = useState("");
  const matching = templates.filter((template) => normalizeText(template.title).includes(normalizeText(query)));
  const suggested = categoryKey ? matching.filter((template) => template.assetCategoryKeys.includes(categoryKey)) : [];
  const groups = [
    { key: "suggested", items: suggested },
    { key: "own", items: matching.filter((template) => !template.isSystem && !suggested.includes(template)) },
    { key: "system", items: matching.filter((template) => template.isSystem && !suggested.includes(template)) },
  ];
  return (
    <div className="flex flex-col gap-4" data-testid="template-chooser">
      <Button variant="secondary" className="self-start" onClick={() => onChoose(null)} data-testid="task-blank">
        <Icon name="Plus" />
        {t("maintenance.templates.blank")}
      </Button>
      <TextField label={t("maintenance.templates.search")} type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
      {matching.length === 0 ? <p className="text-sm text-muted">{t("maintenance.templates.noMatch")}</p> : null}
      {groups.map(({ key, items }) =>
        items.length === 0 ? null : (
          <section key={key} className="flex flex-col gap-2">
            <h2 className="text-base font-semibold">{t(`maintenance.templates.group.${key}`)}</h2>
            <ul className="flex flex-col gap-2">
              {items.map((template) => (
                <li key={template.id}>
                  <button
                    type="button"
                    onClick={() => onChoose(template)}
                    className="flex min-h-11 w-full flex-col items-start rounded-card border border-border bg-surface p-3 text-left hover:border-primary focus-visible:outline-2 focus-visible:outline-primary"
                    data-template={template.key}
                  >
                    <span className="font-medium">{template.title}</span>
                    <span className="text-sm text-muted">{recurrenceText(template.recurrence)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ),
      )}
    </div>
  );
}

function NewTask({ household, properties, preset, onSaved, onCancel }: { household: HouseholdView; properties: readonly Property[]; preset: PresetSearch; onSaved(taskId: string): void; onCancel(): void }) {
  const today = useToday(household.timezone);
  const templates = useTaskTemplates(household.id);
  // «Convertir en tarea» (RF-MAN-38): vivienda, elemento y título salen de la incidencia.
  const issue = useIssue(household.id, preset.issueId ?? "", { enabled: preset.issueId !== undefined });
  const assetId = preset.assetId ?? issue.data?.assetId ?? undefined;
  const asset = useAsset(household.id, assetId ?? "", { enabled: assetId !== undefined });
  const [chosen, setChosen] = useState<Template | null | undefined>(undefined);
  // `null`: en blanco. `undefined`: por elegir. Con `?template=`, ya elegida; desde una incidencia, en blanco.
  const suggested = preset.template ? templates.data?.items.find((item) => item.key === preset.template) : preset.issueId ? null : undefined;
  const template = chosen === undefined ? suggested : chosen;

  if (preset.issueId && !issue.data) return <Loaded query={issue}>{() => null}</Loaded>;
  if (assetId && asset.isPending) return <Loaded query={asset}>{() => null}</Loaded>;
  const propertyId = asset.data?.propertyId ?? properties.find((property) => property.id === (preset.propertyId ?? issue.data?.propertyId))?.id ?? properties.find((property) => property.isDefault)?.id ?? properties[0]?.id;

  if (template !== undefined) {
    const start: TaskDraft = newTaskDraft(today, { propertyId, assetId: asset.data?.id });
    // Una vez al año, para que no vuelva a pasar; se puede cambiar.
    const blank: TaskDraft = issue.data ? { ...start, unit: "YEAR", dueDate: addToPlainDate(today, { months: 12 }), title: issue.data.title, roomId: asset.data ? "" : (issue.data.roomId ?? "") } : start;
    return <TaskForm household={household} properties={properties} initial={template ? applyTemplate(blank, template) : blank} onSaved={onSaved} onCancel={onCancel} />;
  }
  return <Loaded query={templates}>{(data) => <TemplateChooser templates={data.items} categoryKey={asset.data?.categoryKey} onChoose={setChosen} />}</Loaded>;
}

/** Alta de una tarea (`/tasks/new`): desde plantilla o en blanco (RF-MAN-17 y RF-MAN-23). */
export function TaskNewPage({ household, preset, onSaved, onCancel }: { household: HouseholdView; preset: PresetSearch; onSaved(taskId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const properties = useProperties(household.id);
  return (
    <ChildPage household={household} parent="tasks" title={t("maintenance.form.newTask")} testId="task-new-page">
      {mayDo(household, "maintenance.task.create") ? (
        <Loaded query={properties}>{(data) => <NewTask household={household} properties={data.items} preset={preset} onSaved={onSaved} onCancel={onCancel} />}</Loaded>
      ) : (
        <Card>
          <ReadOnlyNote />
        </Card>
      )}
    </ChildPage>
  );
}

/** Edición de una tarea (`/tasks/{taskId}/edit`). */
export function TaskEditPage({ household, taskId, onDone }: { household: HouseholdView; taskId: string; onDone(): void }) {
  const t = useTranslations();
  const task = useTask(household.id, taskId);
  // Con las archivadas: la tarea puede ser de una de ellas.
  const properties = useProperties(household.id, { includeArchived: true });
  return (
    <ChildPage household={household} parent="tasks" title={t("maintenance.form.editTask")} testId="task-edit-page">
      {mayDo(household, "maintenance.task.update") ? (
        <Loaded query={task} notFound={t("maintenance.tasks.missing")}>
          {(data) => (
            <Loaded query={properties}>
              {(list) => (
                <TaskForm household={household} task={data} properties={list.items.filter((property) => property.archivedAt === null || property.id === data.propertyId)} onSaved={onDone} onCancel={onDone} />
              )}
            </Loaded>
          )}
        </Loaded>
      ) : (
        <Card>
          <ReadOnlyNote />
        </Card>
      )}
    </ChildPage>
  );
}
