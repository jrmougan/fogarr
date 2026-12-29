import { Link, useRouter } from "@tanstack/react-router";
import { useId, useState, type MouseEvent } from "react";
import { useFormatter, useLocale, useTranslations } from "use-intl";
import type { Reminder } from "@fogarr/core/contract";
import { REMINDER_UNITS } from "@fogarr/core/kernel";
import { formatPlainDate, toPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { HouseholdView } from "@/core/household";
import { Button, Icon } from "@/ui";
import { formatReminderDay, formatReminderDue, formatReminderInstant, canMarkDone, isOverdue, isUnconfirmed, turnOf } from "./reminder-view";
import type { ReminderActions } from "./use-reminder-actions";

const KNOWN_UNITS: readonly string[] = REMINDER_UNITS;

/** Título: enlaza a la entidad del módulo que lo creó, sin recargar la página. */
export function ReminderTitle({ reminder }: { reminder: Pick<Reminder, "title" | "path"> }) {
  const router = useRouter();
  const { title, path } = reminder;
  if (!path) return <>{title}</>;
  function open(event: MouseEvent<HTMLAnchorElement>, to: string): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    router.history.push(to);
  }
  return (
    <a href={path} onClick={(event) => open(event, path)} className="hover:underline">
      {title}
    </a>
  );
}

/**
 * Vencimiento en la zona del hogar, con «Vencido» (RF-NUC-85) o «Sin confirmar» (RF-NUC-169 k)
 * escrito, no solo en color.
 */
export function ReminderDueText({ reminder, today, timezone }: { reminder: Reminder; today: PlainDate; timezone: string }) {
  const t = useTranslations();
  const locale = useLocale();
  const unconfirmed = isUnconfirmed(reminder);
  const overdue = reminder.status === "PENDING" && isOverdue(reminder, today);
  return (
    <p className={overdue || unconfirmed ? "text-sm text-danger" : "text-sm text-muted"}>
      {overdue ? <span className="font-semibold">{t("core.reminders.overdue")} · </span> : null}
      {unconfirmed ? (
        <span className="font-semibold" data-testid="reminder-unconfirmed">
          {t("core.reminders.unconfirmed")} ·{" "}
        </span>
      ) : null}
      <time dateTime={reminder.dueAt ?? reminder.dueOn}>{formatReminderDue(reminder, locale, timezone)}</time>
    </p>
  );
}

/** «Pospuesto hasta: …», solo si lo está. */
export function ReminderSnoozedText({ reminder, timezone }: { reminder: Reminder; timezone: string }) {
  const t = useTranslations();
  const locale = useLocale();
  if (!reminder.snoozedUntil) return null;
  return (
    <p className="text-sm text-muted" data-testid="reminder-snoozed">
      {t("core.reminders.snoozedUntil", { date: formatReminderInstant(reminder.snoozedUntil, locale, timezone) })}
    </p>
  );
}

/** «Cada 3 meses, desde que se hace, hasta el 1 dic 2027». */
function useRuleText(): (recurrence: NonNullable<Reminder["recurrence"]>) => string {
  const t = useTranslations();
  const locale = useLocale();
  return ({ unit, every, anchor, until }) =>
    [
      KNOWN_UNITS.includes(unit) ? t(`core.reminders.rule.${unit}`, { every }) : t("core.reminders.rule.unknown"),
      ...(anchor === "COMPLETION" ? [t("core.reminders.rule.fromCompletion")] : []),
      ...(until ? [t("core.reminders.rule.until", { date: formatPlainDate(until, locale) })] : []),
    ].join(", ");
}

/** «Le toca a Ana · después, Bea» (RF-NUC-168) o, sin turno, «Asignado a …» / «De todos». */
export function useAssigneeText(): (reminder: Reminder, memberName: (memberId: string) => string) => string {
  const t = useTranslations();
  const format = useFormatter();
  return (reminder, memberName) => {
    const turn = turnOf(reminder);
    if (turn) {
      if (turn.current === null) return t("core.reminders.turn.nobody");
      return turn.next === null ? t("core.reminders.turn.current", { name: memberName(turn.current) }) : t("core.reminders.turn.withNext", { name: memberName(turn.current), next: memberName(turn.next) });
    }
    const { assigneeMemberIds } = reminder;
    return assigneeMemberIds.length > 0 ? t("core.reminders.assignedTo", { names: format.list(assigneeMemberIds.map(memberName)) }) : t("core.reminders.everyone");
  };
}

/**
 * Fila de la lista: pendiente, con sus acciones; sin confirmar (RF-NUC-169 j), con «Hecho» y
 * «Omitir» pero sin «Posponer»; o cerrada, con quién y cuándo.
 */
export function ReminderRow({
  reminder,
  household,
  today,
  memberName,
  actions,
}: {
  reminder: Reminder;
  household: HouseholdView;
  today: PlainDate;
  memberName(memberId: string): string;
  /** Sin acciones (historial, o sin permisos) no se pinta ningún botón de marcar. */
  actions: { run: ReminderActions; canComplete: boolean; writable: boolean };
}) {
  const t = useTranslations();
  const locale = useLocale();
  const ruleText = useRuleText();
  const assigneeText = useAssigneeText();
  const moreId = useId();
  const [moreOpen, setMoreOpen] = useState(false);
  const { title, recurrence, completedByMemberId } = reminder;
  const { run } = actions;
  const pending = reminder.status === "PENDING";
  const unconfirmed = isUnconfirmed(reminder);
  // `canComplete` del servidor (rutinas de módulos, RF-NUC-169 i): sin él, como siempre.
  const markable = actions.writable && actions.canComplete && reminder.canComplete !== false;
  const completes = markable && pending;
  const confirms = markable && unconfirmed;
  // Un servidor anterior no lo dice: entonces se podía omitir todo.
  const skips = completes && reminder.canSkip !== false;
  const edits = actions.writable && reminder.canUpdate;
  const removes = actions.writable && reminder.canDelete;

  const closedDay = reminder.completedOn ?? (reminder.completedAt ? toPlainDate(new Date(reminder.completedAt), household.timezone) : null);
  const closedKey = reminder.status === "SKIPPED" ? "skipped" : "done";

  return (
    <li className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3" data-reminder={title} data-status={reminder.status} data-testid="reminder-item">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium break-words">
          <ReminderTitle reminder={reminder} />
        </p>
        <ReminderDueText reminder={reminder} today={today} timezone={household.timezone} />
        {!pending && !unconfirmed && closedDay ? (
          <p className="text-sm text-muted" data-testid="reminder-closed">
            {completedByMemberId
              ? t(`core.reminders.closed.${closedKey}By`, { name: memberName(completedByMemberId), date: formatReminderDay(closedDay, locale) })
              : t(`core.reminders.closed.${closedKey}`, { date: formatReminderDay(closedDay, locale) })}
          </p>
        ) : null}
        <ReminderSnoozedText reminder={reminder} timezone={household.timezone} />
        <p className="text-sm text-muted">
          {[...(recurrence ? [ruleText(recurrence)] : []), assigneeText(reminder, memberName)].join(" · ")}
        </p>
        {reminder.notes ? <p className="text-sm break-words whitespace-pre-line">{reminder.notes}</p> : null}
      </div>
      {confirms ? (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => run.complete(reminder)} disabled={run.busy} aria-label={t("core.reminders.action.doneOf", { title })} data-testid="reminder-done">
            <Icon name="Check" />
            {t("core.reminders.action.done")}
          </Button>
          <Button variant="secondary" onClick={() => run.skip(reminder)} disabled={run.busy} aria-label={t("core.reminders.action.skipOf", { title })} data-testid="reminder-skip">
            {t("core.reminders.action.skip")}
          </Button>
        </div>
      ) : null}
      {!unconfirmed && (completes || edits || removes) ? (
        <>
          <div className="flex flex-wrap gap-2">
            {completes ? (
              <>
                {canMarkDone(reminder) ? (
                  <Button onClick={() => run.complete(reminder)} disabled={run.busy} aria-label={t("core.reminders.action.doneOf", { title })} data-testid="reminder-done">
                    <Icon name="Check" />
                    {t("core.reminders.action.done")}
                  </Button>
                ) : null}
                <Button variant="secondary" onClick={() => run.openDialog("snooze", reminder)} disabled={run.busy} aria-label={t("core.reminders.action.snoozeOf", { title })} data-testid="reminder-snooze">
                  {t("core.reminders.action.snooze")}
                </Button>
              </>
            ) : null}
            <Button
              variant="ghost"
              onClick={() => setMoreOpen((open) => !open)}
              aria-expanded={moreOpen}
              aria-controls={moreId}
              aria-label={t("core.reminders.action.moreOf", { title })}
              title={t("core.reminders.action.more")}
              data-testid="reminder-more"
            >
              <Icon name="Ellipsis" />
            </Button>
          </div>
          <div id={moreId} hidden={!moreOpen}>
            {moreOpen ? (
              <div className="flex flex-wrap gap-2">
                {completes ? (
                  <>
                    {/* El formulario ya pide el día. */}
                    {reminder.completionForm ? null : (
                      <Button variant="secondary" onClick={() => run.openDialog("doneOther", reminder)} disabled={run.busy} aria-label={t("core.reminders.action.doneOtherOf", { title })} data-testid="reminder-done-other">
                        {t("core.reminders.action.doneOther")}
                      </Button>
                    )}
                    {skips ? (
                      <Button variant="secondary" onClick={() => run.skip(reminder)} disabled={run.busy} aria-label={t("core.reminders.action.skipOf", { title })} data-testid="reminder-skip">
                        {t("core.reminders.action.skip")}
                      </Button>
                    ) : null}
                  </>
                ) : null}
                {edits ? (
                  <Button variant="secondary" asChild>
                    <Link
                      to="/h/$householdId/reminders/$reminderId/edit"
                      params={{ householdId: household.id, reminderId: reminder.id }}
                      aria-label={t("core.reminders.action.editOf", { title })}
                      data-testid="reminder-edit"
                    >
                      <Icon name="Pencil" />
                      {t("core.reminders.action.edit")}
                    </Link>
                  </Button>
                ) : null}
                {removes ? (
                  <Button variant="secondary" onClick={() => run.openDialog("remove", reminder)} disabled={run.busy} aria-label={t("core.reminders.action.removeOf", { title })} data-testid="reminder-remove">
                    <Icon name="Trash2" />
                    {t("core.reminders.action.remove")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </li>
  );
}
