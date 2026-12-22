import { Link } from "@tanstack/react-router";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { formatPlainDate, toPlainDate, toPlainTime } from "@fogarr/core/lib/dates";
import { formatMoney } from "@fogarr/core/lib/money";
import { formatWeight } from "@fogarr/module-pets/client/number-text";
import { usePetsSettings } from "@fogarr/module-pets/client/use-settings";
import { PETS_DEFAULT_SETTINGS } from "@fogarr/module-pets/domain/settings";
import type { ContactRef } from "@fogarr/module-pets/domain/types";
import { errorStatus, errorText } from "@/core/api";
import { formatReminderDay, telHref } from "@/core/components";
import { can, toHouseholdView, type HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";

export const linkClass = "text-primary hover:underline";
/** Enlace suelto de una línea, con su objetivo táctil de 44 px. */
export const actionLinkClass = "inline-flex min-h-11 items-center self-start text-sm text-primary hover:underline";
export const backClass = "inline-flex min-h-11 items-center self-start text-sm text-muted hover:underline";

/** ¿Se ofrece esa escritura? Solo oculta controles: decide el servidor. */
export const mayDo = (household: HouseholdView, permission: string): boolean => household.status !== "ARCHIVED" && can(household, permission);
/** ¿Sigue en casa? Perdida, también: se sigue buscando y se la sigue cuidando. */
export const isCurrentPet = (pet: { status: string }): boolean => pet.status !== "DECEASED" && pet.status !== "REHOMED";
/** Lo mismo, sobre una mascota: si ya no está, sus cuidados solo se consultan. */
export const mayWrite = (household: HouseholdView, pet: { status: string }, permission: string): boolean => isCurrentPet(pet) && mayDo(household, permission);

/** El hogar, para lo que solo recibe su id (los widgets); `null` mientras se lee. */
export function useHouseholdView(householdId: string): HouseholdView | null {
  const household = useHousehold(householdId);
  return household.data ? toHouseholdView(household.data) : null;
}

/** Ajustes del módulo; mientras se leen, los de por defecto. */
export function usePetsConfig(householdId: string) {
  const query = usePetsSettings(householdId);
  return { settings: query.data ?? PETS_DEFAULT_SETTINGS, ready: query.isSuccess };
}

/** Cómo se enseñan fechas, horas, pesos e importes: en la zona y la unidad de peso DEL HOGAR. */
export function useFormat(household: Pick<HouseholdView, "id" | "timezone">) {
  const locale = useLocale();
  const { weightUnit } = usePetsConfig(household.id).settings;
  const { timezone } = household;
  const day = (plainDate: string) => formatReminderDay(plainDate, locale);
  const time = (instant: string) => toPlainTime(new Date(instant), timezone);
  return {
    locale,
    weightUnit,
    /** Separador decimal del idioma: los campos de importe y de peso se rellenan con él. */
    decimal: new Intl.NumberFormat(locale).format(1.1).replace(/\d/g, "") || ",",
    money: (cents: number, currency: string) => formatMoney(cents, currency, locale),
    weight: (grams: number, options?: { signed?: boolean }) => formatWeight(grams, weightUnit, locale, options),
    date: (plainDate: string) => formatPlainDate(plainDate, locale),
    /** Con el día de la semana: «mié, 3 mar 2027». */
    day,
    /** Hora de un instante: «20:10». */
    time,
    /** Día y hora de un instante: «mié, 3 mar 2027, 20:10». */
    dateTime: (instant: string) => `${day(toPlainDate(new Date(instant), timezone))}, ${time(instant)}`,
  };
}

/** Moneda del hogar; vacía mientras no se sabe. */
export const useCurrency = (householdId: string): string => useHousehold(householdId).data?.currency ?? "";

/** Nombre de un miembro, también de los que ya no están. */
export function useMemberName(householdId: string): (memberId: string) => string {
  const t = useTranslations();
  const members = useMembers(householdId, { includeInactive: true });
  return (memberId) => members.data?.items.find((member) => member.id === memberId)?.displayName ?? (members.isSuccess ? t("core.reminders.formerMember") : "…");
}

/** Etiqueta de un valor de un enumerado (`pets.<zone>.<value>`); uno que esta web no conoce es «Otro». */
export function useEnumLabel(): (zone: string, value: string) => string {
  const t = useTranslations();
  return (zone, value) => (t.has(`pets.${zone}.${value}`) ? t(`pets.${zone}.${value}`) : t("pets.common.other"));
}

/** Texto de un error de la API. */
export function useErrorText(): (error: unknown) => string {
  const t = useTranslations();
  return (error) => errorText(error) ?? t("core.server.unreachable");
}

export function ErrorNote({ error }: { error: unknown }) {
  const text = useErrorText();
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-danger" data-testid="pets-error">
      {text(error)}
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
        <p className="text-sm" data-testid="pets-missing">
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
      {isEmpty ? (query.isError ? null : empty) : children}
      {query.hasNextPage ? (
        <Button variant="secondary" className="self-center" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
          {t("pets.common.more")}
        </Button>
      ) : null}
    </>
  );
}

/** Una fila de una ficha (dentro de un `<dl>`); sin valor no se pinta. */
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

/** El contacto enlazado: su ficha en la agenda y el botón de llamar. */
export function ContactLine({ household, contact }: { household: HouseholdView; contact: ContactRef }) {
  const t = useTranslations();
  const phone = contact.phone ?? contact.phoneAlt ?? contact.emergencyPhone;
  return (
    <span className="flex flex-wrap items-center gap-x-3">
      <Link to="/h/$householdId/contacts/$contactId" params={{ householdId: household.id, contactId: contact.id }} className={`inline-flex min-h-11 items-center ${linkClass}`}>
        {contact.name}
      </Link>
      {phone ? (
        <a href={telHref(phone)} className={`inline-flex min-h-11 items-center ${linkClass}`} aria-label={t("pets.common.callTo", { name: contact.name, phone })} data-testid="contact-call">
          {t("pets.common.call", { phone })}
        </a>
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
