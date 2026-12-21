import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { useTasks } from "@fogarr/module-maintenance/client/use-tasks";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, SelectField } from "@/ui";
import { AssetField } from "../components/fields";
import { AddMenu } from "../components/maintenance-tabs";
import { TabbedPage } from "../components/page";
import { PropertySelector, usePropertyScope } from "../components/property-scope";
import { compact, TASK_VIEWS, type TaskSearch } from "./search";
import { EmptyState, PagedList, useMemberName } from "../components/shared";
import { groupTasks } from "../components/task-draft";
import { TaskRow } from "../components/task-row";
import { useTaskActions } from "../components/use-task-actions";

/** Tareas (`/tasks`, RF-MAN-26): pendientes, mías o todas, agrupadas por plazo. */
export function TaskListPage({ household, search, onSearch }: { household: HouseholdView; search: TaskSearch; onSearch(next: TaskSearch): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const memberName = useMemberName(household.id);
  const members = useMembers(household.id);
  const set = (patch: { [K in keyof TaskSearch]?: TaskSearch[K] | undefined }) => onSearch(compact({ ...search, ...patch }));
  const scope = usePropertyScope(household, search.propertyId, (propertyId) => set({ propertyId, roomId: undefined, assetId: undefined }));
  const view = search.view ?? "pending";
  const list = useTasks(household.id, {
    status: view === "all" ? "ALL" : "ACTIVE",
    ...(view === "mine" ? { assigneeMemberId: "me" } : search.memberId ? { assigneeMemberId: search.memberId } : {}),
    ...(scope.propertyId ? { propertyId: scope.propertyId } : {}),
    ...(search.roomId ? { roomId: search.roomId } : {}),
    ...(search.assetId ? { assetId: search.assetId } : {}),
  });
  const run = useTaskActions(household, today);
  const tasks = (list.data?.pages ?? []).flatMap((page) => page.items);
  const filtered = Boolean(search.memberId || search.roomId || search.assetId);
  const rooms = scope.properties.filter((property) => !scope.propertyId || property.id === scope.propertyId).flatMap((property) => property.rooms.map((room) => ({ value: room.id, label: scope.propertyId || !scope.several ? room.name : `${room.name} · ${property.name}` })));

  return (
    <TabbedPage household={household} title={t("maintenance.nav.tasks")} action={<AddMenu household={household} propertyId={scope.propertyId} />} testId="tasks-page">
      <PropertySelector scope={scope} />
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">{t("maintenance.tasks.view.label")}</legend>
        {TASK_VIEWS.map((value) => (
          <Button key={value} variant={view === value ? "primary" : "secondary"} aria-pressed={view === value} onClick={() => set({ view: value === "pending" ? undefined : value })}>
            {t(`maintenance.tasks.view.${value}`)}
          </Button>
        ))}
      </fieldset>
      <details className="rounded-card border border-border px-3" open={filtered || undefined}>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm">{t("maintenance.common.filters")}</summary>
        <div className="grid gap-3 pb-3 sm:grid-cols-3">
          {view === "mine" ? null : (
            <SelectField
              label={t("maintenance.tasks.filterMember")}
              value={search.memberId ?? ""}
              options={[{ value: "", label: t("maintenance.common.anyone") }, ...(members.data?.items ?? []).map((member) => ({ value: member.id, label: member.displayName }))]}
              onChange={(event) => set({ memberId: event.target.value })}
            />
          )}
          <SelectField label={t("maintenance.common.room")} value={search.roomId ?? ""} options={[{ value: "", label: t("maintenance.common.allRooms") }, ...rooms]} onChange={(event) => set({ roomId: event.target.value })} />
          <AssetField householdId={household.id} propertyId={scope.propertyId} value={search.assetId ?? ""} emptyLabel={t("maintenance.common.allAssets")} onChange={(assetId) => set({ assetId })} />
        </div>
      </details>
      {run.feedback}
      <PagedList query={list} isEmpty={tasks.length === 0} empty={<EmptyState text={t(filtered || view !== "pending" ? "maintenance.tasks.noMatch" : "maintenance.tasks.empty")} testId="tasks-empty" />}>
        {groupTasks(tasks, today).map(({ group, items }) => (
          <section key={group} className="flex flex-col gap-2" data-testid={`tasks-${group}`}>
            <h2 className="text-base font-semibold">{t(`maintenance.tasks.group.${group}`)}</h2>
            <ul className="flex flex-col gap-2">
              {items.map((task) => (
                <TaskRow key={task.id} household={household} task={task} today={today} showProperty={scope.several} memberName={memberName} run={run} />
              ))}
            </ul>
          </section>
        ))}
      </PagedList>
    </TabbedPage>
  );
}
