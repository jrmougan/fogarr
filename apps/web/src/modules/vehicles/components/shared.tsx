import { Link } from "@tanstack/react-router";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { formatPlainDate } from "@fogarr/core/lib/dates";
import { formatMoney } from "@fogarr/core/lib/money";
import { useVehiclesSettings } from "@fogarr/module-vehicles/client/use-settings";
import { countryProfile } from "@fogarr/module-vehicles/domain/country-profiles/index";
import { VEHICLES_DEFAULT_SETTINGS } from "@fogarr/module-vehicles/domain/settings";
import { odometerConflictDataSchema, type ContactRef } from "@fogarr/module-vehicles/domain/types";
import { errorCode, errorStatus, errorText } from "@/core/api";
import { formatReminderDay, telHref } from "@/core/components";
import { can, toHouseholdView, type HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { formatConsumption, formatKm, formatQuantity, formatUnitPrice } from "./numbers";

export const linkClass = "text-primary hover:underline";
/** Enlace suelto de una línea, con su objetivo táctil de 44 px. */
export const actionLinkClass = "inline-flex min-h-11 items-center self-start text-sm text-primary hover:underline";
export const backClass = "inline-flex min-h-11 items-center self-start text-sm text-muted hover:underline";

/** ¿Se ofrece esa escritura? Solo oculta controles: decide el servidor. */
export const mayDo = (household: HouseholdView, permission: string): boolean => household.status !== "ARCHIVED" && can(household, permission);
/** Lo mismo, sobre un vehículo: archivado, solo se consulta. */
export const mayWrite = (household: HouseholdView, vehicle: { archivedAt: string | null }, permission: string): boolean => vehicle.archivedAt === null && mayDo(household, permission);

/** El hogar, para lo que solo recibe su id (pestañas y widgets); `null` mientras se lee. */
export function useHouseholdView(householdId: string): HouseholdView | null {
  const household = useHousehold(householdId);
  return household.data ? toHouseholdView(household.data) : null;
}

/** Ajustes del módulo y lo que depende del país; mientras se leen, los de por defecto. */
export function useVehiclesConfig(householdId: string) {
  const t = useTranslations();
  const query = useVehiclesSettings(householdId);
  const settings = query.data ?? VEHICLES_DEFAULT_SETTINGS;
  const profile = countryProfile(settings.countryProfile);
  return { settings, profile, ready: query.isSuccess, inspectionName: t(`vehicles.profile.${profile.key}.inspectionName`) };
}

export function useFormat() {
  const locale = useLocale();
  return {
    locale,
    /** Separador decimal del idioma: los campos de importe se rellenan con él. */
    decimal: new Intl.NumberFormat(locale).format(1.1).replace(/\d/g, "") || ",",
    money: (cents: number, currency: string) => formatMoney(cents, currency, locale),
    date: (plainDate: string) => formatPlainDate(plainDate, locale),
    /** Con el día de la semana: «mié, 3 mar 2027». */
    day: (plainDate: string) => formatReminderDay(plainDate, locale),
    km: (km: number) => formatKm(km, locale),
    quantity: (quantityMilli: number, energyKind: string) => formatQuantity(quantityMilli, energyKind, locale),
    unitPrice: (millis: number, energyKind: string, currency: string) => formatUnitPrice(millis, energyKind, currency, locale),
    consumption: (milliPer100Km: number, energyKind: string, format: "PER_100_KM" | "KM_PER_UNIT") => formatConsumption(milliPer100Km, energyKind, format, locale),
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

/** Etiqueta de un valor de un enumerado (`vehicles.<zone>.<value>`); uno que esta web no conoce es «Otro». */
export function useEnumLabel(): (zone: string, value: string) => string {
  const t = useTranslations();
  return (zone, value) => (t.has(`vehicles.${zone}.${value}`) ? t(`vehicles.${zone}.${value}`) : t("vehicles.common.other"));
}

/** Texto de un error de la API: el del servidor o, si chocan los kilómetros, con qué lectura (RF-VEH-07 a). */
export function useErrorText(): (error: unknown) => string {
  const t = useTranslations();
  const { date, km } = useFormat();
  return (error) => {
    if (errorCode(error) === "ODOMETER_INCONSISTENT") {
      const conflict = odometerConflictDataSchema.safeParse((error as { data?: unknown }).data);
      if (conflict.success) return t(`vehicles.common.odometerConflict.${conflict.data.relation === "LATER" ? "LATER" : "EARLIER"}`, { date: date(conflict.data.readingDate), km: km(conflict.data.odometerKm) });
    }
    return errorText(error) ?? t("core.server.unreachable");
  };
}

export function ErrorNote({ error }: { error: unknown }) {
  const text = useErrorText();
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-danger" data-testid="vehicles-error">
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
        <p className="text-sm" data-testid="vehicles-missing">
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
          {t("vehicles.common.more")}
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

/** El contacto enlazado: su ficha en la agenda y los botones de llamada (asistencia primero, si se pide). */
export function ContactLine({ household, contact, emergency = false }: { household: HouseholdView; contact: ContactRef; emergency?: boolean }) {
  const t = useTranslations();
  const phone = (emergency ? contact.emergencyPhone : null) ?? contact.phone ?? contact.emergencyPhone;
  return (
    <span className="flex flex-wrap items-center gap-x-3">
      <Link to="/h/$householdId/contacts/$contactId" params={{ householdId: household.id, contactId: contact.id }} className={linkClass}>
        {contact.name}
      </Link>
      {phone ? (
        <a href={telHref(phone)} className="inline-flex min-h-11 items-center text-primary hover:underline" aria-label={t("vehicles.common.callTo", { name: contact.name, phone })} data-testid="contact-call">
          {t("vehicles.common.call", { phone })}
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
