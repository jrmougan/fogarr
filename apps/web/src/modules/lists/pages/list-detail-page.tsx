import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { MEMBER_ROLES, type MemberRole } from "@fogarr/core/kernel";
import {
  newItemId,
  useAddItem,
  useArchiveList,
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
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { findPendingDuplicate } from "@fogarr/module-lists/domain/normalize";
import { filterMine, groupItems, moveWithinGroup, sortByOrder, type MineFilter } from "@fogarr/module-lists/domain/ordering";
import { parseQuickAddFor } from "@fogarr/module-lists/domain/quick-add";
import { ITEM_NAME_MAX, type List, type ListItem } from "@fogarr/module-lists/domain/types";
import { canAssignTo, canDeleteList, visibilityChange } from "@fogarr/module-lists/domain/visibility";
import { errorCode, errorStatus, errorText, failureText } from "@/core/api";
import { ActivityTimeline } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, Icon } from "@/ui";
import { cn } from "@/ui/cn";
import { ItemRow, type ItemChanges } from "../components/item-row";
import { ListForm } from "../components/list-form";
import { ProposalsStrip } from "../components/proposals-strip";
import { canWriteHousehold } from "../components/read-only";

/** Tiempo para «Deshacer» un borrado (RF-LIS-09 CA2). */
const UNDO_MS = 5000;

const chipClass = "min-h-11 rounded-full border px-4 text-sm font-medium";

const roleOf = (household: HouseholdView): MemberRole => MEMBER_ROLES.find((role) => role === household.member.role) ?? "LIMITED";

/** Detalle de una lista (apartado 6.2): captura rápida, elementos por pasillo, marcado y acciones. */
export function ListDetailPage({ household, listId }: { household: HouseholdView; listId: string }) {
  const t = useTranslations();
  const snapshot = useListSnapshot(household.id, listId);

  if (snapshot.isPending) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  if (snapshot.isError) {
    return (
      <div className="flex flex-col gap-3" data-testid="list-not-found">
        <p role="alert" className="text-sm text-danger">
          {errorStatus(snapshot.error) === 404 ? t("lists.errors.LIST_NOT_FOUND") : failureText(snapshot.error, t)}
        </p>
        <Link to="/h/$householdId/lists" params={{ householdId: household.id }} className="text-sm text-primary hover:underline">
          {t("lists.detail.back")}
        </Link>
      </div>
    );
  }
  return <ListDetail household={household} list={snapshot.data.list} items={snapshot.data.items} />;
}

function ListDetail({ household, list, items }: { household: HouseholdView; list: List; items: ListItem[] }) {
  const t = useTranslations();
  const navigate = useNavigate();
  const me = household.member.id;
  const role = roleOf(household);
  const caps = capabilitiesOf(list.type);
  const members = useMembers(household.id);

  const householdWritable = canWriteHousehold(household);
  const writable = householdWritable && list.archivedAt === null;
  const perm = {
    add: writable && can(household, "lists.item.create"),
    check: writable && can(household, "lists.item.check"),
    edit: writable && can(household, "lists.item.update"),
    remove: writable && can(household, "lists.item.delete"),
    editList: householdWritable && can(household, "lists.list.update"),
    deleteList: householdWritable && can(household, "lists.list.delete") && canDeleteList({ memberId: me, role }, list),
  };
  const otherVisibility = list.visibility === "PRIVATE" ? "HOUSEHOLD" : "PRIVATE";
  const canChangeVisibility = household.type !== "PERSONAL" && visibilityChange({ memberId: me, role }, list, otherVisibility) !== "forbidden";

  const setChecked = useSetItemChecked(household.id, list.id, me);
  const addItem = useAddItem(household.id, list.id, me);
  const updateItem = useUpdateItem(household.id, list.id);
  const deleteItem = useDeleteItem(household.id, list.id);
  const reorder = useReorderItems(household.id, list.id);
  const updateList = useUpdateList();
  const archive = useArchiveList();
  const restore = useRestoreList();
  const removeList = useDeleteList();
  const clearChecked = useClearChecked();
  const reset = useResetList();

  const [filter, setFilter] = useState<MineFilter>("all");
  const [editingItem, setEditingItem] = useState<string | null>(null);
  const [editingList, setEditingList] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirm, setConfirm] = useState<"delete" | "clear" | "reset" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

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
  const assignees = (members.data?.items ?? [])
    .filter((member) => member.status === "ACTIVE" && member.role !== "GUEST" && canAssignTo(list, member.id))
    .map((member) => ({ id: member.id, name: member.displayName }));
  const showMineFilter = household.type !== "PERSONAL" && items.some((item) => item.assignedToMemberId !== null);

  const visible = filterMine(
    items.filter((item) => !hidden.has(item.id)),
    me,
    showMineFilter ? filter : "all",
  );
  const { groups, showHeaders } = groupItems(visible, { byAisle: caps.aisles });
  const fullOrder = sortByOrder(items).map((item) => item.id);
  const checkedCount = items.filter((item) => item.isChecked).length;

  function onToggle(item: ListItem): void {
    setFailure(null);
    setChecked.mutate({ itemId: item.id, checked: !item.isChecked }, { onError: (error) => setFailure(errorText(error) ?? t("lists.detail.error")) });
  }

  function onSave(item: ListItem, changes: ItemChanges): void {
    setFailure(null);
    // Solo se envía lo que cambió: la edición es campo a campo (RF-LIS-09 CA1).
    const patch = Object.fromEntries(Object.entries(changes).filter(([key, value]) => item[key as keyof ItemChanges] !== value));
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
    perm.remove && checkedCount > 0 && caps.cleanups.includes("clearChecked") ? { key: "clear", label: t("lists.detail.clearChecked"), run: () => setConfirm("clear") } : null,
    perm.check && checkedCount > 0 && caps.cleanups.includes("reset") ? { key: "reset", label: t("lists.detail.reset"), run: () => setConfirm("reset") } : null,
    perm.editList && list.archivedAt === null ? { key: "archive", label: t("lists.detail.archive"), run: () => archive.mutate({ householdId: household.id, listId: list.id }) } : null,
    perm.editList && list.archivedAt !== null ? { key: "restore", label: t("lists.detail.restore"), run: () => restore.mutate({ householdId: household.id, listId: list.id }) } : null,
    perm.deleteList ? { key: "delete", label: t("lists.detail.delete"), run: () => setConfirm("delete") } : null,
  ].filter((action) => action !== null);

  return (
    <div className="flex flex-col gap-4" data-testid="list-detail">
      <div className="flex flex-col gap-1">
        <Link to="/h/$householdId/lists" params={{ householdId: household.id }} className="self-start text-sm text-primary hover:underline">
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
                  action.run();
                }}
              >
                {action.label}
              </Button>
            ))}
          </fieldset>
        ) : null}
      </div>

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
            initial={{ name: list.name, type: list.type, description: list.description ?? "", visibility: list.visibility }}
            showVisibility={canChangeVisibility}
            pending={updateList.isPending}
            error={updateList.error}
            onCancel={() => {
              setEditingList(false);
              updateList.reset();
            }}
            onSubmit={(value) =>
              updateList.mutate(
                {
                  householdId: household.id,
                  listId: list.id,
                  name: value.name,
                  description: value.description || null,
                  ...(value.visibility !== list.visibility && (value.visibility === "PRIVATE" || value.visibility === "HOUSEHOLD") ? { visibility: value.visibility } : {}),
                },
                {
                  onSuccess: () => {
                    setEditingList(false);
                    setNotice(t("lists.form.saved"));
                  },
                },
              )
            }
          />
        </Card>
      ) : null}

      {perm.add ? <QuickAdd caps={caps} items={items} onAdd={(value) => addItem.mutate({ id: newItemId(), ...value }, { onError: (error) => setFailure(errorText(error) ?? t("lists.detail.error")) })} /> : null}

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

      {failure ? (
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

      <div className="flex flex-col gap-3" data-testid="list-items">
        {groups.map((group) => (
          <section key={group.aisleKey ?? "none"} aria-label={showHeaders ? t(group.aisleKey ? `lists.aisle.${group.aisleKey}` : "lists.aisle.none") : undefined}>
            {showHeaders ? <h2 className="px-1 pb-1 text-xs font-semibold tracking-wide text-muted uppercase">{t(group.aisleKey ? `lists.aisle.${group.aisleKey}` : "lists.aisle.none")}</h2> : null}
            <ul className="rounded-card border border-border bg-surface px-1">
              {group.items.map((item, index) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  caps={caps}
                  permissions={{ check: perm.check, edit: perm.edit, remove: perm.remove }}
                  memberName={memberName}
                  assignees={assignees}
                  editing={editingItem === item.id}
                  onEdit={() => {
                    setFailure(null);
                    setEditingItem((current) => (current === item.id ? null : item.id));
                  }}
                  onToggle={() => onToggle(item)}
                  onSave={(changes) => onSave(item, changes)}
                  onCancel={() => setEditingItem(null)}
                  onDelete={() => scheduleDelete(item)}
                  onMove={(direction) => onMove(group.items, item, direction)}
                  canMoveUp={index > 0}
                  canMoveDown={index < group.items.length - 1}
                  saving={updateItem.isPending}
                  error={null}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>

      <ActivityTimeline household={household} entity={{ moduleId: "lists", entityType: "list", entityId: list.id }} />

      {undo ? (
        <output className="fixed inset-x-2 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 mx-auto flex max-w-md items-center justify-between gap-2 rounded-card bg-text px-4 py-2 text-sm text-background shadow-lg lg:bottom-4" data-testid="undo-toast">
          <span className="min-w-0 truncate">{t("lists.detail.itemDeleted", { name: undo.name })}</span>
          <button type="button" className="min-h-11 px-2 font-semibold underline" onClick={cancelDelete}>
            {t("lists.detail.undo")}
          </button>
        </output>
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

/**
 * Captura rápida (RF-LIS-07): Intro añade, el campo se vacía y conserva el foco. Reconoce
 * cantidad y unidad según el tipo de lista (CA2) y avisa, sin bloquear, si ya hay un
 * pendiente con el mismo nombre (CA4).
 */
function QuickAdd({ caps, items, onAdd }: { caps: ReturnType<typeof capabilitiesOf>; items: readonly ListItem[]; onAdd(value: { name: string; quantity: string | null; unit: string | null }): void }) {
  const t = useTranslations();
  const [text, setText] = useState("");
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  function add(force: boolean): void {
    const parsed = parseQuickAddFor(caps, text);
    if (!parsed.name) return;
    const existing = findPendingDuplicate(items, parsed.name);
    if (existing && !force) {
      setDuplicate(existing.name);
      return;
    }
    onAdd({ name: parsed.name.slice(0, ITEM_NAME_MAX), quantity: parsed.quantity, unit: parsed.unit });
    setText("");
    setDuplicate(null);
    input.current?.focus();
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    add(duplicate !== null);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-1" data-testid="quick-add">
      <label htmlFor="quick-add-input" className="sr-only">
        {t("lists.detail.quickAdd")}
      </label>
      <div className="flex gap-2">
        <input
          id="quick-add-input"
          ref={input}
          value={text}
          maxLength={ITEM_NAME_MAX + 20}
          autoComplete="off"
          enterKeyHint="enter"
          placeholder={t("lists.detail.quickAddPlaceholder")}
          aria-describedby="quick-add-hint"
          onChange={(event) => {
            setText(event.target.value);
            setDuplicate(null);
          }}
          className="min-h-11 min-w-0 flex-1 rounded-card border border-border bg-background px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        />
        <Button type="submit" disabled={text.trim().length === 0} aria-label={t("lists.detail.add")}>
          <Icon name="Plus" size={20} />
        </Button>
      </div>
      {duplicate ? (
        <output className="flex flex-wrap items-center gap-2 text-sm">
          {t("lists.detail.duplicate", { name: duplicate })}
          <button type="button" className="min-h-11 font-semibold text-primary underline" onClick={() => add(true)}>
            {t("lists.detail.addAnyway")}
          </button>
        </output>
      ) : (
        <p id="quick-add-hint" className="text-xs text-muted">
          {t("lists.detail.quickAddHint")}
        </p>
      )}
    </form>
  );
}
