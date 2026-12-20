import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useMembers, useReminders } from "@fogarr/core/client";
import type { Reminder } from "@fogarr/core/contract";
import { can, type HouseholdView } from "@/core/household";
import { Button, Icon } from "@/ui";
import { ReminderRow } from "./reminder-row";
import { groupReminders } from "./reminder-view";
import { useReminderActions } from "./use-reminder-actions";
import { useToday } from "./use-today";

/** Elegir UNA de varias opciones: botones con `aria-pressed`. */
function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<{ value: T; label: string }>; onChange(value: T): void }) {
  return (
    <fieldset className="flex flex-wrap gap-2">
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <Button key={option.value} variant={option.value === value ? "primary" : "secondary"} aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
          {option.label}
        </Button>
      ))}
    </fieldset>
  );
}

/**
 * Recordatorios del hogar (RF-NUC-82 a RF-NUC-86): los pendientes, agrupados por vencimiento
 * con «hoy» en la zona del hogar, y el historial de hechos y omitidos. Encima de los pendientes,
 * las tomas sin confirmar (RF-NUC-169 k), de la más antigua a la más reciente. Los pendientes
 * incluyen los que no salen en «Próximamente» (`showInCalendar: false`). Con el hogar archivado
 * están en pausa: el servidor no devuelve ninguno y aquí se explica.
 */
export function RemindersPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const [view, setView] = useState<"pending" | "history">("pending");
  const [who, setWho] = useState<"all" | "mine">("all");
  const list = useReminders(household.id, {
    ...(view === "history" ? { status: "CLOSED" as const } : {}),
    ...(who === "mine" ? { assignee: household.member.id } : {}),
  });
  const archived = household.status === "ARCHIVED";
  const unconfirmed = useReminders(household.id, { status: "UNCONFIRMED", ...(who === "mine" ? { assignee: household.member.id } : {}) }, { enabled: view === "pending" && !archived });
  const members = useMembers(household.id, { includeInactive: true });
  const run = useReminderActions(household, () => {
    void list.refetch();
    if (view === "pending" && !archived) void unconfirmed.refetch();
  });

  const today = useToday(household.timezone);
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const unconfirmedItems = view === "pending" && !archived ? (unconfirmed.data?.pages.flatMap((page) => page.items) ?? []) : [];
  const memberName = (memberId: string) =>
    members.data?.items.find((member) => member.id === memberId)?.displayName ?? (members.isSuccess ? t("core.reminders.formerMember") : "…");
  const actions = { run, canComplete: can(household, "core.reminder.complete"), writable: !archived };
  const row = (reminder: Reminder) => <ReminderRow key={reminder.id} reminder={reminder} household={household} today={today} memberName={memberName} actions={actions} />;
  const emptyKey = view === "history" ? "history" : who === "mine" ? "mine" : "pending";

  return (
    <div className="flex max-w-2xl flex-col gap-4" data-testid="reminders">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">{t("core.reminders.title")}</h1>
        {!archived && can(household, "core.reminder.create") ? (
          <Button asChild>
            <Link to="/h/$householdId/reminders/new" params={{ householdId: household.id }} data-testid="reminder-new">
              <Icon name="Plus" />
              {t("core.reminders.new")}
            </Link>
          </Button>
        ) : null}
      </header>
      {archived ? (
        <p className="rounded-card border border-border bg-surface p-4 text-sm" data-testid="reminders-paused">
          {t("core.reminders.archived")}
        </p>
      ) : (
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <Choice
            label={t("core.reminders.view.label")}
            value={view}
            onChange={(next) => setView(next)}
            options={[
              { value: "pending", label: t("core.reminders.view.pending") },
              { value: "history", label: t("core.reminders.view.history") },
            ]}
          />
          <Choice
            label={t("core.reminders.filter.label")}
            value={who}
            onChange={(next) => setWho(next)}
            options={[
              { value: "all", label: t("core.reminders.filter.all") },
              { value: "mine", label: t("core.reminders.filter.mine") },
            ]}
          />
        </div>
      )}
      {run.feedback}
      {list.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {list.isError ? (
        <>
          <p role="alert" className="text-sm text-danger">
            {t("core.reminders.loadError")}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void list.refetch()}>
            {t("common.retry")}
          </Button>
        </>
      ) : null}
      {unconfirmedItems.length > 0 ? (
        <section className="flex flex-col gap-2" data-testid="reminders-unconfirmed">
          <h2 className="text-base font-semibold">{t(unconfirmed.hasNextPage ? "core.reminders.group.unconfirmedMore" : "core.reminders.group.unconfirmed", { count: unconfirmedItems.length })}</h2>
          <p className="text-sm text-muted">{t("core.reminders.unconfirmedHint")}</p>
          <ul className="flex flex-col gap-2">{unconfirmedItems.map(row)}</ul>
          {unconfirmed.hasNextPage ? (
            <Button variant="secondary" className="self-center" onClick={() => void unconfirmed.fetchNextPage()} disabled={unconfirmed.isFetchingNextPage} data-testid="reminders-unconfirmed-more">
              {t("core.reminders.loadMore")}
            </Button>
          ) : null}
        </section>
      ) : null}
      {list.isSuccess && items.length === 0 && unconfirmedItems.length === 0 && !archived ? (
        <div className="flex flex-col gap-1 rounded-card border border-border bg-surface p-4" data-testid="reminders-empty">
          <p className="font-medium">{t(`core.reminders.empty.${emptyKey}`)}</p>
          {emptyKey === "pending" ? <p className="text-sm text-muted">{t("core.reminders.empty.pendingHint")}</p> : null}
        </div>
      ) : null}
      {view === "pending"
        ? groupReminders(items, today).map(({ group, items: grouped }) => (
            <section key={group} className="flex flex-col gap-2" data-testid={`reminders-${group}`}>
              <h2 className="text-base font-semibold">{t(`core.reminders.group.${group}`)}</h2>
              <ul className="flex flex-col gap-2">{grouped.map(row)}</ul>
            </section>
          ))
        : null}
      {view === "history" && items.length > 0 ? (
        <ul className="flex flex-col gap-2" data-testid="reminders-history">
          {items.map(row)}
        </ul>
      ) : null}
      {list.hasNextPage ? (
        <Button variant="secondary" className="self-center" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage} data-testid="reminders-load-more">
          {t("core.reminders.loadMore")}
        </Button>
      ) : null}
    </div>
  );
}
