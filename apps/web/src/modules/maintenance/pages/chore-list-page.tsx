import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useChores } from "@fogarr/module-maintenance/client/use-chores";
import type { Chore } from "@fogarr/module-maintenance/contract";
import { ReminderRow, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Icon } from "@/ui";
import { TabbedPage } from "../components/page";
import { EmptyState, Loaded, mayDo, useFormat, useMemberName } from "../components/shared";
import { useChoreActions } from "../components/use-chore-actions";

/** Cuándo y quién la hizo por última vez (RF-MAN-63 c). */
export function LastDone({ chore, memberName }: { chore: Chore; memberName(memberId: string): string }) {
  const t = useTranslations();
  const { date } = useFormat();
  if (!chore.lastCompletedOn) return null;
  const day = date(chore.lastCompletedOn);
  return <p className="px-3 text-sm text-muted">{chore.lastCompletedByMemberId ? t("maintenance.chores.lastDoneBy", { name: memberName(chore.lastCompletedByMemberId), date: day }) : t("maintenance.chores.lastDone", { date: day })}</p>;
}

/** Tareas del hogar (`/chores`, RF-MAN-61 a 64): a quién le toca, marcar y omitir. */
export function ChoreListPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const memberName = useMemberName(household.id);
  const chores = useChores(household.id);
  const actions = useChoreActions(household);
  const create = mayDo(household, "maintenance.chore.manage") ? (
    <Button asChild>
      <Link to="/h/$householdId/maintenance/chores/new" params={{ householdId: household.id }} data-testid="chore-new">
        <Icon name="Plus" />
        {t("maintenance.chores.new")}
      </Link>
    </Button>
  ) : null;
  return (
    <TabbedPage household={household} title={t("maintenance.nav.chores")} action={create} testId="chores-page">
      {actions.run.feedback}
      <Loaded query={chores}>
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState text={t("maintenance.chores.empty")} testId="chores-empty" />
          ) : (
            <div className="flex flex-col gap-3">
              {items.map((chore) => (
                // Una lista por tarea: la fila del núcleo es un `<li>` y debajo va la última vez.
                <div key={chore.id} className="flex flex-col gap-1" data-chore={chore.reminder.title}>
                  <ul>
                    <ReminderRow reminder={chore.reminder} household={household} today={today} memberName={memberName} actions={actions} />
                  </ul>
                  <LastDone chore={chore} memberName={memberName} />
                </div>
              ))}
            </div>
          )
        }
      </Loaded>
    </TabbedPage>
  );
}
