import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { visibilityLoss } from "@fogarr/module-lists/domain/sharing";
import { LIST_DESCRIPTION_MAX, LIST_NAME_MAX, LIST_TYPES, type TemplateSummary } from "@fogarr/module-lists/domain/types";
import type { SelectableVisibility } from "@fogarr/module-lists/domain/visibility";
import { failureText } from "@/core/api";
import { Button, SelectField, TextField } from "@/ui";
import { PeopleField, type Person } from "./people";

export interface ListFormValue {
  name: string;
  /** Tipo de la lista (enumerado abierto: una lista de un tipo nuevo se edita igual). */
  type: string;
  description: string;
  visibility: string;
  /** Con quién se comparte, si `visibility` es `RESTRICTED`; sin contar a quien la crea. */
  sharedWithMemberIds: string[];
  /** Plantilla con la que empieza una lista nueva; vacío, ninguna. */
  templateId: string;
}

/**
 * Alta y edición de una lista (RF-LIS-01, RF-LIS-02, RF-LIS-03, RF-LIS-26). El tipo solo se elige al
 * crear (RF-LIS-01 CA4), y empezar desde una plantilla (RF-LIS-21 CA2) lo fija. Quién la ve no se ofrece
 * en el hogar personal (RF-LIS-02 CA4) y, a quien no puede cambiarlo, se le dice por qué.
 */
export function ListForm({
  initial,
  mode,
  visibilities,
  createdByMe = true,
  people,
  templates = [],
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  initial: ListFormValue;
  mode: "create" | "edit";
  /** Las que puede elegir esta persona (`visibilityOptions`); `null`, en el hogar personal, no se enseña nada. */
  visibilities: readonly SelectableVisibility[] | null;
  createdByMe?: boolean;
  /** Las demás personas del hogar. */
  people: readonly Person[];
  templates?: readonly TemplateSummary[];
  pending: boolean;
  error: unknown;
  onSubmit(value: ListFormValue): void;
  onCancel(): void;
}) {
  const t = useTranslations();
  const [value, setValue] = useState(initial);
  const set = (patch: Partial<ListFormValue>) => setValue((current) => ({ ...current, ...patch }));
  const usable = templates.filter((template) => (LIST_TYPES as readonly string[]).includes(template.type));
  const loss = mode === "edit" ? visibilityLoss(initial.visibility, value.visibility) : null;
  const isOpening = mode === "edit" && initial.visibility !== "HOUSEHOLD" && value.visibility === "HOUSEHOLD";
  const wasRestricted = mode === "edit" && initial.visibility === "RESTRICTED";

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (pending || !value.name.trim()) return;
    const shared = value.visibility === "RESTRICTED" ? people.filter((person) => value.sharedWithMemberIds.includes(person.id)).map((person) => person.id) : [];
    onSubmit({ ...value, name: value.name.trim(), description: value.description.trim(), sharedWithMemberIds: shared });
  }

  function chooseTemplate(templateId: string): void {
    const template = usable.find((entry) => entry.id === templateId);
    set({ templateId, ...(template ? { type: template.type, name: value.name.trim() ? value.name : template.name.slice(0, LIST_NAME_MAX) } : {}) });
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} data-testid={`list-form-${mode}`}>
      <TextField
        label={t("lists.form.name")}
        placeholder={t("lists.form.namePlaceholder")}
        value={value.name}
        maxLength={LIST_NAME_MAX}
        required
        onChange={(event) => set({ name: event.target.value })}
      />
      {mode === "create" && usable.length > 0 ? (
        <SelectField
          label={t("lists.form.template")}
          value={value.templateId}
          options={[
            { value: "", label: t("lists.form.noTemplate") },
            ...usable.map((template) => ({ value: template.id, label: t("lists.form.templateOption", { name: template.name, type: t(`lists.type.${template.type as (typeof LIST_TYPES)[number]}`) }) })),
          ]}
          onChange={(event) => chooseTemplate(event.target.value)}
        />
      ) : null}
      {mode === "create" ? (
        <SelectField
          label={t("lists.form.type")}
          hint={t("lists.form.typeFixed")}
          value={value.type}
          options={LIST_TYPES.map((type) => ({ value: type, label: t(`lists.type.${type}`) }))}
          // Una plantilla solo vale para listas de su tipo.
          onChange={(event) => set({ type: event.target.value, templateId: "" })}
        />
      ) : null}
      <TextField label={t("lists.form.description")} value={value.description} maxLength={LIST_DESCRIPTION_MAX} onChange={(event) => set({ description: event.target.value })} />
      {visibilities !== null && visibilities.length > 1 ? (
        <>
          <SelectField
            label={t("lists.form.visibility")}
            {...(value.visibility === "PRIVATE" ? { hint: t("lists.form.privateHint") } : !createdByMe && !visibilities.includes("RESTRICTED") ? { hint: t("lists.sharing.restrictedByCreator") } : {})}
            value={value.visibility}
            options={visibilities.map((visibility) => ({ value: visibility, label: t(`lists.visibility.${visibility}`) }))}
            onChange={(event) => set({ visibility: event.target.value })}
          />
          {value.visibility !== "RESTRICTED" ? null : wasRestricted ? (
            <p className="text-sm text-muted">{t("lists.sharing.editedApart")}</p>
          ) : (
            <PeopleField people={people} selected={value.sharedWithMemberIds} onChange={(sharedWithMemberIds) => set({ sharedWithMemberIds })} />
          )}
          {isOpening ? (
            <output className="block rounded-card border border-border bg-background px-3 py-2 text-sm" data-testid="visibility-opens">
              {t("lists.sharing.opensToHousehold")} {wasRestricted && !createdByMe ? t("lists.sharing.opensForGood") : null}
            </output>
          ) : null}
          {loss ? (
            <output className="block rounded-card border border-border bg-background px-3 py-2 text-sm" data-testid="visibility-loss">
              {t(loss === "history" ? "lists.sharing.losesHistory" : "lists.sharing.losesAssignees")}
            </output>
          ) : null}
        </>
      ) : null}
      {visibilities?.length === 1 && visibilities[0] ? (
        <p className="text-sm text-muted" data-testid="visibility-fixed">
          {t(visibilities[0] === "HOUSEHOLD" ? "lists.sharing.fixedAdmin" : "lists.sharing.fixedCreator", { visibility: t(`lists.visibility.${visibilities[0]}`) })}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(error, t)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || value.name.trim().length === 0}>
          {mode === "create" ? t("lists.form.create") : t("lists.form.save")}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={pending}>
          {t("lists.form.cancel")}
        </Button>
      </div>
    </form>
  );
}
