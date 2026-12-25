import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "use-intl";
import type { PlainDate } from "@fogarr/core/lib/dates";
import type { ListTypeCapabilities } from "@fogarr/module-lists/domain/list-types";
import { parseQuantity } from "@fogarr/module-lists/domain/quantity";
import { ITEM_NAME_MAX, ITEM_NOTE_MAX, ITEM_UNIT_MAX, ITEM_URL_MAX, type ListItem, type ListSection } from "@fogarr/module-lists/domain/types";
import { normalizeItemUrl } from "@fogarr/module-lists/domain/wish";
import { formatMoney } from "@fogarr/core/lib/money";
import { AttachmentImage, AttachmentUploader, ImageViewer } from "@/core/components";
import { Button, Icon, SelectField, TextField } from "@/ui";
import { cn } from "@/ui/cn";
import { Initials } from "./assignee-sheet";
import { useDueText } from "./due-text";
import { itemLink } from "./item-link";
import { parsePrice, priceText } from "./price-text";
import type { AisleVocabulary } from "./use-aisle-vocabulary";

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
  /** Subir una foto (además de editar). */
  photo: boolean;
}

/** Lo que comparten todas las filas de una lista. */
export interface ItemRowContext {
  householdId: string;
  caps: ListTypeCapabilities;
  aisles: AisleVocabulary;
  sections: readonly ListSection[];
  /** Moneda del hogar; vacía mientras se carga. */
  currency: string;
  assignees: ReadonlyArray<{ id: string; name: string }>;
  /** «Hoy» en la zona del hogar. */
  today: PlainDate;
}

export interface ItemChanges {
  name: string;
  quantity: string | null;
  unit: string | null;
  note: string | null;
  aisleKey: string | null;
  assignedToMemberId: string | null;
  sectionId: string | null;
  url: string | null;
  estimatedPriceCents: number | null;
  dueDate: string | null;
}

/**
 * Fila de un elemento (apartado 6.2): círculo de marcado de 44 px a la izquierda (toda la
 * casilla es el objetivo), nombre, cantidad, nota y a quién está asignado; los marcados
 * tachados y atenuados. Con permiso de edición, tocar el nombre abre la edición en línea. La foto
 * (RF-LIS-28) se amplía al tocar su miniatura y el enlace de un deseo se abre en otra pestaña. Una tarea
 * con fecha la enseña, y si está vencida lo dice (RF-LIS-23 CA4). `highlighted`: se ha llegado a ella desde
 * un aviso; se desplaza a la vista y se señala. `onAssign`: abre «¿Quién se encarga?» (RF-LIS-15 CA4);
 * sin él no hay botón, y tampoco con la edición abierta, que ya tiene su campo «Para».
 */
export function ItemRow({
  item,
  context,
  permissions,
  memberName,
  editing,
  onEdit,
  onToggle,
  onAssign,
  onSave,
  onCancel,
  onDelete,
  onPhoto,
  onMove,
  canMoveUp,
  canMoveDown,
  saving,
  error,
  highlighted = false,
}: {
  item: ListItem;
  context: ItemRowContext;
  permissions: ItemRowPermissions;
  memberName(memberId: string | null): string | null;
  editing: boolean;
  onEdit(): void;
  onToggle(): void;
  onAssign?: (() => void) | undefined;
  /** Recibe solo lo cambiado en el formulario. */
  onSave(changes: Partial<ItemChanges>): void;
  onCancel(): void;
  onDelete(): void;
  /** Cambia la foto al momento, sin esperar a «Guardar»; `null` la quita. */
  onPhoto(attachmentId: string | null): void | Promise<void>;
  onMove(direction: -1 | 1): void;
  canMoveUp: boolean;
  canMoveDown: boolean;
  saving: boolean;
  error: string | null;
  highlighted?: boolean;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const metaId = useId();
  const noteId = useId();
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlighted) row.current?.scrollIntoView?.({ block: "center" });
  }, [highlighted]);
  const [viewing, setViewing] = useState(false);
  // La foto que no se ha podido cargar (borrada entretanto) no deja un hueco roto.
  const [brokenPhoto, setBrokenPhoto] = useState<string | null>(null);
  const photoId = item.photoAttachmentId && item.photoAttachmentId !== brokenPhoto ? item.photoAttachmentId : null;
  const link = context.caps.wish ? itemLink(item.url) : null;
  const price = context.caps.wish && context.currency && typeof item.estimatedPriceCents === "number" ? formatMoney(item.estimatedPriceCents, context.currency, locale) : null;
  const quantityLabel = useQuantityLabel()(item);
  const due = useDueText(context.today)(context.caps.dueDate ? item : { dueDate: null, isChecked: item.isChecked });
  const assignee = memberName(item.assignedToMemberId);
  const checkedBy = item.isChecked ? memberName(item.checkedByMemberId) : null;
  // El asignado va delante: una nota larga se recorta y se lo llevaría.
  const noteLine = [assignee ? t("lists.detail.assignedTo", { name: assignee }) : null, item.note, checkedBy ? t("lists.detail.checkedBy", { name: checkedBy }) : null].filter(Boolean).join(" · ");
  // El nombre accesible del botón tapa su contenido: la fecha, la nota y el asignado van en su descripción.
  const describedBy = [due || highlighted ? metaId : null, noteLine ? noteId : null].filter(Boolean).join(" ");

  return (
    <li
      ref={row}
      aria-current={highlighted ? "true" : undefined}
      className={cn("flex flex-col gap-2 border-b border-border py-1 last:border-b-0", highlighted && "rounded-card outline-2 -outline-offset-2 outline-primary")}
      data-testid="list-item" data-item={item.name} data-checked={item.isChecked ? "true" : "false"}
    >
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
          aria-describedby={permissions.edit && describedBy ? describedBy : undefined}
          className={cn("flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center text-left disabled:cursor-default", item.isChecked && "text-muted line-through")}
        >
          <span className="flex w-full flex-wrap items-baseline gap-x-2">
            <span className="line-clamp-2 min-w-0 break-words">{item.name}</span>
            {quantityLabel ? <span className="shrink-0 text-sm text-muted tabular-nums">{quantityLabel}</span> : null}
            {price ? <span className="ml-auto shrink-0 pr-2 text-sm tabular-nums">{price}</span> : null}
          </span>
          {due || highlighted ? (
            <span id={metaId} className="flex flex-wrap items-center gap-x-3 text-sm">
              {highlighted ? (
                <span className="flex items-center gap-1 font-semibold text-primary">
                  <Icon name="ChevronRight" size={14} />
                  {t("lists.detail.highlighted")}
                </span>
              ) : null}
              {due ? (
                <span className={cn("flex items-center gap-1", due.isOverdue ? "font-semibold text-danger" : "text-muted")} data-testid="item-due" data-overdue={due.isOverdue ? "true" : "false"}>
                  <Icon name={due.isOverdue ? "TriangleAlert" : "Calendar"} size={14} />
                  {due.text}
                </span>
              ) : null}
            </span>
          ) : null}
          {noteLine ? (
            <span id={noteId} className="w-full truncate text-xs text-muted no-underline">
              {noteLine}
            </span>
          ) : null}
        </button>
        {photoId ? (
          <button type="button" onClick={() => setViewing(true)} aria-label={t("lists.detail.openPhoto", { name: item.name })} className="shrink-0 rounded-card focus-visible:outline-2 focus-visible:outline-primary" data-testid="item-photo">
            <AttachmentImage householdId={context.householdId} attachmentId={photoId} alt="" className="size-11" onError={() => setBrokenPhoto(photoId)} />
          </button>
        ) : null}
        {onAssign && !editing ? (
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={assignee ? t("lists.assign.change", { name: item.name, member: assignee }) : t("lists.assign.open", { name: item.name })}
            onClick={onAssign}
            className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted hover:text-text"
            data-testid="item-assign"
          >
            {assignee ? <Initials name={assignee} /> : <Icon name="UserPlus" size={20} />}
          </button>
        ) : null}
      </div>
      {link ? (
        <a
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t("lists.detail.openLink", { name: item.name, host: link.host })}
          className="ml-13 flex min-h-11 max-w-full items-center gap-1 self-start pr-2 text-sm text-primary hover:underline"
        >
          <Icon name="ExternalLink" size={16} className="shrink-0" />
          <span className="min-w-0 truncate">{link.host}</span>
        </a>
      ) : null}
      <ImageViewer householdId={context.householdId} image={viewing && photoId ? { id: photoId, name: t("lists.detail.photoOf", { name: item.name }) } : null} onClose={() => setViewing(false)} />
      {editing ? (
        <ItemEditor
          item={item}
          context={context}
          photoId={photoId}
          canUpload={permissions.photo}
          saving={saving}
          error={error}
          canRemove={permissions.remove}
          canMoveUp={canMoveUp}
          canMoveDown={canMoveDown}
          onSave={onSave}
          onCancel={onCancel}
          onDelete={onDelete}
          onPhoto={onPhoto}
          onMove={onMove}
        />
      ) : null}
    </li>
  );
}

/** Edición en línea de un elemento (RF-LIS-09 CA1). Un refresco no la descarta (RF-LIS-16 CA5). */
function ItemEditor({
  item,
  context,
  photoId,
  canUpload,
  saving,
  error,
  canRemove,
  canMoveUp,
  canMoveDown,
  onSave,
  onCancel,
  onDelete,
  onPhoto,
  onMove,
}: {
  item: ListItem;
  context: ItemRowContext;
  photoId: string | null;
  canUpload: boolean;
  saving: boolean;
  error: string | null;
  canRemove: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onSave(changes: Partial<ItemChanges>): void;
  onCancel(): void;
  onDelete(): void;
  onPhoto(attachmentId: string | null): void | Promise<void>;
  onMove(direction: -1 | 1): void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const { caps, aisles, sections, assignees, currency } = context;
  // Se compara con lo que había al abrir: lo que otro cambie entretanto (el asignado, desde la fila) no se deshace.
  const [initial] = useState(item);
  const [name, setName] = useState(item.name);
  const [quantity, setQuantity] = useState(item.quantity === null ? "" : new Intl.NumberFormat(locale, { maximumFractionDigits: 3, useGrouping: false }).format(Number(item.quantity)));
  const [unit, setUnit] = useState(item.unit ?? "");
  const [note, setNote] = useState(item.note ?? "");
  const [aisleKey, setAisleKey] = useState(item.aisleKey ?? "");
  const [assignedTo, setAssignedTo] = useState(item.assignedToMemberId ?? "");
  const [sectionId, setSectionId] = useState(item.sectionId ?? "");
  const [dueDate, setDueDate] = useState(item.dueDate ?? "");
  const [url, setUrl] = useState(item.url ?? "");
  const [price, setPrice] = useState(() => priceText(item.estimatedPriceCents, locale));
  const link = normalizeItemUrl(url);
  const cents = parsePrice(price);
  const quantityValue = quantity.trim() === "" ? null : parseQuantity(quantity);
  const quantityInvalid = quantity.trim() !== "" && quantityValue === null;
  const invalid = !name.trim() || quantityInvalid || (caps.wish && (link.kind === "invalid" || cents.kind === "invalid"));
  // Una sección que ya no está cuenta como ninguna, igual que en la vista.
  const knownSection = sections.some((section) => section.id === sectionId) ? sectionId : "";

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (saving || invalid) return;
    const values: ItemChanges = {
      name: name.trim(),
      quantity: caps.quantity ? quantityValue : null,
      unit: caps.unit ? unit.trim() || null : null,
      note: note.trim() || null,
      aisleKey: caps.aisles ? aisleKey || null : null,
      assignedToMemberId: assignedTo || null,
      sectionId: caps.sections ? knownSection || null : null,
      url: caps.wish && link.kind === "set" ? link.url : null,
      estimatedPriceCents: caps.wish && cents.kind === "set" ? cents.cents : null,
      dueDate: caps.dueDate ? dueDate || null : null,
    };
    onSave(Object.fromEntries(Object.entries(values).filter(([key, value]) => (initial[key as keyof ItemChanges] ?? null) !== value)));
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
      {caps.dueDate ? (
        <div className="flex flex-col items-start gap-1">
          <div className="w-full">
            <TextField label={t("lists.item.dueDate")} type="date" max="9999-12-31" value={dueDate} hint={t("lists.item.dueHint")} onChange={(event) => setDueDate(event.target.value)} />
          </div>
          {dueDate ? (
            <Button variant="ghost" onClick={() => setDueDate("")}>
              {t("lists.item.clearDue")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {caps.aisles ? (
        <SelectField
          label={t("lists.item.aisle")}
          value={aisleKey}
          options={aisles.options(item.aisleKey)}
          onChange={(event) => setAisleKey(event.target.value)}
        />
      ) : null}
      {caps.sections && sections.length > 0 ? (
        <SelectField
          label={t("lists.item.section")}
          value={knownSection}
          options={[{ value: "", label: t("lists.section.none") }, ...sections.map((section) => ({ value: section.id, label: section.name }))]}
          onChange={(event) => setSectionId(event.target.value)}
        />
      ) : null}
      {caps.wish ? (
        <>
          <TextField
            label={t("lists.item.url")}
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={url}
            maxLength={ITEM_URL_MAX}
            hint={t("lists.item.urlHint")}
            error={link.kind === "invalid" ? t("lists.item.urlInvalid") : undefined}
            onChange={(event) => setUrl(event.target.value)}
          />
          <TextField
            label={currency ? t("lists.item.priceIn", { currency }) : t("lists.item.price")}
            inputMode="decimal"
            autoComplete="off"
            value={price}
            error={cents.kind === "invalid" ? t("lists.item.priceInvalid") : undefined}
            onChange={(event) => setPrice(event.target.value)}
          />
        </>
      ) : null}
      {photoId || canUpload ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="item-photo-editor">
          <span className="w-full text-sm font-medium">{t("lists.item.photo")}</span>
          {photoId ? <AttachmentImage householdId={context.householdId} attachmentId={photoId} alt={t("lists.detail.photoOf", { name: item.name })} className="size-20" /> : null}
          {canUpload ? (
            <AttachmentUploader
              householdId={context.householdId}
              accept="image"
              capture
              disabled={saving}
              label={photoId ? t("lists.item.changePhoto") : t("lists.item.addPhoto")}
              onUploaded={(attachment) => onPhoto(attachment.id)}
            />
          ) : null}
          {photoId ? (
            <Button variant="ghost" disabled={saving} onClick={() => void onPhoto(null)}>
              {t("lists.item.removePhoto")}
            </Button>
          ) : null}
        </div>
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
        <Button type="submit" disabled={saving || invalid}>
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
