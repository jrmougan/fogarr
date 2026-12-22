import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { createId } from "@fogarr/core/lib/ids";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { useCreateReading, useOdometerReadings, useRemoveReading, useReplaceOdometer, useUpdateReading } from "@fogarr/module-vehicles/client/use-odometer";
import { useVehicle } from "@fogarr/module-vehicles/client/use-vehicles";
import type { OdometerReading, VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { InternalLink, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, TextField } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { DateField, FormActions, OdometerField, Section } from "../components/fields";
import { LineChart } from "../components/line-chart";
import { parseKm } from "../components/numbers";
import { VehiclesPage } from "../components/page";
import { EmptyState, linkClass, Loaded, mayWrite, PagedList, useEnumLabel, useFormat } from "../components/shared";

interface ReadingValues {
  odometerKm: number;
  readingDate: string;
  note: string | null;
  previousFinalKm: number | undefined;
}

/** Kilómetros, fecha y nota; con `replacement`, además lo último que marcó el cuentakilómetros anterior. */
function ReadingForm({
  household,
  vehicle,
  reading,
  replacement = false,
  focusOnOpen = false,
  pending,
  error,
  label,
  onSubmit,
  onCancel,
}: {
  household: HouseholdView;
  vehicle: VehicleDetail;
  reading?: OdometerReading;
  replacement?: boolean;
  focusOnOpen?: boolean;
  pending: boolean;
  error: unknown;
  label?: string;
  onSubmit(values: ReadingValues): void;
  onCancel?: () => void;
}) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const [odometer, setOdometer] = useState(reading ? String(reading.odometerKm) : "");
  const [previous, setPrevious] = useState(reading?.previousFinalKm == null ? "" : String(reading.previousFinalKm));
  const [date, setDate] = useState<string>(reading?.readingDate ?? today);
  const [note, setNote] = useState(reading?.note ?? "");
  const [tried, setTried] = useState(false);
  const odometerKm = parseKm(odometer);
  const previousFinalKm = replacement ? parseKm(previous) : undefined;
  const problem = odometerKm === null || previousFinalKm === null ? t("vehicles.common.invalidKm") : !isPlainDate(date) || date > today ? t("vehicles.common.invalidDate") : null;
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setTried(true);
    if (pending || problem || odometerKm === null || previousFinalKm === null) return;
    onSubmit({ odometerKm, readingDate: date, note: note.trim() || null, previousFinalKm });
  }
  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid={replacement ? "replacement-form" : "reading-form"}>
      {replacement ? <OdometerField label={t("vehicles.odometer.previousFinal")} vehicle={reading ? undefined : vehicle} value={previous} onChange={setPrevious} required /> : null}
      <OdometerField label={t(replacement ? "vehicles.odometer.newStart" : "vehicles.common.km")} vehicle={reading || replacement ? undefined : vehicle} value={odometer} onChange={setOdometer} required focusOnOpen={focusOnOpen} />
      <DateField label={t("vehicles.common.date")} value={date} max={today} onChange={setDate} required />
      <TextField label={t("vehicles.odometer.note")} value={note} maxLength={200} onChange={(event) => setNote(event.target.value)} />
      <FormActions problem={tried ? problem : null} error={error} pending={pending} {...(label ? { label } : {})} {...(onCancel ? { onCancel } : {})} />
    </form>
  );
}

function NewReading({ household, vehicle, adding }: { household: HouseholdView; vehicle: VehicleDetail; adding: boolean }) {
  const t = useTranslations();
  const create = useCreateReading();
  // El mismo identificador hasta que se guarda: reintentar no duplica la lectura.
  const [id, setId] = useState(createId);
  return (
    <Card title={t("vehicles.odometer.newTitle")}>
      <ReadingForm
        key={id}
        household={household}
        vehicle={vehicle}
        focusOnOpen={adding && !create.isSuccess}
        pending={create.isPending}
        error={create.error}
        onSubmit={({ odometerKm, readingDate, note }) => create.mutate({ householdId: household.id, vehicleId: vehicle.id, id, odometerKm, readingDate, ...(note ? { note } : {}) }, { onSuccess: () => setId(createId()) })}
      />
      <output className="text-sm">{create.isSuccess ? t("vehicles.common.saved") : null}</output>
      {create.data?.warnings.includes("ODOMETER_JUMP") ? <p className="text-sm text-danger">{t("vehicles.warning.ODOMETER_JUMP")}</p> : null}
    </Card>
  );
}

/** Cambio de cuentakilómetros (RF-VEH-50): la cuenta sigue desde lo que marcaba el anterior. */
function Replacement({ household, vehicle }: { household: HouseholdView; vehicle: VehicleDetail }) {
  const t = useTranslations();
  const replace = useReplaceOdometer();
  return (
    <Section title={t("vehicles.odometer.replaceTitle")} testId="odometer-replacement">
      <p className="text-sm text-muted">{t("vehicles.odometer.replaceHint")}</p>
      <ReadingForm
        key={replace.data?.id ?? "new"}
        household={household}
        vehicle={vehicle}
        replacement
        pending={replace.isPending}
        error={replace.error}
        onSubmit={({ odometerKm, readingDate, note, previousFinalKm }) => replace.mutate({ householdId: household.id, vehicleId: vehicle.id, odometerKm, readingDate, previousFinalKm: previousFinalKm ?? 0, ...(note ? { note } : {}) })}
      />
      <output className="text-sm">{replace.isSuccess ? t("vehicles.common.saved") : null}</output>
    </Section>
  );
}

function ReadingRow({ household, vehicle, reading }: { household: HouseholdView; vehicle: VehicleDetail; reading: OdometerReading }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { km, date } = useFormat();
  const update = useUpdateReading();
  const remove = useRemoveReading();
  const [editing, setEditing] = useState(false);
  const target = { householdId: household.id, vehicleId: vehicle.id, readingId: reading.id };
  // Las que salen de otro registro se cambian allí.
  const own = reading.sourcePath === null && household.status !== "ARCHIVED" && vehicle.archivedAt === null;
  const source = label("odometerSource", reading.source);
  return (
    <li className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3" data-testid="reading-row">
      <p className="flex flex-wrap items-baseline justify-between gap-x-3">
        <strong className="tabular-nums">{km(reading.odometerKm)}</strong>
        <span className="text-sm text-muted">{date(reading.readingDate)}</span>
      </p>
      <p className="text-sm break-words text-muted">
        {reading.sourcePath ? (
          <InternalLink href={`/h/${household.id}${reading.sourcePath}`} className={linkClass}>
            {source}
          </InternalLink>
        ) : (
          source
        )}
        {reading.previousFinalKm === null ? "" : ` · ${t("vehicles.odometer.previousMarked", { km: km(reading.previousFinalKm) })}`}
        {reading.totalKm === reading.odometerKm ? "" : ` · ${t("vehicles.odometer.total", { km: km(reading.totalKm) })}`}
        {reading.note ? ` · ${reading.note}` : ""}
      </p>
      {editing ? (
        <ReadingForm
          household={household}
          vehicle={vehicle}
          reading={reading}
          replacement={reading.source === "REPLACEMENT"}
          pending={update.isPending}
          error={update.error}
          onCancel={() => setEditing(false)}
          onSubmit={({ odometerKm, readingDate, note, previousFinalKm }) => update.mutate({ ...target, odometerKm, readingDate, note, ...(previousFinalKm === undefined ? {} : { previousFinalKm }) }, { onSuccess: () => setEditing(false) })}
        />
      ) : own && (reading.canUpdate || reading.canDelete) ? (
        <div className="flex flex-wrap gap-2">
          {reading.canUpdate ? (
            <Button variant="ghost" onClick={() => setEditing(true)} aria-label={t("vehicles.common.editOf", { name: `${km(reading.odometerKm)}, ${date(reading.readingDate)}` })}>
              {t("vehicles.common.edit")}
            </Button>
          ) : null}
          {reading.canDelete ? <RemoveRecord title={t("vehicles.odometer.removeTitle", { km: km(reading.odometerKm) })} pending={remove.isPending} error={remove.error} onRemove={() => remove.mutate(target)} /> : null}
        </div>
      ) : null}
    </li>
  );
}

function Odometer({ household, vehicle, adding }: { household: HouseholdView; vehicle: VehicleDetail; adding: boolean }) {
  const t = useTranslations();
  const { km, date, locale } = useFormat();
  const readings = useOdometerReadings(household.id, vehicle.id);
  const items = (readings.data?.pages ?? []).flatMap((page) => page.items);
  const { usage } = vehicle;
  const form = vehicle.tracksOdometer && mayWrite(household, vehicle, "vehicles.log.create") ? <NewReading household={household} vehicle={vehicle} adding={adding} /> : null;
  return (
    <>
      {adding ? form : null}
      <Card>
        <p className="text-2xl font-bold tabular-nums" data-testid="odometer-current">
          {vehicle.currentOdometerKm === null ? t("vehicles.odometer.none") : km(vehicle.currentOdometerKm)}
        </p>
        {vehicle.currentOdometerDate ? <p className="text-sm text-muted">{date(vehicle.currentOdometerDate)}</p> : null}
        <p className="text-sm" data-testid="odometer-usage">
          {usage ? t(usage.source === "DECLARED" ? "vehicles.odometer.usageDeclared" : "vehicles.odometer.usageMeasured", { km: km(usage.annualKm) }) : t("vehicles.odometer.usageUnknown")}
        </p>
        <LineChart
          points={items.toReversed().map((reading) => ({ id: reading.id, date: reading.readingDate, value: reading.totalKm }))}
          alt={t("vehicles.odometer.chart")}
          formatAxis={(value) => new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value)}
          formatPoint={(point) => `${date(point.date)}: ${km(point.value)}`}
          formatDate={date}
          testId="odometer-chart"
        />
      </Card>
      {adding ? null : form}
      <PagedList query={readings} isEmpty={items.length === 0} empty={<EmptyState text={t("vehicles.odometer.empty")} />}>
        <ul className="flex flex-col gap-2">
          {items.map((reading) => (
            <ReadingRow key={reading.id} household={household} vehicle={vehicle} reading={reading} />
          ))}
        </ul>
      </PagedList>
      {vehicle.tracksOdometer && mayWrite(household, vehicle, "vehicles.log.manage") ? <Replacement household={household} vehicle={vehicle} /> : null}
    </>
  );
}

/** Cuentakilómetros: lecturas, gráfica y uso estimado (RF-VEH-07, 07b y 50). Con `adding`, el formulario va lo primero (07c b). */
export function OdometerPage({ household, vehicleId, adding = false }: { household: HouseholdView; vehicleId: string; adding?: boolean }) {
  const t = useTranslations();
  const vehicle = useVehicle(household.id, vehicleId);
  return (
    <VehiclesPage household={household} title={t("vehicles.odometer.title")} back={{ vehicleId, name: vehicle.data?.name }} testId="odometer-page">
      <Loaded query={vehicle} notFound={t("vehicles.common.missing")}>
        {(data) => <Odometer household={household} vehicle={data} adding={adding} />}
      </Loaded>
    </VehiclesPage>
  );
}
