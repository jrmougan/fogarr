import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { newItemId } from "@fogarr/module-lists/client/use-lists";
import { useDeleteTemplate, useTemplate, useTemplates } from "@fogarr/module-lists/client/use-organize";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import type { ListType, TemplateSummary } from "@fogarr/module-lists/domain/types";
import { failureText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, ConfirmDialog, Icon } from "@/ui";
import { canWriteHousehold } from "../components/read-only";
import { TemplateEditor } from "../components/template-editor";

/** Plantillas del hogar (RF-LIS-21 CA4): las ve cualquiera con acceso a Listas; crearlas y cambiarlas, con `lists.template.manage`. */
export function TemplatesPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const templates = useTemplates(household.id);
  const remove = useDeleteTemplate(household.id);
  const [open, setOpen] = useState<string | null>(null);
  // El id de la que se está creando: repetir el envío tras un fallo no crea otra.
  const [creating, setCreating] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<TemplateSummary | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canManage = canWriteHousehold(household) && can(household, "lists.template.manage");
  const items = templates.data?.items ?? [];

  function onSaved(name: string): void {
    setOpen(null);
    setCreating(null);
    setNotice(t("lists.templates.saved", { name }));
  }

  return (
    <div className="flex flex-col gap-4" data-testid="templates-page">
      <div className="flex flex-col gap-1">
        <Link to="/h/$householdId/lists" params={{ householdId: household.id }} className="flex min-h-11 items-center self-start text-sm text-primary hover:underline">
          {t("lists.detail.back")}
        </Link>
        <h1 className="text-xl font-bold">{t("lists.templates.title")}</h1>
        <p className="text-sm text-muted">{t("lists.templates.intro")}</p>
      </div>

      {canWriteHousehold(household) ? null : <output className="block rounded-card border border-border bg-surface px-3 py-2 text-sm">{t("lists.detail.readOnlyBanner")}</output>}
      {canManage && creating === null ? (
        <Button
          className="self-start"
          onClick={() => {
            setNotice(null);
            setOpen(null);
            setCreating(newItemId());
          }}
        >
          <Icon name="Plus" size={18} />
          {t("lists.templates.new")}
        </Button>
      ) : null}
      {creating !== null ? <TemplateEditor householdId={household.id} templateId={creating} template={null} readOnly={false} onClose={() => setCreating(null)} onSaved={onSaved} /> : null}

      {notice ? <output className="block text-sm text-muted">{notice}</output> : null}
      {templates.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {templates.isError ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(templates.error, t)}
        </p>
      ) : null}
      {templates.isSuccess && items.length === 0 && creating === null ? <p className="text-sm text-muted">{t(canManage ? "lists.templates.empty" : "lists.templates.emptyReadOnly")}</p> : null}

      <ul className="flex flex-col gap-2">
        {items.map((template) => (
          <li key={template.id} className="flex flex-col gap-2 rounded-card border border-border bg-surface px-3 py-2" data-testid="template" data-template={template.name}>
            <div className="flex items-center gap-2">
              <Icon name={template.icon ?? capabilitiesOf(template.type).icon} size={20} className="shrink-0 text-primary" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium break-words">{template.name}</span>
                <span className="text-sm text-muted">
                  {t("lists.templates.summary", { type: t(`lists.type.${capabilitiesOf(template.type).known ? (template.type as ListType) : "unknown"}`), count: template.itemCount })}
                </span>
              </span>
              <button
                type="button"
                aria-expanded={open === template.id}
                aria-label={t(canManage ? "lists.templates.edit" : "lists.templates.view", { name: template.name })}
                onClick={() => {
                  setNotice(null);
                  setCreating(null);
                  setOpen((current) => (current === template.id ? null : template.id));
                }}
                className={iconButton}
              >
                <Icon name={canManage ? "Pencil" : "ChevronDown"} size={18} />
              </button>
              {canManage ? (
                <button
                  type="button"
                  aria-label={t("lists.templates.delete", { name: template.name })}
                  onClick={() => {
                    remove.reset();
                    setDeleting(template);
                  }}
                  className={iconButton}
                >
                  <Icon name="Trash2" size={18} />
                </button>
              ) : null}
            </div>
            {open === template.id ? <OpenTemplate householdId={household.id} templateId={template.id} readOnly={!canManage || !capabilitiesOf(template.type).known} onClose={() => setOpen(null)} onSaved={onSaved} /> : null}
          </li>
        ))}
      </ul>

      <ConfirmDialog
        open={deleting !== null}
        title={t("lists.templates.deleteTitle", { name: deleting?.name ?? "" })}
        confirmLabel={t("lists.templates.deleteConfirm")}
        cancelLabel={t("lists.form.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting) return;
          const { id, name } = deleting;
          // Su editor se cierra antes: si no, volvería a pedir una plantilla que ya no está.
          setOpen((current) => (current === id ? null : current));
          remove.mutate(id, {
            onSuccess: () => {
              setDeleting(null);
              setNotice(t("lists.templates.deleted", { name }));
            },
          });
        }}
      >
        <p>{t("lists.templates.deleteBody")}</p>
        {remove.isError ? (
          <p role="alert" className="text-danger">
            {failureText(remove.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}

const iconButton = "flex size-11 shrink-0 items-center justify-center rounded-card text-muted hover:text-text";

function OpenTemplate({ householdId, templateId, readOnly, onClose, onSaved }: { householdId: string; templateId: string; readOnly: boolean; onClose(): void; onSaved(name: string): void }) {
  const t = useTranslations();
  const template = useTemplate(householdId, templateId);
  if (template.isPending) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  if (template.isError) {
    return (
      <p role="alert" className="text-sm text-danger">
        {failureText(template.error, t)}
      </p>
    );
  }
  return <TemplateEditor householdId={householdId} templateId={templateId} template={template.data} readOnly={readOnly} onClose={onClose} onSaved={onSaved} />;
}
