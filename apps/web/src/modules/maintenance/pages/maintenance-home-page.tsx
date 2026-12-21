import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useMaintenanceOverview } from "@fogarr/module-maintenance/client/use-overview";
import type { Overview } from "@fogarr/module-maintenance/contract";
import type { TaskSummary } from "@fogarr/module-maintenance/domain/types";
import { ReminderRow, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { ContractRow } from "../components/contract-row";
import { IssueRow } from "../components/issue-row";
import { AddMenu } from "../components/maintenance-tabs";
import { TabbedPage } from "../components/page";
import { PropertySelector, usePropertyScope } from "../components/property-scope";
import type { PropertySearch } from "./search";
import { actionLinkClass, linkClass, Loaded, mayDo, useFormat, useMemberName } from "../components/shared";
import { TaskRow } from "../components/task-row";
import { useChoreActions } from "../components/use-chore-actions";
import { useTaskActions } from "../components/use-task-actions";

/** Un bloque con sus primeras entradas y «Ver todo» (RF-MAN-49 a). */
function Block({ title, total, more, testId, children }: { title: string; total: number; more: ReactNode; testId: string; children: ReactNode }) {
  if (total === 0) return null;
  return (
    <section className="flex flex-col gap-2" data-testid={testId}>
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {more}
      </header>
      {children}
    </section>
  );
}

/** Sin elementos ni tareas: los primeros pasos (apartado 6.2, estados vacíos). */
function FirstSteps({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const params = { householdId: household.id };
  return (
    <Card>
      <h2 className="font-semibold">{t("maintenance.home.startTitle")}</h2>
      <p className="text-sm text-muted">{t("maintenance.home.startBody")}</p>
      <ol className="flex list-decimal flex-col pl-5" data-testid="maintenance-steps">
        {mayDo(household, "maintenance.asset.create") ? (
          <li>
            <Link to="/h/$householdId/maintenance/assets/new" params={params} className={actionLinkClass}>
              {t("maintenance.home.stepAsset")}
            </Link>
          </li>
        ) : null}
        {mayDo(household, "maintenance.task.create") ? (
          <li>
            <Link to="/h/$householdId/maintenance/tasks/new" params={params} className={actionLinkClass}>
              {t("maintenance.home.stepTask")}
            </Link>
          </li>
        ) : null}
        {mayDo(household, "maintenance.chore.manage") ? (
          <li>
            <Link to="/h/$householdId/maintenance/chores/new" params={params} className={actionLinkClass}>
              {t("maintenance.home.stepChore")}
            </Link>
          </li>
        ) : null}
        {mayDo(household, "maintenance.contract.create") ? (
          <li>
            <Link to="/h/$householdId/maintenance/contracts/new" params={params} className={actionLinkClass}>
              {t("maintenance.home.stepContract")}
            </Link>
          </li>
        ) : null}
      </ol>
    </Card>
  );
}

function Blocks({ household, overview, propertyId, several }: { household: HouseholdView; overview: Overview; propertyId: string | undefined; several: boolean }) {
  const t = useTranslations();
  const { date } = useFormat();
  const today = useToday(household.timezone);
  const memberName = useMemberName(household.id);
  const run = useTaskActions(household, today);
  const chores = useChoreActions(household);
  const params = { householdId: household.id };
  const search = propertyId ? { propertyId } : {};
  const { overdueTasks, upcomingTasks, expiringWarranties, openIssues, expiringContracts, counts } = overview;
  const allTasks = (
    <Link to="/h/$householdId/maintenance/tasks" params={params} search={search} className={actionLinkClass}>
      {t("maintenance.home.seeAll")}
    </Link>
  );
  const taskList = (tasks: readonly TaskSummary[]) => (
    <ul className="flex flex-col gap-2">
      {tasks.map((task) => (
        <TaskRow key={task.id} household={household} task={task} today={today} showProperty={several} memberName={memberName} run={run} />
      ))}
    </ul>
  );
  const nothing = overdueTasks.total + upcomingTasks.total + overview.chores.total + expiringWarranties.total + (openIssues?.total ?? 0) + (expiringContracts?.total ?? 0) === 0;
  return (
    <>
      {run.feedback}
      {chores.run.feedback}
      {counts.assets === 0 && counts.tasks === 0 ? <FirstSteps household={household} /> : null}
      {nothing && (counts.assets > 0 || counts.tasks > 0) ? (
        <Card>
          <p className="text-sm" data-testid="maintenance-all-done">
            {t("maintenance.home.allDone")}
          </p>
        </Card>
      ) : null}
      <Block title={t("maintenance.home.overdue", { count: overdueTasks.total })} total={overdueTasks.total} more={allTasks} testId="home-overdue">
        {taskList(overdueTasks.items)}
      </Block>
      {/* `null`: sin permiso para verlas. */}
      {openIssues ? (
        <Block
          title={t("maintenance.home.issues", { count: openIssues.total })}
          total={openIssues.total}
          more={
            <Link to="/h/$householdId/maintenance/issues" params={params} search={search} className={actionLinkClass}>
              {t("maintenance.home.seeAll")}
            </Link>
          }
          testId="home-issues"
        >
          <ul className="flex flex-col gap-2">
            {openIssues.items.map((issue) => (
              <IssueRow key={issue.id} household={household} issue={issue} memberName={memberName} showProperty={several} />
            ))}
          </ul>
        </Block>
      ) : null}
      <Block
        title={t("maintenance.home.chores")}
        total={overview.chores.total}
        more={
          <Link to="/h/$householdId/maintenance/chores" params={params} className={actionLinkClass}>
            {t("maintenance.home.seeAll")}
          </Link>
        }
        testId="home-chores"
      >
        <ul className="flex flex-col gap-2">
          {overview.chores.items.map((chore) => (
            <ReminderRow key={chore.id} reminder={chore.reminder} household={household} today={today} memberName={memberName} actions={chores} />
          ))}
        </ul>
      </Block>
      <Block title={t("maintenance.home.upcoming")} total={upcomingTasks.total} more={allTasks} testId="home-upcoming">
        {taskList(upcomingTasks.items)}
      </Block>
      <Block
        title={t("maintenance.home.warranties")}
        total={expiringWarranties.total}
        more={
          <Link to="/h/$householdId/maintenance/assets" params={params} search={search} className={actionLinkClass}>
            {t("maintenance.home.seeAll")}
          </Link>
        }
        testId="home-warranties"
      >
        <ul className="flex flex-col gap-2">
          {expiringWarranties.items.map((warranty) => (
            <li key={warranty.id} className="flex flex-wrap justify-between gap-2 rounded-card border border-border bg-surface p-3 text-sm">
              <Link to="/h/$householdId/maintenance/assets/$assetId" params={{ ...params, assetId: warranty.assetId }} className={`${linkClass} min-w-0 break-words`}>
                {warranty.assetName}
              </Link>
              <time dateTime={warranty.endDate}>{date(warranty.endDate)}</time>
            </li>
          ))}
        </ul>
      </Block>
      {expiringContracts ? (
        <Block
          title={t("maintenance.home.contracts")}
          total={expiringContracts.total}
          more={
            <Link to="/h/$householdId/maintenance/contracts" params={params} search={search} className={actionLinkClass}>
              {t("maintenance.home.seeAll")}
            </Link>
          }
          testId="home-contracts"
        >
          <ul className="flex flex-col gap-2">
            {expiringContracts.items.map((contract) => (
              <ContractRow key={contract.id} householdId={household.id} contract={contract} today={today} showProperty={several} />
            ))}
          </ul>
        </Block>
      ) : null}
    </>
  );
}

/** Inicio de Mantenimiento (`/maintenance`, RF-MAN-49), de la vivienda elegida. */
export function MaintenanceHomePage({ household, search, onSearch }: { household: HouseholdView; search: PropertySearch; onSearch(next: PropertySearch): void }) {
  const t = useTranslations();
  const scope = usePropertyScope(household, search.propertyId, (propertyId) => onSearch(propertyId ? { propertyId } : {}));
  const overview = useMaintenanceOverview(household.id, scope.propertyId);
  return (
    <TabbedPage household={household} title={t("maintenance.module.name")} action={<AddMenu household={household} propertyId={scope.propertyId} />} testId="maintenance-home">
      <PropertySelector scope={scope} />
      <Loaded query={overview}>{(data) => <Blocks household={household} overview={data} propertyId={scope.propertyId} several={scope.several} />}</Loaded>
    </TabbedPage>
  );
}
