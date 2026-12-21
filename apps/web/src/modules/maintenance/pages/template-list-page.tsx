import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { normalizeText } from "@fogarr/core/lib/text";
import { useCreateTemplate, useRemoveTemplate, useTaskTemplates } from "@fogarr/module-maintenance/client/use-tasks";
import type { Template } from "@fogarr/module-maintenance/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, ConfirmDialog, Icon, TextField } from "@/ui";
import { TabbedPage } from "../components/page";
import { actionLinkClass, ErrorNote, Loaded, mayDo } from "../components/shared";
import { useRecurrenceText } from "../components/task-text";
import { TemplateForm } from "../components/template-form";

/** Plantillas (`/templates`, RF-MAN-23 y 25): las del hogar, que se editan, y las de sistema, que se duplican. */
export function TemplateListPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const recurrenceText = useRecurrenceText();
  const templates = useTaskTemplates(household.id);
  const duplicate = useCreateTemplate();
  const remove = useRemoveTemplate();
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Template | null>(null);
  const [query, setQuery] = useState("");
  const writable = mayDo(household, "maintenance.template.manage");

  const row = (template: Template) =>
    editing === template.id ? (
      <li key={template.id}>
        <TemplateForm household={household} template={template} onDone={() => setEditing(null)} />
      </li>
    ) : (
      <li key={template.id} className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3" data-template={template.title} data-testid="template-item">
        <div>
          <p className="font-medium break-words">{template.title}</p>
          <p className="text-sm text-muted">{[recurrenceText(template.recurrence), template.requiresProfessional ? t("maintenance.form.professional") : null].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {mayDo(household, "maintenance.task.create") ? (
            <Link to="/h/$householdId/maintenance/tasks/new" params={{ householdId: household.id }} search={{ template: template.key }} className={actionLinkClass} aria-label={t("maintenance.templates.useOf", { title: template.title })}>
              {t("maintenance.templates.use")}
            </Link>
          ) : null}
          {writable ? (
            <Button variant="secondary" disabled={duplicate.isPending} aria-label={t("maintenance.templates.duplicateOf", { title: template.title })} onClick={() => duplicate.mutate({ householdId: household.id, fromTemplateId: template.id }, { onSuccess: (saved) => setEditing(saved.id) })}>
              {t("maintenance.assets.duplicate")}
            </Button>
          ) : null}
          {writable && !template.isSystem ? (
            <>
              <Button variant="secondary" onClick={() => setEditing(template.id)} aria-label={t("maintenance.common.editOf", { name: template.title })}>
                {t("maintenance.common.edit")}
              </Button>
              <Button variant="secondary" onClick={() => setRemoving(template)} aria-label={t("maintenance.common.removeOf", { name: template.title })}>
                {t("maintenance.common.remove")}
              </Button>
            </>
          ) : null}
        </div>
      </li>
    );

  return (
    <TabbedPage
      household={household}
      title={t("maintenance.tabs.templates")}
      testId="templates-page"
      action={
        writable && editing !== "new" ? (
          <Button onClick={() => setEditing("new")} data-testid="template-new">
            <Icon name="Plus" />
            {t("maintenance.templates.new")}
          </Button>
        ) : null
      }
    >
      {editing === "new" ? <TemplateForm household={household} onDone={() => setEditing(null)} /> : null}
      <TextField label={t("maintenance.templates.search")} type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
      <ErrorNote error={duplicate.error} />
      <Loaded query={templates}>
        {({ items }) => {
          const matching = items.filter((template) => normalizeText(template.title).includes(normalizeText(query)));
          const own = matching.filter((template) => !template.isSystem);
          const system = matching.filter((template) => template.isSystem);
          return (
            <>
              <section className="flex flex-col gap-2">
                <h2 className="text-base font-semibold">{t("maintenance.templates.group.own")}</h2>
                {own.length === 0 ? <p className="text-sm text-muted">{t(query ? "maintenance.templates.noMatch" : "maintenance.templates.noOwn")}</p> : <ul className="flex flex-col gap-2">{own.map(row)}</ul>}
              </section>
              <section className="flex flex-col gap-2">
                <h2 className="text-base font-semibold">{t("maintenance.templates.group.system")}</h2>
                {system.length === 0 ? <p className="text-sm text-muted">{t("maintenance.templates.noMatch")}</p> : <ul className="flex flex-col gap-2">{system.map(row)}</ul>}
              </section>
            </>
          );
        }}
      </Loaded>
      <ConfirmDialog
        open={removing !== null}
        title={t("maintenance.templates.removeTitle", { title: removing?.title ?? "" })}
        confirmLabel={t("maintenance.common.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) remove.mutate({ householdId: household.id, templateId: removing.id }, { onSuccess: () => setRemoving(null) });
        }}
      >
        <p>{t("maintenance.templates.removeBody")}</p>
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </TabbedPage>
  );
}
