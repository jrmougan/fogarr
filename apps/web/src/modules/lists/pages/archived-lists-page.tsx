import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useLists, useRestoreList } from "@fogarr/module-lists/client/use-lists";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { failureText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Icon } from "@/ui";
import { canWriteHousehold } from "../components/read-only";

/** Listas archivadas (RF-LIS-03 CA2): se consultan en solo lectura y se pueden restaurar. */
export function ArchivedListsPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const lists = useLists(household.id, { archived: true });
  const restore = useRestoreList();
  const canRestore = canWriteHousehold(household) && can(household, "lists.list.update");
  const items = lists.data?.items ?? [];

  return (
    <div className="flex flex-col gap-4" data-testid="lists-archived">
      <Link to="/h/$householdId/lists" params={{ householdId: household.id }} className="flex min-h-11 items-center self-start text-sm text-primary hover:underline">
        {t("lists.archived.back")}
      </Link>
      <h1 className="text-xl font-bold">{t("lists.archived.title")}</h1>
      {lists.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {lists.isSuccess && items.length === 0 ? <p className="text-sm text-muted">{t("lists.archived.empty")}</p> : null}
      {restore.isError ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(restore.error, t)}
        </p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {items.map((list) => (
          <li key={list.id} className="flex items-center gap-3 rounded-card border border-border bg-surface px-3 py-2" data-list={list.name}>
            <Icon name={list.icon ?? capabilitiesOf(list.type).icon} size={20} className="shrink-0 text-muted" />
            <Link to="/h/$householdId/lists/$listId" params={{ householdId: household.id, listId: list.id }} className="min-w-0 flex-1 truncate hover:underline">
              {list.name}
            </Link>
            {canRestore ? (
              <Button variant="secondary" disabled={restore.isPending} onClick={() => restore.mutate({ householdId: household.id, listId: list.id })}>
                {t("lists.archived.restore")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
