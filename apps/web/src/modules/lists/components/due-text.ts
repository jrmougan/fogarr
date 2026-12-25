import { useLocale, useTranslations } from "use-intl";
import { formatPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { dueState } from "@fogarr/module-lists/domain/due-date";

/** «Hoy», «Mañana», «7 ene» o «Vencida: 3 dic»; lo ya hecho no vence. El año, solo si no es el de hoy. */
export function useDueText(today: PlainDate): (item: { dueDate?: string | null | undefined; isChecked: boolean }) => { text: string; isOverdue: boolean } | null {
  const t = useTranslations();
  const locale = useLocale();
  return ({ dueDate, isChecked }) => {
    if (!dueDate) return null;
    const state = dueState(dueDate, today);
    const date = formatPlainDate(dueDate, locale, { day: "numeric", month: "short", ...(dueDate.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }) });
    if (state === "overdue" && !isChecked) return { text: t("lists.due.overdue", { date }), isOverdue: true };
    return { text: state === "today" ? t("lists.due.today") : state === "tomorrow" ? t("lists.due.tomorrow") : date, isOverdue: false };
  };
}
