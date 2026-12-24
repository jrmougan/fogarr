import { Link } from "@tanstack/react-router";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { formatPlainDate } from "@fogarr/core/lib/dates";
import { formatMoney } from "@fogarr/core/lib/money";
import { formatDuration } from "@fogarr/module-maintenance/domain/duration";
import type { ContactRef } from "@fogarr/module-maintenance/domain/types";
import { errorStatus, failureText } from "@/core/api";
import { formatReminderDay, telHref } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";

export const linkClass = "text-primary hover:underline";
/** Enlace suelto de una línea, con su objetivo táctil de 44 px. */
export const actionLinkClass = "inline-flex min-h-11 items-center self-start text-sm text-primary hover:underline";
export const backClass = "inline-flex min-h-11 items-center self-start text-sm text-muted hover:underline";

/** ¿Se ofrece esa escritura? Solo oculta controles: decide el servidor. */
export const mayDo = (household: HouseholdView, permission: string): boolean => household.status !== "ARCHIVED" && can(household, permission);

export function useFormat() {
  const locale = useLocale();
  return {
    locale,
    /** Separador decimal del idioma: los campos de importe se rellenan con él. */
    decimal: new Intl.NumberFormat(locale).format(1.1).replace(/\d/g, "") || ",",
    money: (cents: number, currency: string) => formatMoney(cents, currency, locale),
    date: (plainDate: string) => formatPlainDate(plainDate, locale),
    /** Minutos, legibles: «1 h 30 min». */
    duration: (minutes: number) => formatDuration(minutes, locale),
    /** Con el día de la semana: «mié, 3 mar 2027». */
    day: (plainDate: string) => formatReminderDay(plainDate, locale),
  };
}

/** Nombre de un miembro, también de los que ya no están. */
export function useMemberName(householdId: string): (memberId: string) => string {
  const t = useTranslations();
  const members = useMembers(householdId, { includeInactive: true });
  return (memberId) => members.data?.items.find((member) => member.id === memberId)?.displayName ?? (members.isSuccess ? t("core.reminders.formerMember") : "…");
}

export function ErrorNote({ error }: { error: unknown }) {
  const t = useTranslations();
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-danger" data-testid="maintenance-error">
      {failureText(error, t)}
    </p>
  );
}

/** Espera, «ya no existe» y error con reintento de una consulta; con datos, su contenido. */
export function Loaded<T>({ query, notFound, children }: { query: UseQueryResult<T, Error>; notFound?: string; children(data: T): ReactNode }) {
  const t = useTranslations();
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.isPending) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  if (notFound && errorStatus(query.error) === 404) {
    return (
      <Card>
        <p className="text-sm" data-testid="maintenance-missing">
          {notFound}
        </p>
      </Card>
    );
  }
  return (
    <Card>
      <ErrorNote error={query.error} />
      <Button variant="secondary" className="self-start" onClick={() => void query.refetch()}>
        {t("common.retry")}
      </Button>
    </Card>
  );
}

/** Estados de una lista paginada; `children`, cuando ya hay páginas. */
export function PagedList({
  query,
  isEmpty,
  empty,
  children,
}: {
  query: { isPending: boolean; isError: boolean; error: unknown; hasNextPage: boolean; isFetchingNextPage: boolean; refetch(): unknown; fetchNextPage(): unknown };
  isEmpty: boolean;
  empty: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations();
  if (query.isPending) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  return (
    <>
      {query.isError ? (
        <Card>
          <ErrorNote error={query.error} />
          <Button variant="secondary" className="self-start" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        </Card>
      ) : null}
      {isEmpty && !query.isError ? empty : children}
      {query.hasNextPage ? (
        <Button variant="secondary" className="self-center" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
          {t("maintenance.common.more")}
        </Button>
      ) : null}
    </>
  );
}

/** Una fila de la ficha; sin valor no se pinta. */
export function DataRow({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === "" || children === false) return null;
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
      <dt className="text-sm text-muted sm:w-44 sm:shrink-0">{label}</dt>
      <dd className="min-w-0 text-sm break-words whitespace-pre-line">{children}</dd>
    </div>
  );
}

export function Badge({ children, tone = "muted", ...rest }: { children: ReactNode; tone?: "muted" | "danger" | "primary"; "data-testid"?: string }) {
  const color = tone === "danger" ? "border-danger text-danger" : tone === "primary" ? "border-primary text-primary" : "border-border text-muted";
  return (
    <span className={`inline-block rounded-card border px-2 text-xs ${color}`} {...rest}>
      {children}
    </span>
  );
}

/** El contacto enlazado: su ficha en la agenda, el botón de llamada (RF-MAN-43 b) y lo hecho con él (RF-MAN-44). */
export function ContactLine({ household, contact }: { household: HouseholdView; contact: ContactRef }) {
  const t = useTranslations();
  const params = { householdId: household.id, contactId: contact.id };
  return (
    <span className="flex flex-wrap items-center gap-x-3">
      <Link to="/h/$householdId/contacts/$contactId" params={params} className={linkClass}>
        {contact.name}
      </Link>
      {contact.phone ? (
        <a href={telHref(contact.phone)} className="inline-flex min-h-11 items-center text-primary hover:underline" aria-label={t("maintenance.common.callTo", { name: contact.name })} data-testid="contact-call">
          {t("maintenance.common.call")}
        </a>
      ) : null}
      {can(household, "maintenance.intervention.read") ? (
        <Link to="/h/$householdId/maintenance/contacts/$contactId" params={params} className={actionLinkClass} aria-label={t("maintenance.contactHistory.linkOf", { name: contact.name })} data-testid="contact-history-link">
          {t("maintenance.contactHistory.link")}
        </Link>
      ) : null}
    </span>
  );
}

/** Lista vacía: para qué sirve y qué hacer. */
export function EmptyState({ text, children, testId }: { text: string; children?: ReactNode; testId?: string }) {
  return (
    <Card>
      <p className="text-sm text-muted" data-testid={testId}>
        {text}
      </p>
      {children}
    </Card>
  );
}
