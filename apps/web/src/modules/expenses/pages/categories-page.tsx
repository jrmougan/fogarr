import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import {
  useCategories,
  useCreateCategory,
  useDuplicateCategory,
  useRemoveCategory,
  useReorderCategories,
  useUpdateCategory,
} from "@fogarr/module-expenses/client/use-categories";
import { CATEGORY_COLORS, CATEGORY_ICONS, CATEGORY_NAME_MAX } from "@fogarr/module-expenses/domain/categories";
import type { Category } from "@fogarr/module-expenses/domain/types";
import { errorText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, SelectField, TextField } from "@/ui";
import { CategoryIcon } from "../components/category-icon";
import { ColorDot } from "../components/color-dot";
import { ExpensesTabs } from "../components/expenses-tabs";

interface Appearance {
  name: string;
  emoji: string;
  icon: string;
  hex: string;
}

const EMPTY: Appearance = { name: "", emoji: "🏷️", icon: "Tag", hex: CATEGORY_COLORS[0] };
const swatchClass =
  "flex size-11 items-center justify-center rounded-card border border-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-pressed:border-primary aria-pressed:bg-background";

/** Campos de aspecto de una categoría: nombre, emoji, icono y color de la paleta (RF-GAS-45). */
function AppearanceFields({ value, onChange }: { value: Appearance; onChange(value: Appearance): void }) {
  const t = useTranslations();
  return (
    <>
      <div className="grid grid-cols-[1fr_5rem] gap-2">
        <TextField label={t("expenses.categories.name")} value={value.name} maxLength={CATEGORY_NAME_MAX} required onChange={(event) => onChange({ ...value, name: event.target.value })} />
        <TextField label={t("expenses.categories.emoji")} value={value.emoji} maxLength={16} required onChange={(event) => onChange({ ...value, emoji: event.target.value })} />
      </div>
      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">{t("expenses.categories.icon")}</legend>
        <div className="flex flex-wrap gap-1">
          {CATEGORY_ICONS.map((icon) => (
            <button key={icon} type="button" aria-pressed={value.icon === icon} aria-label={icon} title={icon} className={swatchClass} onClick={() => onChange({ ...value, icon })}>
              <CategoryIcon name={icon} />
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">{t("expenses.categories.color")}</legend>
        <div className="flex flex-wrap gap-1">
          {CATEGORY_COLORS.map((hex) => (
            <button key={hex} type="button" aria-pressed={value.hex === hex} aria-label={hex} title={hex} className={swatchClass} onClick={() => onChange({ ...value, hex })}>
              <ColorDot color={hex} size={20} />
            </button>
          ))}
        </div>
      </fieldset>
    </>
  );
}

function CreateCategoryForm({ householdId }: { householdId: string }) {
  const t = useTranslations();
  const create = useCreateCategory();
  const [value, setValue] = useState<Appearance>(EMPTY);
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (create.isPending) return;
    create.mutate({ householdId, ...value, name: value.name.trim(), emoji: value.emoji.trim() }, { onSuccess: () => setValue(EMPTY) });
  }
  return (
    <Card title={t("expenses.categories.createTitle")}>
      <form className="flex flex-col gap-3" onSubmit={submit} data-testid="category-create">
        <AppearanceFields value={value} onChange={setValue} />
        {create.isError ? (
          <p role="alert" className="text-sm text-danger">
            {errorText(create.error) ?? t("core.server.unreachable")}
          </p>
        ) : null}
        <Button type="submit" className="self-start" disabled={create.isPending || value.name.trim().length === 0}>
          {t("expenses.categories.create")}
        </Button>
      </form>
    </Card>
  );
}

function EditCategoryForm({ householdId, category, onDone }: { householdId: string; category: Category; onDone(): void }) {
  const t = useTranslations();
  const update = useUpdateCategory();
  const [value, setValue] = useState<Appearance>({ name: category.name, emoji: category.emoji, icon: category.icon, hex: category.hex });
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (update.isPending) return;
    update.mutate({ householdId, categoryId: category.id, ...value, name: value.name.trim(), emoji: value.emoji.trim() }, { onSuccess: onDone });
  }
  return (
    <form className="flex w-full flex-col gap-3" onSubmit={submit} data-testid="category-edit">
      <AppearanceFields value={value} onChange={setValue} />
      {update.isError ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(update.error) ?? t("core.server.unreachable")}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={update.isPending || value.name.trim().length === 0}>
          {t("common.save")}
        </Button>
        <Button variant="secondary" onClick={onDone} disabled={update.isPending}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}

/**
 * Categorías del hogar (RF-GAS-44 a RF-GAS-46): las de sistema, de solo lectura (se pueden
 * duplicar), y las personalizadas, que se crean, editan, reordenan y borran pasando sus
 * gastos a otra. Sin `expenses.category.manage` la página es de solo lectura.
 */
export function CategoriesPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const categories = useCategories(household.id);
  const duplicate = useDuplicateCategory();
  const reorder = useReorderCategories();
  const remove = useRemoveCategory();
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Category | null>(null);
  const [target, setTarget] = useState("");
  const manage = household.status === "ACTIVE" && can(household, "expenses.category.manage");
  const items = categories.data?.items ?? [];
  const custom = items.filter((category) => !category.isSystem);
  const failure = duplicate.error ?? reorder.error;

  function move(index: number, delta: number): void {
    const ids = custom.map((category) => category.id);
    const other = index + delta;
    if (other < 0 || other >= ids.length) return;
    [ids[index], ids[other]] = [ids[other] as string, ids[index] as string];
    reorder.mutate({ householdId: household.id, ids });
  }
  function closeRemove(): void {
    setRemoving(null);
    setTarget("");
    remove.reset();
  }

  const row = (category: Category, index: number) => (
    <li key={category.id} className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3" data-category={category.name}>
      {editing === category.id ? (
        <EditCategoryForm householdId={household.id} category={category} onDone={() => setEditing(null)} />
      ) : (
        <>
          <span aria-hidden="true" className="text-xl">
            {category.emoji}
          </span>
          <CategoryIcon name={category.icon} className="text-muted" />
          <span className="min-w-0 flex-1 truncate font-medium">{category.name}</span>
          <ColorDot color={category.hex} size={16} />
          {manage ? (
            <span className="flex flex-wrap gap-1">
              {!category.isSystem ? (
                <>
                  <Button variant="ghost" onClick={() => move(index, -1)} disabled={index === 0 || reorder.isPending} aria-label={t("expenses.categories.moveUp", { name: category.name })}>
                    ↑
                  </Button>
                  <Button variant="ghost" onClick={() => move(index, 1)} disabled={index === custom.length - 1 || reorder.isPending} aria-label={t("expenses.categories.moveDown", { name: category.name })}>
                    ↓
                  </Button>
                  <Button variant="secondary" onClick={() => setEditing(category.id)} aria-label={t("expenses.categories.editOf", { name: category.name })}>
                    {t("expenses.categories.edit")}
                  </Button>
                </>
              ) : null}
              <Button variant="secondary" onClick={() => duplicate.mutate({ householdId: household.id, categoryId: category.id })} disabled={duplicate.isPending} aria-label={t("expenses.categories.duplicateOf", { name: category.name })}>
                {t("expenses.categories.duplicate")}
              </Button>
              {!category.isSystem ? (
                <Button variant="secondary" onClick={() => setRemoving(category)} aria-label={t("expenses.categories.deleteOf", { name: category.name })}>
                  {t("expenses.categories.delete")}
                </Button>
              ) : null}
            </span>
          ) : null}
        </>
      )}
    </li>
  );

  return (
    <div className="flex flex-col gap-4" data-testid="expenses-categories">
      <h1 className="text-xl font-bold">{t("expenses.nav.categories")}</h1>
      <ExpensesTabs household={household} />
      {categories.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {categories.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t("expenses.categories.loadError")}
        </p>
      ) : null}
      {failure ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(failure) ?? t("core.server.unreachable")}
        </p>
      ) : null}
      <Card title={t("expenses.categories.custom")}>
        {custom.length === 0 && categories.isSuccess ? <p className="text-sm text-muted">{t("expenses.categories.customEmpty")}</p> : null}
        <ul className="flex flex-col gap-2" data-testid="categories-custom">
          {custom.map(row)}
        </ul>
      </Card>
      {manage ? <CreateCategoryForm householdId={household.id} /> : null}
      <Card title={t("expenses.categories.system")}>
        <ul className="flex flex-col gap-2" data-testid="categories-system">
          {items.filter((category) => category.isSystem).map(row)}
        </ul>
      </Card>

      <ConfirmDialog
        open={removing !== null}
        title={t("expenses.categories.deleteTitle", { name: removing?.name ?? "" })}
        confirmLabel={t("expenses.categories.delete")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        confirmDisabled={target === ""}
        onCancel={closeRemove}
        onConfirm={() => {
          if (removing && target) remove.mutate({ householdId: household.id, categoryId: removing.id, reassignTo: target }, { onSuccess: closeRemove });
        }}
      >
        <p>{t("expenses.categories.deleteBody")}</p>
        <SelectField
          label={t("expenses.categories.reassignTo")}
          value={target}
          onChange={(event) => setTarget(event.target.value)}
          options={[{ value: "", label: t("expenses.categories.choose") }, ...items.filter((category) => category.id !== removing?.id).map((category) => ({ value: category.id, label: `${category.emoji} ${category.name}` }))]}
        />
        {remove.isError ? (
          <p role="alert" className="text-danger">
            {errorText(remove.error) ?? t("core.server.unreachable")}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
