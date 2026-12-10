import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { LIST_DESCRIPTION_MAX, LIST_NAME_MAX, LIST_TYPES } from "@fogarr/module-lists/domain/types";
import { SELECTABLE_VISIBILITIES } from "@fogarr/module-lists/domain/visibility";
import { errorText } from "@/core/api";
import { Button, SelectField, TextField } from "@/ui";

export interface ListFormValue {
  name: string;
  /** Tipo de la lista (enumerado abierto: una lista de un tipo nuevo se edita igual). */
  type: string;
  description: string;
  visibility: string;
}

/**
 * Alta y edición de una lista (RF-LIS-01, RF-LIS-02, RF-LIS-03). El tipo solo se elige al
 * crear (RF-LIS-01 CA4); la visibilidad no se ofrece en el hogar personal (RF-LIS-02 CA4) ni a
 * quien no puede cambiarla.
 */
export function ListForm({
  initial,
  mode,
  showVisibility,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  initial: ListFormValue;
  mode: "create" | "edit";
  showVisibility: boolean;
  pending: boolean;
  error: unknown;
  onSubmit(value: ListFormValue): void;
  onCancel(): void;
}) {
  const t = useTranslations();
  const [value, setValue] = useState(initial);
  const set = (patch: Partial<ListFormValue>) => setValue((current) => ({ ...current, ...patch }));

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!pending && value.name.trim()) onSubmit({ ...value, name: value.name.trim(), description: value.description.trim() });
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
      {mode === "create" ? (
        <SelectField
          label={t("lists.form.type")}
          hint={t("lists.form.typeFixed")}
          value={value.type}
          options={LIST_TYPES.map((type) => ({ value: type, label: t(`lists.type.${type}`) }))}
          onChange={(event) => set({ type: event.target.value })}
        />
      ) : null}
      <TextField label={t("lists.form.description")} value={value.description} maxLength={LIST_DESCRIPTION_MAX} onChange={(event) => set({ description: event.target.value })} />
      {showVisibility ? (
        <SelectField
          label={t("lists.form.visibility")}
          {...(value.visibility === "PRIVATE" ? { hint: t("lists.form.privateHint") } : {})}
          value={value.visibility}
          options={SELECTABLE_VISIBILITIES.map((visibility) => ({ value: visibility, label: t(`lists.visibility.${visibility}`) }))}
          onChange={(event) => set({ visibility: event.target.value })}
        />
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(error) ?? t("core.server.unreachable")}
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
