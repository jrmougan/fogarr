import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { newItemId } from "@fogarr/module-lists/client/use-lists";
import { useApplyTemplate, useCreateTemplate, useTemplates } from "@fogarr/module-lists/client/use-organize";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { LIST_NAME_MAX, type List, type ListType, type TemplateApplied } from "@fogarr/module-lists/domain/types";
import { isVisibleToHousehold } from "@fogarr/module-lists/domain/visibility";
import { failureText } from "@/core/api";
import { CheckboxField, ConfirmDialog, SelectField, TextField } from "@/ui";

function Failure({ error }: { error: unknown }) {
  const t = useTranslations();
  return error ? (
    <p role="alert" className="text-danger">
      {failureText(error, t)}
    </p>
  ) : null;
}

/** «Guardar como plantilla» (RF-LIS-21 CA1 y CA5): si no ve la lista todo el hogar, hay que confirmar que la plantilla sí se verá. */
export function SaveTemplateDialog({ householdId, list, onClose, onSaved }: { householdId: string; list: List; onClose(): void; onSaved(name: string): void }) {
  const t = useTranslations();
  const create = useCreateTemplate(householdId);
  // Se pone al abrir: reintentar tras un fallo no crea otra plantilla.
  const [id] = useState(newItemId);
  const [name, setName] = useState(list.name);
  const [accepted, setAccepted] = useState(false);
  const exposes = !isVisibleToHousehold(list);
  const clean = name.trim();
  return (
    <ConfirmDialog
      open
      title={t("lists.templates.saveFrom")}
      confirmLabel={t("lists.templates.save")}
      cancelLabel={t("lists.form.cancel")}
      pending={create.isPending}
      confirmDisabled={clean === "" || (exposes && !accepted)}
      onCancel={onClose}
      onConfirm={() => create.mutate({ id, name: clean, fromListId: list.id, ...(exposes ? { shareWithHousehold: true } : {}) }, { onSuccess: (template) => onSaved(template.name) })}
    >
      <div className="flex flex-col gap-3 text-text" data-testid="save-template">
        <p>{t("lists.templates.saveFromBody")}</p>
        <TextField label={t("lists.templates.name")} value={name} maxLength={LIST_NAME_MAX} required onChange={(event) => setName(event.target.value)} />
        {exposes ? (
          <>
            <p className="font-medium">{t("lists.templates.exposes")}</p>
            <CheckboxField label={t("lists.templates.exposesConfirm")} checked={accepted} onChange={(event) => setAccepted(event.target.checked)} />
          </>
        ) : null}
        <Failure error={create.error} />
      </div>
    </ConfirmDialog>
  );
}

/** «Añadir desde plantilla» (RF-LIS-21 CA3): solo las del tipo de la lista. */
export function ApplyTemplateDialog({ householdId, list, onClose, onApplied }: { householdId: string; list: List; onClose(): void; onApplied(result: TemplateApplied): void }) {
  const t = useTranslations();
  const templates = useTemplates(householdId);
  const apply = useApplyTemplate(householdId, list.id);
  const [chosen, setChosen] = useState("");
  const options = (templates.data?.items ?? []).filter((template) => template.type === list.type);
  const templateId = options.some((template) => template.id === chosen) ? chosen : options.length === 1 ? (options[0]?.id ?? "") : "";
  return (
    <ConfirmDialog
      open
      title={t("lists.templates.apply")}
      confirmLabel={t("lists.templates.applyConfirm")}
      cancelLabel={t("lists.form.cancel")}
      pending={apply.isPending}
      confirmDisabled={templateId === ""}
      onCancel={onClose}
      onConfirm={() => apply.mutate(templateId, { onSuccess: onApplied })}
    >
      <div className="flex flex-col gap-3 text-text" data-testid="apply-template">
        {templates.isPending ? <p>{t("common.loading")}</p> : null}
        {templates.isSuccess && options.length === 0 ? <NoTemplates householdId={householdId} type={list.type} /> : null}
        {options.length > 0 ? (
          <>
            <p>{t("lists.templates.applyBody")}</p>
            <TemplateSelect value={templateId} options={options} onChange={setChosen} />
          </>
        ) : null}
        <Failure error={templates.error ?? apply.error} />
      </div>
    </ConfirmDialog>
  );
}

export function TemplateSelect({ value, options, onChange }: { value: string; options: ReadonlyArray<{ id: string; name: string }>; onChange(id: string): void }) {
  const t = useTranslations();
  return (
    <SelectField
      label={t("lists.templates.choose")}
      value={value}
      options={[...(value === "" ? [{ value: "", label: t("lists.templates.choosePlaceholder") }] : []), ...options.map((template) => ({ value: template.id, label: template.name }))]}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** No hay plantillas del tipo de esta lista: dónde se crean. */
export function NoTemplates({ householdId, type }: { householdId: string; type: string }) {
  const t = useTranslations();
  return (
    <div className="flex flex-col">
      <p>{t("lists.templates.noneOfType", { type: t(`lists.type.${capabilitiesOf(type).known ? (type as ListType) : "unknown"}`) })}</p>
      <Link to="/h/$householdId/lists/templates" params={{ householdId }} className="flex min-h-11 items-center self-start text-primary hover:underline">
        {t("lists.templates.manageLink")}
      </Link>
    </div>
  );
}
