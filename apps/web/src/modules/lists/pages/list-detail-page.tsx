import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { MEMBER_ROLES, type MemberRole } from "@fogarr/core/kernel";
import { formatMoney } from "@fogarr/core/lib/money";
import {
  newItemId,
  useAddItem,
  useArchiveList,
  useAssignItem,
  useClearChecked,
  useDeleteItem,
  useDeleteList,
  useListSnapshot,
  useReorderItems,
  useResetList,
  useRestoreList,
  useSetItemChecked,
  useUpdateItem,
  useUpdateList,
} from "@fogarr/module-lists/client/use-lists";
import { useRecurrence } from "@fogarr/module-lists/client/use-organize";
import { sortByDueDate } from "@fogarr/module-lists/domain/due-date";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { filterMine, groupItems, groupItemsBySection, moveWithinGroup, sortByOrder, type MineFilter } from "@fogarr/module-lists/domain/ordering";
import { visibilityOptions } from "@fogarr/module-lists/domain/sharing";
import type { List, ListItem, ListSection } from "@fogarr/module-lists/domain/types";
import { canAssignTo, canDeleteList, canManageMembers, SELECTABLE_VISIBILITIES } from "@fogarr/module-lists/domain/visibility";
import { estimatedTotalCents } from "@fogarr/module-lists/domain/wish";
import { errorCode, errorStatus, errorText, failureText } from "@/core/api";
import { ActivityTimeline, MoreSheet, useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, Icon, TextField } from "@/ui";
import { cn } from "@/ui/cn";
import { AssigneeOptions } from "../components/assignee-sheet";
import { ItemRow, type ItemChanges, type ItemRowContext } from "../components/item-row";
import { ListForm } from "../components/list-form";
import { ListNotFound } from "../components/list-not-found";
import { MembersDialog } from "../components/members-dialog";
import { useActivePeople, useSharedText } from "../components/people";
import { ProposalsStrip } from "../components/proposals-strip";
import { QuickAdd } from "../components/quick-add";
import { canShop, canWriteHousehold } from "../components/read-only";
import { RecurrenceDialog, RecurrenceLine } from "../components/recurrence";
import { NewSection, SectionHeader } from "../components/sections";
import { ApplyTemplateDialog, SaveTemplateDialog } from "../components/template-dialogs";
import { useAisleVocabulary } from "../components/use-aisle-vocabulary";

/** Tiempo para «Deshacer» un borrado (RF-LIS-09 CA2). */
const UNDO_MS = 5000;

const chipClass = "min-h-11 rounded-full border px-4 text-sm font-medium";

const roleOf = (household: HouseholdView): MemberRole => MEMBER_ROLES.find((role) => role === household.member.role) ?? "LIMITED";

/** Detalle de una lista (apartado 6.2): captura rápida, elementos por pasillo, marcado y acciones. */
export function ListDetailPage({ household, listId, highlightedItemId }: { household: HouseholdView; listId: string; highlightedItemId?: string | undefined }) {
  const t = useTranslations();
  const snapshot = useListSnapshot(household.id, listId);
  // Aquí y no en el detalle: tras borrarla, la lista da 404 y el detalle desaparece antes de poder navegar.
  const removeList = useDeleteList();
  const assignment = useAssignItem(household.id, listId);

  if (snapshot.isPending || (snapshot.isError && (removeList.isPending || removeList.isSuccess))) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  if (snapshot.isError) return <ListNotFound householdId={household.id} error={snapshot.error} />;
  return <ListDetail household={household} list={snapshot.data.list} items={assignment.applyPending(snapshot.data.items)} sections={snapshot.data.sections} removeList={removeList} assign={assignment.assign} highlightedItemId={highlightedItemId} />;
}

/** Un grupo de la vista: un pasillo, una sección o lo que no tiene ninguno. */
interface Group {
  key: string;
  /** `null`: sin cabecera. */
  heading: string | null;
  section: ListSection | null;
  items: ListItem[];
}

function ListDetail({
  household,
  list,
  items,
  sections,
  removeList,
  assign,
  highlightedItemId,
}: {
  household: HouseholdView;
  list: List;
  items: ListItem[];
  sections: ListSection[];
  removeList: ReturnType<typeof useDeleteList>;
  assign: ReturnType<typeof useAssignItem>["assign"];
  highlightedItemId: string | undefined;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const navigate = useNavigate();
  const me = household.member.id;
  const role = roleOf(household);
  const caps = capabilitiesOf(list.type);
  const members = useMembers(household.id);
  const people = useActivePeople(household.id);
  const sharedText = useSharedText(household)(list);
  const today = useToday(household.timezone);
  const recurrence = useRecurrence(household.id, list.id);
  const aisles = useAisleVocabulary(household.id);
  const currency = useHousehold(household.id).data?.currency ?? "";

  const householdWritable = canWriteHousehold(household);
  const writable = householdWritable && list.archivedAt === null;
  // Mientras no se sabe quién sigue en el hogar, se cuenta con que quien la creó está: se ofrece de menos.
  const isCreatorActive = members.data === undefined || people.some((person) => person.id === list.createdByMemberId);
  const perm = {
    add: writable && can(household, "lists.item.create"),
    check: writable && can(household, "lists.item.check"),
    edit: writable && can(household, "lists.item.update"),
    remove: writable && can(household, "lists.item.delete"),
    editList: householdWritable && can(household, "lists.list.update"),
    deleteList: householdWritable && can(household, "lists.list.delete") && canDeleteList({ memberId: me, role }, list),
    addTemplate: householdWritable && can(household, "lists.template.manage"),
    repeat: writable && can(household, "lists.recurrence.manage"),
    people: writable && can(household, "lists.list.update") && canManageMembers(me, list, isCreatorActive),
  };

  const setChecked = useSetItemChecked(household.id, list.id, me);
  const addItem = useAddItem(household.id, list.id, me);
  const updateItem = useUpdateItem(household.id, list.id);
  const deleteItem = useDeleteItem(household.id, list.id);
  const reorder = useReorderItems(household.id, list.id);
  const updateList = useUpdateList();
  const archive = useArchiveList();
  const restore = useRestoreList();
  const clearChecked = useClearChecked();
  const reset = useResetList();

  const [filter, setFilter] = useState<MineFilter>("all");
  const [editingItem, setEditingItem] = useState<string | null>(null);
  const [editingList, setEditingList] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirm, setConfirm] = useState<"delete" | "clear" | "reset" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Aparte: puede llegar con la edición de otro elemento abierta, y no es suyo.
  const [assignFailure, setAssignFailure] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"members" | "saveTemplate" | "applyTemplate" | "recurrence" | null>(null);
  const [byDate, setByDate] = useState(false);
  // La fecha de lo que se añada; `null`, sin fecha y sin el campo a la vista.
  const [newDue, setNewDue] = useState<string | null>(null);
  const [targetId, setTargetId] = useState<string | null>(null);
  const quickAddInput = useRef<HTMLInputElement>(null);
  const [assigningId, setAssigningId] = useState<string | null>(null);
  const itemsRegion = useRef<HTMLElement>(null);

  // Borrado con «Deshacer»: el elemento se oculta y la petición sale a los 5 s (o al salir).
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [undo, setUndo] = useState<{ id: string; name: string } | null>(null);
  const pendingDelete = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);

  function flushDelete(): void {
    const pending = pendingDelete.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingDelete.current = null;
    deleteItem.mutate(pending.id, {
      onError: (error) => {
        // Ya borrado por otro (404): nada que recuperar.
        if (errorStatus(error) !== 404) setFailure(errorText(error) ?? t("lists.detail.error"));
      },
      onSettled: () => setHidden((current) => new Set([...current].filter((id) => id !== pending.id))),
    });
    setUndo((current) => (current?.id === pending.id ? null : current));
  }

  // Al salir de la pantalla, el borrado pendiente se envía ya. El temporizador y la limpieza
  // llaman a la versión más reciente de `flushDelete`.
  const flushRef = useRef(flushDelete);
  useEffect(() => {
    flushRef.current = flushDelete;
  });
  useEffect(() => () => flushRef.current(), []);

  function scheduleDelete(item: ListItem): void {
    flushDelete();
    setEditingItem(null);
    setHidden((current) => new Set([...current, item.id]));
    setUndo({ id: item.id, name: item.name });
    pendingDelete.current = { id: item.id, timer: setTimeout(() => flushRef.current(), UNDO_MS) };
  }

  function cancelDelete(): void {
    const pending = pendingDelete.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingDelete.current = null;
    setHidden((current) => new Set([...current].filter((id) => id !== pending.id)));
    setUndo(null);
  }

  const memberNames = useMemo(() => new Map((members.data?.items ?? []).map((member) => [member.id, member.displayName])), [members.data]);
  const memberName = (memberId: string | null) => (memberId === null ? null : memberId === me ? household.member.displayName : (memberNames.get(memberId) ?? null));
  const assignees = people.filter((person) => canAssignTo(list, person.id));
  // En lo ya marcado, o si no hay entre quién elegir, asignar desde la fila sobra (RF-LIS-15 CA4).
  const canQuickAssign = (item: ListItem) => perm.edit && members.data !== undefined && !item.isChecked && (assignees.length > 1 || item.assignedToMemberId !== null);
  const assigning = items.find((item) => item.id === assigningId && canQuickAssign(item)) ?? null;
  // Borrado o marcado por otra persona con la hoja abierta: se cierra, y no se reabre sola si vuelve.
  if (assigningId !== null && !assigning) setAssigningId(null);
  const sheetOpen = assigning !== null;
  // Al cerrar, el diálogo devuelve el foco al botón de la fila. Si ese botón desaparece, entonces o al refrescarse lo
  // asignado (con «Solo asignado a mí» la fila se va), el foco se queda en los elementos y no en la nada.
  const watchedFocus = useRef<Element | "open" | null>(null);
  useEffect(() => {
    if (sheetOpen) watchedFocus.current = "open";
    if (sheetOpen || watchedFocus.current === null) return;
    const active = document.activeElement;
    if (active === null || active === document.body) {
      watchedFocus.current = null;
      itemsRegion.current?.focus({ preventScroll: true });
    } else if (watchedFocus.current === "open") watchedFocus.current = active;
    else if (watchedFocus.current !== active) watchedFocus.current = null;
  });
  const showMineFilter = household.type !== "PERSONAL" && items.some((item) => item.assignedToMemberId !== null);

  const visible = filterMine(
    items.filter((item) => !hidden.has(item.id)),
    me,
    showMineFilter ? filter : "all",
  );
  const filtering = showMineFilter && filter !== "all";
  const canSortByDate = caps.dueDate && items.some((item) => item.dueDate);
  const sortedByDate = canSortByDate && byDate;
  const groups = sortedByDate ? dateGroup() : caps.sections ? sectionGroups() : aisleGroups();

  /** Por fecha no hay secciones: lo más urgente va arriba, esté donde esté (RF-LIS-23 CA4). */
  function dateGroup(): Group[] {
    return visible.length === 0 ? [] : [{ key: "date", heading: null, section: null, items: sortByDueDate(visible) }];
  }

  function aisleGroups(): Group[] {
    const grouped = groupItems(visible, { byAisle: caps.aisles, aisles: aisles.aisles });
    return grouped.groups.map((group) => ({ key: group.aisleKey ?? "none", heading: grouped.showHeaders ? aisles.name(group.aisleKey) : null, section: null, items: group.items }));
  }

  /** Las secciones vacías también se ven, para poder añadir en ellas; con «Lo mío» puesto, no. */
  function sectionGroups(): Group[] {
    return groupItemsBySection(visible, sections)
      .filter((group) => !filtering || group.items.length > 0)
      .map((group) => {
        const section = sections.find((entry) => entry.id === group.sectionId) ?? null;
        return { key: group.sectionId ?? "none", heading: section?.name ?? (sections.length > 0 ? t("lists.section.none") : null), section, items: group.items };
      });
  }

  const fullOrder = sortByOrder(items).map((item) => item.id);
  const checkedCount = items.filter((item) => item.isChecked).length;
  const estimated = caps.wish ? estimatedTotalCents(items.filter((item) => !hidden.has(item.id))) : null;
  // La sección en la que se está añadiendo; si entretanto se borra, se añade sin sección.
  const target = sections.find((section) => section.id === targetId) ?? null;
  const manageSections = caps.sections && writable && perm.editList;
  const rowContext: ItemRowContext = { householdId: household.id, caps, aisles, sections, currency, assignees, today };

  function onToggle(item: ListItem): void {
    setFailure(null);
    setAssignFailure(null);
    setChecked.mutate({ itemId: item.id, checked: !item.isChecked }, { onError: (error) => setFailure(errorText(error) ?? t("lists.detail.error")) });
  }

  async function onAssign(item: ListItem, memberId: string | null): Promise<void> {
    setAssigningId(null);
    if (memberId === item.assignedToMemberId) return;
    setAssignFailure(null);
    try {
      await assign({ itemId: item.id, assignedToMemberId: memberId });
    } catch (error) {
      setAssignFailure(t("lists.assign.failed", { name: item.name, reason: errorText(error) ?? t("lists.detail.error") }));
    }
  }

  /** Solo llega lo que cambió: la edición es campo a campo (RF-LIS-09 CA1). */
  function onSave(item: ListItem, patch: Partial<ItemChanges>): void {
    setFailure(null);
    if (Object.keys(patch).length === 0) {
      setEditingItem(null);
      return;
    }
    updateItem.mutate(
      { itemId: item.id, ...patch },
      {
        onSuccess: () => setEditingItem(null),
        onError: (error) => {
          if (errorCode(error) === "ITEM_NOT_FOUND") setEditingItem(null);
          setFailure(errorText(error) ?? t("lists.detail.error"));
        },
      },
    );
  }

  /** La foto se guarda en cuanto se sube: el resto del formulario sigue como esté. */
  async function onPhoto(item: ListItem, photoAttachmentId: string | null): Promise<void> {
    setFailure(null);
    try {
      await updateItem.mutateAsync({ itemId: item.id, photoAttachmentId });
    } catch (error) {
      setFailure(errorText(error) ?? t("lists.detail.error"));
    }
  }

  function onMove(group: readonly ListItem[], item: ListItem, direction: -1 | 1): void {
    const order = moveWithinGroup(
      fullOrder,
      group.map((entry) => entry.id),
      item.id,
      direction,
    );
    if (order) reorder.mutate(order, { onError: (error) => setFailure(errorText(error) ?? t("lists.detail.error")) });
  }

  const banner = !householdWritable ? t("lists.detail.readOnlyBanner") : list.archivedAt !== null ? t("lists.detail.archivedBanner") : null;
  const menuActions = [
    perm.editList && writable ? { key: "edit", label: t("lists.detail.rename"), run: () => setEditingList(true) } : null,
    perm.people ? { key: "people", label: t("lists.sharing.manage"), run: () => setDialog("members") } : null,
    perm.repeat && caps.known && recurrence.isSuccess ? { key: "repeat", label: t("lists.recurrence.menu"), run: () => setDialog("recurrence") } : null,
    perm.add && caps.known ? { key: "applyTemplate", label: t("lists.templates.apply"), run: () => setDialog("applyTemplate") } : null,
    perm.addTemplate && caps.known ? { key: "saveTemplate", label: t("lists.templates.saveFrom"), run: () => setDialog("saveTemplate") } : null,
    perm.remove && checkedCount > 0 && caps.cleanups.includes("clearChecked") ? { key: "clear", label: t("lists.detail.clearChecked"), run: () => setConfirm("clear") } : null,
    perm.check && checkedCount > 0 && caps.cleanups.includes("reset") ? { key: "reset", label: t("lists.detail.reset"), run: () => setConfirm("reset") } : null,
    perm.editList && list.archivedAt === null ? { key: "archive", label: t("lists.detail.archive"), run: () => archive.mutate({ householdId: household.id, listId: list.id }) } : null,
    perm.editList && list.archivedAt !== null ? { key: "restore", label: t("lists.detail.restore"), run: () => restore.mutate({ householdId: household.id, listId: list.id }) } : null,
    perm.deleteList ? { key: "delete", label: t("lists.detail.delete"), run: () => setConfirm("delete") } : null,
  ].filter((action) => action !== null);

  return (
    <div className="flex flex-col gap-4" data-testid="list-detail">
      <div className="flex flex-col gap-1">
        <Link to="/h/$householdId/lists" params={{ householdId: household.id }} className="flex min-h-11 items-center self-start text-sm text-primary hover:underline">
          {t("lists.detail.back")}
        </Link>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-xl font-bold">
              <Icon name={list.icon ?? caps.icon} size={22} className="shrink-0 text-primary" />
              <span className="truncate">{list.name}</span>
            </h1>
            {list.description ? <p className="text-sm text-muted">{list.description}</p> : null}
            <p className="text-sm text-muted">
              {t("lists.detail.progress", { checked: checkedCount, total: items.length })}
              {list.visibility === "PRIVATE" ? (
                <span className="ml-2 inline-flex items-center gap-1" data-testid="private-badge">
                  <Icon name="Lock" size={14} />
                  {t("lists.detail.privateBadge")}
                </span>
              ) : null}
            </p>
            {sharedText ? (
              <p className="flex items-center gap-1 text-sm text-muted" data-testid="shared-badge">
                <Icon name="Users" size={14} className="shrink-0" />
                <span className="min-w-0 break-words">{sharedText}</span>
              </p>
            ) : null}
            {estimated !== null && currency ? (
              <p className="text-sm font-medium tabular-nums" data-testid="estimated-total">
                {t("lists.detail.estimated", { total: formatMoney(estimated, currency, locale) })}
              </p>
            ) : null}
          </div>
          {menuActions.length > 0 ? (
            <Button variant="secondary" aria-expanded={menuOpen} aria-controls="list-actions" onClick={() => setMenuOpen((open) => !open)} aria-label={t("lists.detail.menu")}>
              <Icon name="Ellipsis" size={20} />
            </Button>
          ) : null}
        </div>
        {menuOpen && menuActions.length > 0 ? (
          <fieldset id="list-actions" className="flex flex-wrap gap-2 rounded-card border border-border bg-surface p-2" aria-label={t("lists.detail.menu")}>
            {menuActions.map((action) => (
              <Button
                key={action.key}
                variant={action.key === "delete" ? "danger" : "secondary"}
                onClick={() => {
                  setMenuOpen(false);
                  setNotice(null);
                  action.run();
                }}
              >
                {action.label}
              </Button>
            ))}
          </fieldset>
        ) : null}
        {canShop(household, list) ? (
          <Button asChild variant="secondary" className="mt-2 self-stretch sm:self-start">
            <Link to="/h/$householdId/lists/$listId/shop" params={{ householdId: household.id, listId: list.id }}>
              <Icon name="ShoppingCart" size={18} />
              {t("lists.detail.shop")}
            </Link>
          </Button>
        ) : null}
      </div>

      {writable && recurrence.data?.recurrence ? <RecurrenceLine householdId={household.id} recurrence={recurrence.data.recurrence} onChoose={perm.repeat ? () => setDialog("recurrence") : undefined} /> : null}

      {banner ? (
        <output className="block rounded-card border border-border bg-surface px-3 py-2 text-sm" data-testid="read-only-banner">
          {banner}
        </output>
      ) : null}

      {/* Solo en las listas que pueden ser destino de una propuesta (RF-LIS-36 CA2 y CA6). */}
      {list.type === "SHOPPING" && list.archivedAt === null ? <ProposalsStrip household={household} currentListId={list.id} /> : null}

      {editingList ? (
        <Card title={t("lists.form.editTitle")}>
          <ListForm
            mode="edit"
            initial={{ name: list.name, type: list.type, description: list.description ?? "", visibility: list.visibility, sharedWithMemberIds: list.sharedWithMemberIds, templateId: "" }}
            visibilities={household.type === "PERSONAL" ? null : visibilityOptions({ memberId: me, role }, list, isCreatorActive)}
            createdByMe={list.createdByMemberId === me}
            people={people.filter((person) => person.id !== me)}
            pending={updateList.isPending}
            error={updateList.error}
            onCancel={() => {
              setEditingList(false);
              updateList.reset();
            }}
            onSubmit={(value) => {
              const visibility = value.visibility === list.visibility ? undefined : SELECTABLE_VISIBILITIES.find((candidate) => candidate === value.visibility);
              updateList.mutate(
                {
                  householdId: household.id,
                  listId: list.id,
                  name: value.name,
                  description: value.description || null,
                  // Vacío al abrirla: el servidor no abre una restringida si no se dice que se sabe que lo es.
                  ...(visibility ? { visibility, sharedWithMemberIds: visibility === "RESTRICTED" ? value.sharedWithMemberIds : [] } : {}),
                },
                {
                  onSuccess: () => {
                    setEditingList(false);
                    setNotice(t("lists.form.saved"));
                  },
                },
              );
            }}
          />
        </Card>
      ) : null}

      {perm.add ? (
        <div className="flex flex-col gap-1">
          {target ? (
            <p className="flex items-center text-sm" data-testid="add-target">
              <span className="min-w-0 truncate">{t("lists.section.adding", { name: target.name })}</span>
              <button type="button" onClick={() => setTargetId(null)} aria-label={t("lists.section.stopAdding", { name: target.name })} className="flex size-11 shrink-0 items-center justify-center text-muted hover:text-text">
                <Icon name="X" size={16} />
              </button>
            </p>
          ) : null}
          <QuickAdd
            householdId={household.id}
            listId={list.id}
            caps={caps}
            items={items}
            canHide={perm.edit}
            inputRef={quickAddInput}
            onAdd={(value) => {
              addItem.mutate({ id: newItemId(), ...value, sectionId: target?.id ?? null, dueDate: newDue || null }, { onError: (error) => setFailure(errorText(error) ?? t("lists.detail.error")) });
              // Solo para esta: la siguiente no hereda la fecha sin que nadie se dé cuenta.
              setNewDue(null);
            }}
          />
          {!caps.dueDate ? null : newDue === null ? (
            <button type="button" onClick={() => setNewDue(today)} className="flex min-h-11 items-center gap-2 self-start px-1 text-sm font-medium text-primary">
              <Icon name="Calendar" size={18} />
              {t("lists.detail.setDue")}
            </button>
          ) : (
            <div className="flex items-end gap-1">
              <div className="min-w-0 flex-1">
                <TextField label={t("lists.detail.newDue")} type="date" max="9999-12-31" value={newDue} onChange={(event) => setNewDue(event.target.value)} />
              </div>
              <button type="button" onClick={() => setNewDue(null)} aria-label={t("lists.detail.clearDue")} className="flex size-11 shrink-0 items-center justify-center text-muted hover:text-text">
                <Icon name="X" size={18} />
              </button>
            </div>
          )}
        </div>
      ) : null}

      {showMineFilter ? (
        <fieldset className="flex flex-wrap gap-2" aria-label={t("lists.detail.filterMine")}>
          {(["all", "mine", "onlyMine"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={cn(chipClass, filter === value ? "border-primary bg-primary text-on-primary" : "border-border bg-surface text-text")}
            >
              {t(value === "all" ? "lists.detail.filterAll" : value === "mine" ? "lists.detail.filterMine" : "lists.detail.filterOnlyMine")}
            </button>
          ))}
        </fieldset>
      ) : null}

      {canSortByDate ? (
        <fieldset className="flex flex-wrap gap-2" aria-label={t("lists.detail.sortLabel")}>
          {[false, true].map((value) => (
            <button
              key={String(value)}
              type="button"
              aria-pressed={byDate === value}
              onClick={() => setByDate(value)}
              className={cn(chipClass, byDate === value ? "border-primary bg-primary text-on-primary" : "border-border bg-surface text-text")}
            >
              {t(value ? "lists.detail.sortDue" : "lists.detail.sortManual")}
            </button>
          ))}
        </fieldset>
      ) : null}

      {assignFailure ? (
        <p role="alert" className="text-sm break-words text-danger">
          {assignFailure}
        </p>
      ) : null}
      {failure && editingItem === null ? (
        <p role="alert" className="text-sm text-danger">
          {failure}
        </p>
      ) : null}
      {notice ? (
        <output className="block text-sm text-muted">
          {notice}
        </output>
      ) : null}

      {items.length === 0 ? <p className="text-sm text-muted">{t("lists.detail.empty")}</p> : null}
      {items.length > 0 && visible.length === 0 ? <p className="text-sm text-muted">{t("lists.detail.emptyFiltered")}</p> : null}

      <section ref={itemsRegion} tabIndex={-1} aria-label={t("lists.detail.items")} className="flex flex-col gap-3" data-testid="list-items">
        {groups.map((group) => (
          <section key={group.key} aria-label={group.heading ?? undefined}>
            {group.section ? (
              <SectionHeader
                householdId={household.id}
                listId={list.id}
                section={group.section}
                sections={sections}
                itemCount={items.filter((item) => item.sectionId === group.section?.id).length}
                canManage={manageSections}
                onAddHere={
                  perm.add
                    ? () => {
                        setTargetId(group.key);
                        quickAddInput.current?.focus();
                      }
                    : undefined
                }
              />
            ) : group.heading !== null ? (
              <h2 className="px-1 pb-1 text-xs font-semibold tracking-wide text-muted uppercase">{group.heading}</h2>
            ) : null}
            {group.items.length === 0 ? <p className="px-1 pb-1 text-sm text-muted">{t("lists.section.empty")}</p> : null}
            <ul className={cn("rounded-card border border-border bg-surface px-1", group.items.length === 0 && "hidden")}>
              {group.items.map((item, index) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  context={rowContext}
                  permissions={{ check: perm.check, edit: perm.edit, remove: perm.remove, photo: perm.edit && can(household, "core.attachment.upload") }}
                  memberName={memberName}
                  editing={editingItem === item.id}
                  onEdit={() => {
                    setFailure(null);
                    setEditingItem((current) => (current === item.id ? null : item.id));
                  }}
                  onToggle={() => onToggle(item)}
                  onAssign={canQuickAssign(item) ? () => setAssigningId(item.id) : undefined}
                  onSave={(changes) => onSave(item, changes)}
                  onCancel={() => setEditingItem(null)}
                  onDelete={() => scheduleDelete(item)}
                  onPhoto={(attachmentId) => onPhoto(item, attachmentId)}
                  onMove={(direction) => onMove(group.items, item, direction)}
                  canMoveUp={!sortedByDate && index > 0}
                  canMoveDown={!sortedByDate && index < group.items.length - 1}
                  saving={updateItem.isPending}
                  error={editingItem === item.id ? failure : null}
                  highlighted={item.id === highlightedItemId}
                />
              ))}
            </ul>
          </section>
        ))}
        {manageSections && !sortedByDate ? <NewSection householdId={household.id} listId={list.id} /> : null}
      </section>

      <MoreSheet open={sheetOpen} onClose={() => setAssigningId(null)} title={assigning ? t("lists.assign.title", { name: assigning.name }) : ""} testId="assign-sheet">
        {assigning ? <AssigneeOptions people={assignees} current={assigning.assignedToMemberId} onChoose={(memberId) => void onAssign(assigning, memberId)} /> : null}
      </MoreSheet>

      <ActivityTimeline household={household} entity={{ moduleId: "lists", entityType: "list", entityId: list.id }} />

      {undo ? (
        <output className="fixed inset-x-2 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 mx-auto flex max-w-md items-center justify-between gap-2 rounded-card bg-text px-4 py-2 text-sm text-background shadow-lg lg:bottom-4" data-testid="undo-toast">
          <span className="min-w-0 truncate">{t("lists.detail.itemDeleted", { name: undo.name })}</span>
          <button type="button" className="min-h-11 px-2 font-semibold underline" onClick={cancelDelete}>
            {t("lists.detail.undo")}
          </button>
        </output>
      ) : null}

      {dialog === "members" ? (
        <MembersDialog
          householdId={household.id}
          list={list}
          people={people}
          me={me}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            setNotice(t("lists.sharing.saved"));
          }}
        />
      ) : null}
      {dialog === "saveTemplate" ? (
        <SaveTemplateDialog
          householdId={household.id}
          list={list}
          onClose={() => setDialog(null)}
          onSaved={(name) => {
            setDialog(null);
            setNotice(t("lists.templates.saved", { name }));
          }}
        />
      ) : null}
      {dialog === "applyTemplate" ? (
        <ApplyTemplateDialog
          householdId={household.id}
          list={list}
          onClose={() => setDialog(null)}
          onApplied={({ added, skipped }) => {
            setDialog(null);
            setNotice(t("lists.templates.applied", { added, skipped }));
          }}
        />
      ) : null}
      {dialog === "recurrence" ? (
        <RecurrenceDialog
          householdId={household.id}
          timeZone={household.timezone}
          today={today}
          list={list}
          recurrence={recurrence.data?.recurrence ?? null}
          onClose={() => setDialog(null)}
          onDone={(message) => {
            setDialog(null);
            setNotice(message);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={confirm === "delete"}
        title={t("lists.detail.deleteTitle", { name: list.name })}
        confirmLabel={t("lists.detail.delete")}
        cancelLabel={t("lists.form.cancel")}
        danger
        pending={removeList.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() =>
          removeList.mutate(
            { householdId: household.id, listId: list.id },
            {
              onSuccess: () => {
                setConfirm(null);
                void navigate({ to: "/h/$householdId/lists", params: { householdId: household.id } });
              },
            },
          )
        }
      >
        <p>{t("lists.detail.deleteBody", { count: items.length })}</p>
        {removeList.isError ? (
          <p role="alert" className="text-danger">
            {failureText(removeList.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "clear"}
        title={t("lists.detail.clearCheckedTitle")}
        confirmLabel={t("lists.detail.clearChecked")}
        cancelLabel={t("lists.form.cancel")}
        danger
        pending={clearChecked.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() =>
          clearChecked.mutate(
            { householdId: household.id, listId: list.id },
            {
              onSuccess: (result) => {
                setConfirm(null);
                setNotice(t("lists.detail.cleared", { count: result.cleared }));
              },
              onError: (error) => {
                setConfirm(null);
                setFailure(errorText(error) ?? t("lists.detail.error"));
              },
            },
          )
        }
      >
        <p>{t("lists.detail.clearCheckedBody", { count: checkedCount })}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "reset"}
        title={t("lists.detail.resetTitle")}
        confirmLabel={t("lists.detail.reset")}
        cancelLabel={t("lists.form.cancel")}
        pending={reset.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() =>
          reset.mutate(
            { householdId: household.id, listId: list.id },
            {
              onSuccess: (result) => {
                setConfirm(null);
                setNotice(t("lists.detail.resetDone", { count: result.reset }));
              },
              onError: (error) => {
                setConfirm(null);
                setFailure(errorText(error) ?? t("lists.detail.error"));
              },
            },
          )
        }
      >
        <p>{t("lists.detail.resetBody", { count: checkedCount })}</p>
      </ConfirmDialog>
    </div>
  );
}
