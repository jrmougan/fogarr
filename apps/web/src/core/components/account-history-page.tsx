import { Link } from "@tanstack/react-router";
import { useFormatter, useTranslations } from "use-intl";
import { useSecurityEvents } from "@fogarr/core/client";
import { isKnownValue, type SecurityEvent } from "@fogarr/core/contract";
import { SECURITY_EVENT_KINDS } from "@fogarr/core/kernel";
import { ErrorNote, LoadMore, QueryNote } from "./admin-parts";

/** Motivos que se explican; los demás (p. ej. `USER`: lo hiciste a propósito) no añaden nada. */
const REASONS = ["PASSWORD_CHANGED", "PASSWORD_RESET", "MEMBER_LEFT", "HOUSEHOLD_DELETED", "USER_DISABLED", "REUSE_DETECTED", "EXPIRED"] as const;

/** Clave del texto de una clase del historial; una que esta web no conoce tiene el genérico. */
export function historyKindKey(kind: string): string {
  return isKnownValue(SECURITY_EVENT_KINDS, kind) ? `core.account.history.kinds.${kind.replaceAll(".", "_")}` : "core.account.history.unknown";
}

function EventItem({ event }: { event: SecurityEvent }) {
  const t = useTranslations();
  const format = useFormatter();
  const reason = event.reason !== null && isKnownValue(REASONS, event.reason) ? event.reason : null;
  return (
    <li className="flex flex-col rounded-card border border-border p-3" data-kind={event.kind}>
      <span className="font-medium wrap-anywhere">
        {t(historyKindKey(event.kind))}
        {event.subject ? `: ${event.subject}` : ""}
      </span>
      {reason ? <span className="text-sm">{t(`core.account.history.reasons.${reason}`)}</span> : null}
      {event.byAdmin ? <span className="text-sm">{t("core.account.history.byAdmin")}</span> : null}
      <span className="text-sm text-muted">
        <time dateTime={event.createdAt}>{format.dateTime(new Date(event.createdAt), { dateStyle: "medium", timeStyle: "short" })}</time>
        {event.ip ? ` · ${t("core.account.history.ip", { ip: event.ip })}` : ""}
      </span>
    </li>
  );
}

/** Historial de seguridad de la cuenta (RF-NUC-156, `/account/history`). */
export function AccountHistoryPage() {
  const t = useTranslations();
  const query = useSecurityEvents();
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <section className="flex flex-col gap-3" data-testid="account-history">
      <h2 className="text-base font-semibold">{t("core.account.history.title")}</h2>
      <p className="text-sm text-muted">{t("core.account.history.intro")}</p>
      <Link to="/account/security" className="flex min-h-11 items-center self-start text-sm text-primary underline">
        {t("core.account.history.goToSecurity")}
      </Link>
      {query.data ? null : <QueryNote query={query} />}
      {query.data && items.length === 0 ? <p className="text-sm text-muted">{t("core.account.history.empty")}</p> : null}
      <ul className="flex flex-col gap-2" data-testid="account-history-list">
        {items.map((event) => (
          <EventItem key={event.id} event={event} />
        ))}
      </ul>
      {query.data && query.isError ? <ErrorNote error={query.error} /> : null}
      <LoadMore query={query} />
    </section>
  );
}
