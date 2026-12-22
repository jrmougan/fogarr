import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { useMembers } from "@fogarr/core/client";
import { careWeek, mondayOf } from "@fogarr/module-pets/client/care-week";
import type { CareTask } from "@fogarr/module-pets/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { linkClass, useFormat, useMemberName } from "./shared";

/** Vista semanal del reparto (RF-MAS-101): por miembro y, dentro, día a día. */
export function CareWeek({ household, tasks }: { household: HouseholdView; tasks: readonly CareTask[] }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { day } = useFormat(household);
  const memberName = useMemberName(household.id);
  const members = useMembers(household.id, { includeInactive: true });
  const [shift, setShift] = useState(0);
  const monday: PlainDate = addToPlainDate(mondayOf(today), { days: shift * 7 });
  const rows = careWeek(tasks, monday, members.data?.items.map((member) => member.id) ?? []);
  return (
    <section className="flex flex-col gap-3" aria-label={t("pets.care.weekTitle")} data-testid="care-week">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("pets.care.weekTitle")}</h2>
        <div className="flex gap-1">
          <Button variant="ghost" aria-label={t("pets.care.previousWeek")} onClick={() => setShift(shift - 1)}>
            <Icon name="ChevronLeft" />
          </Button>
          {shift === 0 ? null : (
            <Button variant="ghost" onClick={() => setShift(0)}>
              {t("pets.care.thisWeek")}
            </Button>
          )}
          <Button variant="ghost" aria-label={t("pets.care.nextWeek")} onClick={() => setShift(shift + 1)}>
            <Icon name="ChevronRight" />
          </Button>
        </div>
      </header>
      <p className="text-sm text-muted" aria-live="polite">
        {t("pets.care.weekOf", { from: day(monday), to: day(addToPlainDate(monday, { days: 6 })) })}
      </p>
      {rows.length === 0 ? <p className="text-sm text-muted">{t("pets.care.weekEmpty")}</p> : null}
      {rows.map(({ memberId, days }) => {
        const name = memberId === null ? t("pets.careAssignment.ANYONE") : memberName(memberId);
        return (
          <Card key={memberId ?? "anyone"} title={name}>
            <dl className="flex flex-col gap-2" data-testid="care-week-member" data-member={name}>
              {days
                .filter(({ entries }) => entries.length > 0)
                .map(({ date, entries }) => (
                  <div key={date} className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
                    <dt className={date === today ? "text-sm font-semibold sm:w-44 sm:shrink-0" : "text-sm text-muted sm:w-44 sm:shrink-0"}>{date === today ? t("pets.care.todayIs", { date: day(date) }) : day(date)}</dt>
                    <dd className="min-w-0 text-sm">
                      <ul>
                        {entries.map(({ task, times }) => (
                          <li key={task.id}>
                            <span className="tabular-nums">{times.join(", ")}</span>{" "}
                            <Link to="/h/$householdId/pets/care/$careTaskId" params={{ householdId: household.id, careTaskId: task.id }} className={linkClass}>
                              {task.title}
                            </Link>
                            {" · "}
                            {task.petName ?? t("pets.care.allPets")}
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                ))}
            </dl>
          </Card>
        );
      })}
    </section>
  );
}
