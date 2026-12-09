import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateTag, useRemoveTag, useTags, useUpdateTag } from "@fogarr/module-expenses/client/use-tags";
import { DEFAULT_TAG_COLOR, TAG_NAME_MAX } from "@fogarr/module-expenses/domain/categories";
import type { Tag } from "@fogarr/module-expenses/domain/types";
import { errorText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, TextField } from "@/ui";
import { ColorDot } from "../components/color-dot";
import { ExpensesTabs } from "../components/expenses-tabs";

const colorClass = "h-11 w-14 cursor-pointer rounded-card border border-border bg-background p-1";

function TagForm({ initial, pending, error, submitLabel, onSubmit, onCancel }: { initial: { name: string; color: string }; pending: boolean; error: unknown; submitLabel: string; onSubmit(value: { name: string; color: string }): void; onCancel?: () => void }) {
  const t = useTranslations();
  const [name, setName] = useState(initial.name);
  const [color, setColor] = useState(initial.color);
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!pending && name.trim()) onSubmit({ name: name.trim(), color });
  }
  return (
    <form className="flex w-full flex-col gap-3" onSubmit={submit}>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-40 flex-1">
          <TextField label={t("expenses.tags.name")} value={name} maxLength={TAG_NAME_MAX} required onChange={(event) => setName(event.target.value)} />
        </div>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("expenses.tags.color")}
          <input type="color" value={color} onChange={(event) => setColor(event.target.value)} className={colorClass} />
        </label>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(error) ?? t("core.server.unreachable")}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={pending || name.trim().length === 0}>
          {submitLabel}
        </Button>
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={pending}>
            {t("common.cancel")}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** Etiquetas de color del hogar (RF-GAS-47): crear, renombrar, recolorear y borrar. */
export function TagsPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const tags = useTags(household.id);
  const create = useCreateTag();
  const update = useUpdateTag();
  const remove = useRemoveTag();
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Tag | null>(null);
  // Tras crear una etiqueta, el formulario de alta se vacía volviéndolo a montar.
  const [createKey, setCreateKey] = useState(0);
  const manage = household.status === "ACTIVE" && can(household, "expenses.tag.manage");
  const items = tags.data?.items ?? [];

  return (
    <div className="flex flex-col gap-4" data-testid="expenses-tags">
      <h1 className="text-xl font-bold">{t("expenses.nav.tags")}</h1>
      <ExpensesTabs household={household} />
      {tags.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {tags.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t("expenses.tags.loadError")}
        </p>
      ) : null}
      <Card>
        {items.length === 0 && tags.isSuccess ? <p className="text-sm text-muted">{t("expenses.tags.empty")}</p> : null}
        <ul className="flex flex-col gap-2" data-testid="tags-list">
          {items.map((tag) => (
            <li key={tag.id} className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3" data-tag={tag.name}>
              {editing === tag.id ? (
                <TagForm
                  initial={tag}
                  pending={update.isPending}
                  error={update.error}
                  submitLabel={t("common.save")}
                  onCancel={() => {
                    setEditing(null);
                    update.reset();
                  }}
                  onSubmit={(value) => update.mutate({ householdId: household.id, tagId: tag.id, ...value }, { onSuccess: () => setEditing(null) })}
                />
              ) : (
                <>
                  <ColorDot color={tag.color} size={16} />
                  <span className="min-w-0 flex-1 truncate font-medium">{tag.name}</span>
                  {manage ? (
                    <span className="flex gap-1">
                      <Button variant="secondary" onClick={() => setEditing(tag.id)} aria-label={t("expenses.tags.editOf", { name: tag.name })}>
                        {t("expenses.categories.edit")}
                      </Button>
                      <Button variant="secondary" onClick={() => setRemoving(tag)} aria-label={t("expenses.tags.deleteOf", { name: tag.name })}>
                        {t("expenses.categories.delete")}
                      </Button>
                    </span>
                  ) : null}
                </>
              )}
            </li>
          ))}
        </ul>
      </Card>
      {manage ? (
        <Card title={t("expenses.tags.createTitle")}>
          <div data-testid="tag-create">
            <TagForm
              key={createKey}
              initial={{ name: "", color: DEFAULT_TAG_COLOR }}
              pending={create.isPending}
              error={create.error}
              submitLabel={t("expenses.tags.create")}
              onSubmit={(value) => create.mutate({ householdId: household.id, ...value }, { onSuccess: () => setCreateKey((key) => key + 1) })}
            />
          </div>
        </Card>
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        title={t("expenses.tags.deleteTitle", { name: removing?.name ?? "" })}
        confirmLabel={t("expenses.categories.delete")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => {
          setRemoving(null);
          remove.reset();
        }}
        onConfirm={() => {
          if (removing) remove.mutate({ householdId: household.id, tagId: removing.id }, { onSuccess: () => setRemoving(null) });
        }}
      >
        <p>{t("expenses.tags.deleteBody")}</p>
        {remove.isError ? (
          <p role="alert" className="text-danger">
            {errorText(remove.error) ?? t("core.server.unreachable")}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
