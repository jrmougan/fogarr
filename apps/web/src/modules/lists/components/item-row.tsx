import { useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "use-intl";
import { SYSTEM_AISLES } from "@fogarr/module-lists/domain/aisles";
import type { ListTypeCapabilities } from "@fogarr/module-lists/domain/list-types";
import { parseQuantity } from "@fogarr/module-lists/domain/quantity";
import { ITEM_NAME_MAX, ITEM_NOTE_MAX, ITEM_UNIT_MAX, type ListItem } from "@fogarr/module-lists/domain/types";
import { Button, Icon, SelectField, TextField } from "@/ui";
import { cn } from "@/ui/cn";

/** Cantidad con el separador decimal del idioma: «1,5 kg». */
export function useQuantityLabel(): (item: Pick<ListItem, "quantity" | "unit">) => string | null {
  const locale = useLocale();
  return (item) => {
    if (item.quantity === null && !item.unit) return null;
    const quantity = item.quantity === null ? "" : new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(Number(item.quantity));
    return [quantity, item.unit ?? ""].filter(Boolean).join(" ");
  };
}

export interface ItemRowPermissions {
  check: boolean;
  edit: boolean;
  remove: boolean;
}

export interface ItemChanges {
  name: string;
  quantity: string | null;
  unit: string | null;
  note: string | null;
  aisleKey: string | null;
  assignedToMemberId: string | null;
}

/**
 * Fila de un elemento (apartado 6.2): círculo de marcado de 44 px a la izquierda (toda la
 * casilla es el objetivo), nombre, cantidad, nota y a quién está asignado; los marcados
 * tachados y atenuados. Con permiso de edición, tocar el nombre abre la edición en línea.
 */
export function ItemRow({
  item,
  caps,
  permissions,
  memberName,
  assignees,
  editing,
  onEdit,
  onToggle,
  onSave,
  onCancel,
  onDelete,
  onMove,
  canMoveUp,
  canMoveDown,
  saving,
  error,
}: {
  item: ListItem;
  caps: ListTypeCapabilities;
  permissions: ItemRowPermissions;
  memberName(memberId: string | null): string | null;
  assignees: ReadonlyArray<{ id: string; name: string }>;
  editing: boolean;
  onEdit(): void;
  onToggle(): void;
  onSave(changes: ItemChanges): void;
  onCancel(): void;
  onDelete(): void;
  onMove(direction: -1 | 1): void;
  canMoveUp: boolean;
  canMoveDown: boolean;
  saving: boolean;
  error: string | null;
}) {
  const t = useTranslations();
  const quantityLabel = useQuantityLabel()(item);
  const assignee = memberName(item.assignedToMemberId);
  const checkedBy = item.isChecked ? memberName(item.checkedByMemberId) : null;

  return (
    <li className="flex flex-col gap-2 border-b border-border py-1 last:border-b-0" data-testid="list-item" data-item={item.name} data-checked={item.isChecked ? "true" : "false"}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={item.isChecked ? t("lists.detail.uncheck", { name: item.name }) : t("lists.detail.check", { name: item.name })}
          disabled={!permissions.check}
          onClick={onToggle}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed"
        >
          <span className={cn("flex h-7 w-7 items-center justify-center rounded-full border-2", item.isChecked ? "border-primary bg-primary text-on-primary" : "border-border")}>
            {item.isChecked ? <Icon name="Check" size={16} /> : null}
          </span>
        </button>
        <button
          type="button"
          disabled={!permissions.edit}
          onClick={onEdit}
          aria-label={permissions.edit ? t("lists.detail.edit", { name: item.name }) : undefined}
          className={cn("flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center text-left disabled:cursor-default", item.isChecked && "text-muted line-through")}
        >
          <span className="flex w-full items-baseline gap-2">
            <span className="min-w-0 truncate">{item.name}</span>
            {quantityLabel ? <span className="shrink-0 text-sm text-muted tabular-nums">{quantityLabel}</span> : null}
          </span>
          {item.note || assignee || checkedBy ? (
            <span className="w-full truncate text-xs text-muted no-underline">
              {[item.note, assignee ? t("lists.detail.assignedTo", { name: assignee }) : null, checkedBy ? t("lists.detail.checkedBy", { name: checkedBy }) : null].filter(Boolean).join(" · ")}
            </span>
          ) : null}
        </button>
      </div>
      {editing ? (
        <ItemEditor
          item={item}
          caps={caps}
          assignees={assignees}
          saving={saving}
          error={error}
          canRemove={permissions.remove}
          canMoveUp={canMoveUp}
          canMoveDown={canMoveDown}
          onSave={onSave}
          onCancel={onCancel}
          onDelete={onDelete}
          onMove={onMove}
        />
      ) : null}
    </li>
  );
}

/** Edición en línea de un elemento (RF-LIS-09 CA1). Un refresco no la descarta (RF-LIS-16 CA5). */
function ItemEditor({
  item,
  caps,
  assignees,
  saving,
  error,
  canRemove,
  canMoveUp,
  canMoveDown,
  onSave,
  onCancel,
  onDelete,
  onMove,
}: {
  item: ListItem;
  caps: ListTypeCapabilities;
  assignees: ReadonlyArray<{ id: string; name: string }>;
  saving: boolean;
  error: string | null;
  canRemove: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onSave(changes: ItemChanges): void;
  onCancel(): void;
  onDelete(): void;
  onMove(direction: -1 | 1): void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const [name, setName] = useState(item.name);
  const [quantity, setQuantity] = useState(item.quantity === null ? "" : new Intl.NumberFormat(locale, { maximumFractionDigits: 3, useGrouping: false }).format(Number(item.quantity)));
  const [unit, setUnit] = useState(item.unit ?? "");
  const [note, setNote] = useState(item.note ?? "");
  const [aisleKey, setAisleKey] = useState(item.aisleKey ?? "");
  const [assignedTo, setAssignedTo] = useState(item.assignedToMemberId ?? "");
  const quantityValue = quantity.trim() === "" ? null : parseQuantity(quantity);
  const quantityInvalid = quantity.trim() !== "" && quantityValue === null;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (saving || !name.trim() || quantityInvalid) return;
    onSave({
      name: name.trim(),
      quantity: caps.quantity ? quantityValue : null,
      unit: caps.unit ? unit.trim() || null : null,
      note: note.trim() || null,
      aisleKey: caps.aisles ? aisleKey || null : null,
      assignedToMemberId: assignedTo || null,
    });
  }

  return (
    <form className="flex flex-col gap-3 rounded-card border border-border bg-background p-3" onSubmit={submit} data-testid="item-editor" aria-label={t("lists.item.title")}>
      <TextField label={t("lists.item.name")} value={name} maxLength={ITEM_NAME_MAX} required onChange={(event) => setName(event.target.value)} />
      {caps.quantity ? (
        <div className="grid grid-cols-2 gap-2">
          <TextField
            label={t("lists.item.quantity")}
            inputMode="decimal"
            value={quantity}
            aria-invalid={quantityInvalid}
            {...(quantityInvalid ? { hint: t("lists.item.quantityInvalid") } : {})}
            onChange={(event) => setQuantity(event.target.value)}
          />
          {caps.unit ? <TextField label={t("lists.item.unit")} value={unit} maxLength={ITEM_UNIT_MAX} onChange={(event) => setUnit(event.target.value)} /> : null}
        </div>
      ) : null}
      <TextField label={t("lists.item.note")} value={note} maxLength={ITEM_NOTE_MAX} onChange={(event) => setNote(event.target.value)} />
      {caps.aisles ? (
        <SelectField
          label={t("lists.item.aisle")}
          value={aisleKey}
          options={[{ value: "", label: t("lists.aisle.none") }, ...SYSTEM_AISLES.map((aisle) => ({ value: aisle.key, label: `${aisle.emoji} ${t(`lists.aisle.${aisle.key}`)}` }))]}
          onChange={(event) => setAisleKey(event.target.value)}
        />
      ) : null}
      {assignees.length > 0 ? (
        <SelectField
          label={t("lists.item.assignee")}
          value={assignedTo}
          options={[{ value: "", label: t("lists.item.nobody") }, ...assignees.map((member) => ({ value: member.id, label: member.name }))]}
          onChange={(event) => setAssignedTo(event.target.value)}
        />
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={saving || !name.trim() || quantityInvalid}>
          {t("lists.item.save")}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          {t("lists.item.cancel")}
        </Button>
        <span className="flex gap-1">
          <Button variant="ghost" disabled={!canMoveUp} onClick={() => onMove(-1)} aria-label={t("lists.detail.moveUp", { name: item.name })}>
            <Icon name="ArrowUp" size={18} />
          </Button>
          <Button variant="ghost" disabled={!canMoveDown} onClick={() => onMove(1)} aria-label={t("lists.detail.moveDown", { name: item.name })}>
            <Icon name="ArrowDown" size={18} />
          </Button>
        </span>
        {canRemove ? (
          <Button variant="danger" className="ml-auto" onClick={onDelete}>
            <Icon name="Trash2" size={18} />
            {t("lists.item.delete")}
          </Button>
        ) : null}
      </div>
    </form>
  );
}
