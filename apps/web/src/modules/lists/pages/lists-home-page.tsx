import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { newItemId, useCreateList, useLists, useReorderLists } from "@fogarr/module-lists/client/use-lists";
import { useTemplates } from "@fogarr/module-lists/client/use-organize";
import { capabilitiesOf, DEFAULT_LIST_TYPE } from "@fogarr/module-lists/domain/list-types";
import { LIST_TYPES, type ListSummary } from "@fogarr/module-lists/domain/types";
import { SELECTABLE_VISIBILITIES } from "@fogarr/module-lists/domain/visibility";
import { failureText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { cn } from "@/ui/cn";
import { ListForm } from "../components/list-form";
import { useActivePeople, useSharedText } from "../components/people";
import { ProposalsStrip } from "../components/proposals-strip";
import { canWriteHousehold } from "../components/read-only";

const chipClass = "min-h-11 rounded-full border px-4 text-sm font-medium";

/** Tarjeta de una lista en el índice (RF-LIS-05): icono, nombre, candado si es privada, con quién se comparte si es de algunas personas, y progreso. */
function ListCard({ list, sharedText, householdId, canMove, onMove, first, last }: { list: ListSummary; sharedText: string | null; householdId: string; canMove: boolean; onMove(direction: -1 | 1): void; first: boolean; last: boolean }) {
  const t = useTranslations();
  const done = list.itemCount > 0 && list.checkedCount === list.itemCount;
  return (
    <li className="flex items-stretch gap-2 rounded-card border border-border bg-surface" data-testid="list-card" data-list={list.name}>
      <Link to="/h/$householdId/lists/$listId" params={{ householdId, listId: list.id }} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-3 py-2">
        <Icon name={list.icon ?? capabilitiesOf(list.type).icon} size={22} className="shrink-0 text-primary" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1 truncate font-medium">
            <span className="truncate">{list.name}</span>
            {list.visibility === "PRIVATE" ? (
              <span className="shrink-0 text-muted" title={t("lists.index.private")}>
                <Icon name="Lock" size={14} />
                <span className="sr-only">{t("lists.index.private")}</span>
              </span>
            ) : null}
          </span>
          {sharedText ? (
            <span className="flex items-center gap-1 text-sm text-muted" data-testid="shared-with">
              <Icon name="Users" size={14} className="shrink-0" />
              <span className="min-w-0 break-words">{sharedText}</span>
            </span>
          ) : null}
          <span className="text-sm text-muted">
            {list.itemCount === 0 ? t("lists.index.emptyList") : done ? t("lists.index.done") : t("lists.index.progress", { checked: list.checkedCount, total: list.itemCount })}
            {list.myPendingCount > 0 ? ` · ${t("lists.index.mine", { count: list.myPendingCount })}` : null}
          </span>
        </span>
      </Link>
      {canMove ? (
        <span className="flex flex-col justify-center">
          <button type="button" className="flex h-7 w-11 items-center justify-center text-muted disabled:opacity-30" disabled={first} onClick={() => onMove(-1)} aria-label={t("lists.index.moveUp", { name: list.name })}>
            <Icon name="ArrowUp" size={16} />
          </button>
          <button type="button" className="flex h-7 w-11 items-center justify-center text-muted disabled:opacity-30" disabled={last} onClick={() => onMove(1)} aria-label={t("lists.index.moveDown", { name: list.name })}>
            <Icon name="ArrowDown" size={16} />
          </button>
        </span>
      ) : null}
    </li>
  );
}

/** Índice de listas del hogar (RF-LIS-05): crear, filtrar por tipo y reordenar. */
export function ListsHomePage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const navigate = useNavigate();
  const lists = useLists(household.id, { poll: true });
  const create = useCreateList();
  const reorder = useReorderLists();
  // El id de la lista que se está creando: repetir el envío tras un fallo no crea otra.
  const [creating, setCreating] = useState<string | null>(null);
  const templates = useTemplates(household.id, { enabled: creating !== null });
  const people = useActivePeople(household.id);
  const sharedText = useSharedText(household);
  const [type, setType] = useState<string | null>(null);
  const writable = canWriteHousehold(household);
  const canCreate = writable && can(household, "lists.list.create");
  const canMove = writable && can(household, "lists.list.update");
  const all = lists.data?.items ?? [];
  const items = type ? all.filter((list) => list.type === type) : all;
  const presentTypes = LIST_TYPES.filter((candidate) => all.some((list) => list.type === candidate));

  function move(index: number, direction: -1 | 1): void {
    const order = all.map((list) => list.id);
    const id = items[index]?.id;
    const target = items[index + direction]?.id;
    if (!id || !target) return;
    const from = order.indexOf(id);
    const to = order.indexOf(target);
    order[from] = target;
    order[to] = id;
    reorder.mutate({ householdId: household.id, order });
  }

  return (
    <div className="flex flex-col gap-4" data-testid="lists-home">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-bold">{t("lists.index.title")}</h1>
        {canCreate && creating === null ? (
          <Button onClick={() => setCreating(newItemId())} data-testid="new-list">
            <Icon name="Plus" size={18} />
            {t("lists.index.new")}
          </Button>
        ) : null}
      </div>

      {creating !== null ? (
        <Card title={t("lists.form.createTitle")}>
          <ListForm
            mode="create"
            initial={{ name: "", type: DEFAULT_LIST_TYPE, description: "", visibility: "HOUSEHOLD", sharedWithMemberIds: [], templateId: "" }}
            visibilities={household.type === "PERSONAL" ? null : SELECTABLE_VISIBILITIES}
            people={people.filter((person) => person.id !== household.member.id)}
            templates={templates.data?.items ?? []}
            pending={create.isPending}
            error={create.error}
            onCancel={() => {
              setCreating(null);
              create.reset();
            }}
            onSubmit={(value) =>
              create.mutate(
                {
                  householdId: household.id,
                  id: creating,
                  name: value.name,
                  type: LIST_TYPES.find((type) => type === value.type) ?? DEFAULT_LIST_TYPE,
                  visibility: SELECTABLE_VISIBILITIES.find((visibility) => visibility === value.visibility) ?? "PRIVATE",
                  ...(value.description ? { description: value.description } : {}),
                  ...(value.visibility === "RESTRICTED" ? { sharedWithMemberIds: value.sharedWithMemberIds } : {}),
                  ...(value.templateId ? { templateId: value.templateId } : {}),
                },
                {
                  onSuccess: (list) => {
                    setCreating(null);
                    void navigate({ to: "/h/$householdId/lists/$listId", params: { householdId: household.id, listId: list.id } });
                  },
                },
              )
            }
          />
        </Card>
      ) : null}

      <ProposalsStrip household={household} {...(canCreate ? { onCreateList: () => setCreating(newItemId()) } : {})} />

      {presentTypes.length > 1 ? (
        <fieldset className="flex flex-wrap gap-2" aria-label={t("lists.index.filterLabel")}>
          {[null, ...presentTypes].map((candidate) => (
            <button
              key={candidate ?? "all"}
              type="button"
              aria-pressed={type === candidate}
              onClick={() => setType(candidate)}
              className={cn(chipClass, type === candidate ? "border-primary bg-primary text-on-primary" : "border-border bg-surface text-text")}
            >
              {candidate ? t(`lists.type.${candidate}`) : t("lists.index.allTypes")}
            </button>
          ))}
        </fieldset>
      ) : null}

      {lists.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {lists.isError ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(lists.error, t)}
        </p>
      ) : null}
      {lists.isSuccess && items.length === 0 ? <p className="text-sm text-muted">{all.length === 0 ? t("lists.index.empty") : t("lists.index.emptyFiltered")}</p> : null}
      {reorder.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t("lists.index.reorderFailed")}
        </p>
      ) : null}

      <ul className="flex flex-col gap-2" data-testid="lists-index">
        {items.map((list, index) => (
          <ListCard key={list.id} list={list} sharedText={sharedText(list)} householdId={household.id} canMove={canMove && !reorder.isPending} onMove={(direction) => move(index, direction)} first={index === 0} last={index === items.length - 1} />
        ))}
      </ul>

      <div className="flex flex-wrap gap-x-6">
        <Link to="/h/$householdId/lists/archived" params={{ householdId: household.id }} className="flex min-h-11 items-center text-sm text-primary hover:underline">
          {t("lists.index.archivedLink")}
        </Link>
        <Link to="/h/$householdId/lists/templates" params={{ householdId: household.id }} className="flex min-h-11 items-center text-sm text-primary hover:underline">
          {t("lists.index.templatesLink")}
        </Link>
        {can(household, "lists.item.update") ? (
          <Link to="/h/$householdId/lists/settings/suggestions" params={{ householdId: household.id }} className="flex min-h-11 items-center text-sm text-primary hover:underline">
            {t("lists.index.hiddenLink")}
          </Link>
        ) : null}
        {can(household, "lists.aisle.manage") ? (
          <Link to="/h/$householdId/lists/settings/aisles" params={{ householdId: household.id }} className="flex min-h-11 items-center text-sm text-primary hover:underline">
            {t("lists.index.aislesLink")}
          </Link>
        ) : null}
      </div>
    </div>
  );
}
