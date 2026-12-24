import { useRef, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "use-intl";
import { newItemId } from "@fogarr/module-lists/client/use-lists";
import { useCreateTemplate, useUpdateTemplate } from "@fogarr/module-lists/client/use-organize";
import { capabilitiesOf, DEFAULT_LIST_TYPE } from "@fogarr/module-lists/domain/list-types";
import { parseQuickAddFor } from "@fogarr/module-lists/domain/quick-add";
import { isSameTemplate, templateItemProblem, templateItemsInput, type TemplateItemDraft } from "@fogarr/module-lists/domain/template-draft";
import { ITEM_NAME_MAX, ITEM_NOTE_MAX, ITEM_UNIT_MAX, LIST_NAME_MAX, LIST_TYPES, MAX_ITEMS_PER_LIST, SECTION_NAME_MAX, type Template } from "@fogarr/module-lists/domain/types";
import { failureText } from "@/core/api";
import { Button, Icon, SelectField, TextField } from "@/ui";
import { cn } from "@/ui/cn";
import { useAisleVocabulary } from "./use-aisle-vocabulary";

/**
 * Alta (`template: null`) o edición de una plantilla (RF-LIS-21). Nada se guarda hasta «Guardar»: se manda
 * el nombre y, si han cambiado, todos los elementos juntos. Con `readOnly`, solo se ven.
 */
export function TemplateEditor({ householdId, templateId, template, readOnly, onClose, onSaved }: { householdId: string; templateId: string; template: Template | null; readOnly: boolean; onClose(): void; onSaved(name: string): void }) {
  const t = useTranslations();
  const locale = useLocale();
  const aisles = useAisleVocabulary(householdId);
  const create = useCreateTemplate(householdId);
  const update = useUpdateTemplate(householdId, templateId);
  // Lo que había al abrir: un refresco no descarta lo que se está escribiendo.
  const [original] = useState(template);
  const numberText = (quantity: string | null) => (quantity === null ? "" : new Intl.NumberFormat(locale, { maximumFractionDigits: 3, useGrouping: false }).format(Number(quantity)));
  const [name, setName] = useState(original?.name ?? "");
  const [type, setType] = useState<string>(original?.type ?? DEFAULT_LIST_TYPE);
  const [items, setItems] = useState<TemplateItemDraft[]>(() =>
    (original?.items ?? []).map((item) => ({ id: item.id, name: item.name, quantity: numberText(item.quantity), unit: item.unit ?? "", note: item.note ?? "", aisleKey: item.aisleKey ?? "", sectionName: item.sectionName ?? "" })),
  );
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [showProblems, setShowProblems] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const caps = capabilitiesOf(type);
  const pending = create.isPending || update.isPending;
  const error = create.error ?? update.error;
  const full = items.length >= MAX_ITEMS_PER_LIST;

  /** Los elementos con lo escrito en el campo de añadir, si hay algo. */
  function withTyped(): TemplateItemDraft[] {
    const parsed = parseQuickAddFor(caps, text);
    if (!parsed.name || full) return items;
    return [...items, { id: newItemId(), name: parsed.name.slice(0, ITEM_NAME_MAX), quantity: numberText(parsed.quantity), unit: parsed.unit ?? "", note: "", aisleKey: "", sectionName: "" }];
  }

  function add(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setItems(withTyped());
    if (!full) setText("");
    input.current?.focus();
  }

  function patch(id: string, changes: Partial<TemplateItemDraft>): void {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...changes } : item)));
  }

  function move(index: number, direction: -1 | 1): void {
    setItems((current) => {
      const next = [...current];
      const [moved] = next.splice(index, 1);
      if (moved) next.splice(index + direction, 0, moved);
      return next;
    });
  }

  function save(): void {
    // Lo que se ha escrito y no se ha añadido también cuenta: que no se pierda al guardar.
    const all = withTyped();
    const input = templateItemsInput(all, caps);
    if (!name.trim() || pending) return;
    if (input === null) {
      setShowProblems(true);
      setEditing(all.find((item) => templateItemProblem(item, caps) !== null)?.id ?? null);
      return;
    }
    setItems(all);
    setText("");
    const done = { onSuccess: (saved: Template) => onSaved(saved.name) };
    if (!original) {
      create.mutate({ id: templateId, name: name.trim(), type: LIST_TYPES.find((candidate) => candidate === type) ?? DEFAULT_LIST_TYPE, items: input }, done);
      return;
    }
    const changes = { ...(name.trim() === original.name ? {} : { name: name.trim() }), ...(isSameTemplate(original.items, input) ? {} : { items: input }) };
    if (Object.keys(changes).length === 0) onClose();
    else update.mutate(changes, done);
  }

  const details = (item: TemplateItemDraft) =>
    [caps.quantity ? [item.quantity, caps.unit ? item.unit : ""].filter(Boolean).join(" ") : "", caps.aisles && item.aisleKey ? aisles.name(item.aisleKey) : "", caps.sections ? item.sectionName : "", item.note].filter(Boolean).join(" · ");

  return (
    <div className="flex flex-col gap-3 rounded-card border border-border bg-background p-3" data-testid="template-editor">
      {readOnly ? null : (
        <>
          <TextField label={t("lists.templates.name")} placeholder={t("lists.templates.namePlaceholder")} value={name} maxLength={LIST_NAME_MAX} required onChange={(event) => setName(event.target.value)} />
          {original ? null : (
            <SelectField label={t("lists.templates.type")} hint={t("lists.form.typeFixed")} value={type} options={LIST_TYPES.map((value) => ({ value, label: t(`lists.type.${value}`) }))} onChange={(event) => setType(event.target.value)} />
          )}
          <form onSubmit={add} className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <label htmlFor={`${templateId}-add`} className="text-sm font-medium">
                {t("lists.templates.addItem")}
              </label>
              <input
                id={`${templateId}-add`}
                ref={input}
                value={text}
                maxLength={ITEM_NAME_MAX + 20}
                autoComplete="off"
                enterKeyHint="enter"
                placeholder={t("lists.detail.quickAddPlaceholder")}
                onChange={(event) => setText(event.target.value)}
                className="mt-1 min-h-11 w-full rounded-card border border-border bg-background px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              />
            </div>
            <Button type="submit" disabled={text.trim() === "" || full} aria-label={t("lists.detail.add")}>
              <Icon name="Plus" size={20} />
            </Button>
          </form>
          {full ? <p className="text-sm text-muted">{t("lists.errors.ITEM_LIMIT_REACHED")}</p> : null}
        </>
      )}

      {items.length === 0 ? <p className="text-sm text-muted">{t("lists.templates.noItems")}</p> : null}
      <ul className={cn("flex flex-col rounded-card border border-border bg-surface px-1", items.length === 0 && "hidden")} aria-label={t("lists.templates.items")}>
        {items.map((item, index) => {
          const itemName = item.name.trim() || t("lists.templates.unnamed");
          const problem = showProblems || editing === item.id ? templateItemProblem(item, caps) : null;
          const meta = details(item);
          const body = (
            <>
              <span className={cn("w-full break-words", problem && editing !== item.id && "font-medium text-danger")}>{itemName}</span>
              {meta ? <span className="w-full text-sm break-words text-muted">{meta}</span> : null}
            </>
          );
          return (
            <li key={item.id} className="flex flex-col gap-2 border-b border-border py-1 last:border-b-0" data-template-item={item.name}>
              {readOnly ? (
                <div className="flex min-h-11 flex-col justify-center px-2">{body}</div>
              ) : (
                <div className="flex items-center gap-1">
                  <button type="button" aria-expanded={editing === item.id} aria-label={t("lists.templates.editItem", { name: itemName })} onClick={() => setEditing((current) => (current === item.id ? null : item.id))} className="flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center px-2 text-left">
                    {body}
                  </button>
                  <button type="button" aria-label={t("lists.templates.removeItem", { name: itemName })} onClick={() => setItems((current) => current.filter((entry) => entry.id !== item.id))} className="flex size-11 shrink-0 items-center justify-center rounded-card text-muted hover:text-text">
                    <Icon name="X" size={18} />
                  </button>
                </div>
              )}
              {editing === item.id && !readOnly ? (
                <div className="flex flex-col gap-3 px-2 pb-2" data-testid="template-item-editor">
                  <TextField label={t("lists.templates.itemName")} value={item.name} maxLength={ITEM_NAME_MAX} error={problem === "name" ? t("lists.templates.itemNameMissing") : undefined} onChange={(event) => patch(item.id, { name: event.target.value })} />
                  {caps.quantity ? (
                    <div className="grid grid-cols-2 gap-2">
                      <TextField label={t("lists.item.quantity")} inputMode="decimal" value={item.quantity} error={problem === "quantity" ? t("lists.item.quantityInvalid") : undefined} onChange={(event) => patch(item.id, { quantity: event.target.value })} />
                      {caps.unit ? <TextField label={t("lists.item.unit")} value={item.unit} maxLength={ITEM_UNIT_MAX} onChange={(event) => patch(item.id, { unit: event.target.value })} /> : null}
                    </div>
                  ) : null}
                  <TextField label={t("lists.item.note")} value={item.note} maxLength={ITEM_NOTE_MAX} onChange={(event) => patch(item.id, { note: event.target.value })} />
                  {caps.aisles ? <SelectField label={t("lists.item.aisle")} value={item.aisleKey} options={aisles.options(item.aisleKey || null)} onChange={(event) => patch(item.id, { aisleKey: event.target.value })} /> : null}
                  {caps.sections ? <TextField label={t("lists.item.section")} value={item.sectionName} maxLength={SECTION_NAME_MAX} onChange={(event) => patch(item.id, { sectionName: event.target.value })} /> : null}
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" onClick={() => setEditing(null)}>
                      {t("lists.templates.done")}
                    </Button>
                    <Button variant="ghost" disabled={index === 0} onClick={() => move(index, -1)} aria-label={t("lists.detail.moveUp", { name: itemName })}>
                      <Icon name="ArrowUp" size={18} />
                    </Button>
                    <Button variant="ghost" disabled={index === items.length - 1} onClick={() => move(index, 1)} aria-label={t("lists.detail.moveDown", { name: itemName })}>
                      <Icon name="ArrowDown" size={18} />
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {showProblems && items.some((item) => templateItemProblem(item, caps) !== null) ? (
        <p role="alert" className="text-sm text-danger">
          {t("lists.templates.fixItems")}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(error, t)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {readOnly ? null : (
          <Button disabled={pending || name.trim() === ""} onClick={save}>
            {t(original ? "lists.templates.save" : "lists.templates.create")}
          </Button>
        )}
        <Button variant="secondary" disabled={pending} onClick={onClose}>
          {t(readOnly ? "lists.templates.close" : "lists.form.cancel")}
        </Button>
      </div>
    </div>
  );
}
