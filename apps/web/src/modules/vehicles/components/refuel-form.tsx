import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { useRefuelForm } from "@fogarr/module-vehicles/client/use-refuel-form";
import { useCreateRefuel, useRefuels, useUpdateRefuel } from "@fogarr/module-vehicles/client/use-refuels";
import type { RefuelDetail, RefuelWritten } from "@fogarr/module-vehicles/contract";
import type { VehiclesSettings } from "@fogarr/module-vehicles/domain/settings";
import { VEHICLE_CHARGE_KINDS, type Vehicle } from "@fogarr/module-vehicles/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, CheckboxField, SelectField, TextField } from "@/ui";
import { RecordCost, useRecordCost } from "./cost";
import { AmountField, DateField, FormActions, OdometerField, Section } from "./fields";
import { PendingFiles } from "./files";
import { useCurrency, useEnumLabel, useFormat } from "./shared";

/** Vehículo, a un toque; con muchos, un desplegable. */
function VehicleChoice({ vehicles, value, onChange }: { vehicles: readonly Vehicle[]; value: string; onChange(vehicleId: string): void }) {
  const t = useTranslations();
  if (vehicles.length < 2) return null;
  if (vehicles.length > 6) return <SelectField label={t("vehicles.entity.vehicle")} value={value} options={vehicles.map((vehicle) => ({ value: vehicle.id, label: vehicle.name }))} onChange={(event) => onChange(event.target.value)} />;
  return (
    <fieldset data-testid="refuel-vehicle">
      <legend className="mb-1 text-sm font-medium">{t("vehicles.entity.vehicle")}</legend>
      <div className="flex flex-wrap gap-2">
        {vehicles.map((vehicle) => (
          <label key={vehicle.id} className="flex min-h-11 cursor-pointer items-center rounded-card border border-border px-3 text-sm has-checked:border-primary has-checked:font-medium has-checked:text-primary has-focus-visible:outline-2 has-focus-visible:outline-primary">
            <input type="radio" name="refuel-vehicle" checked={vehicle.id === value} onChange={() => onChange(vehicle.id)} className="sr-only" />
            {vehicle.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Repostaje o recarga en una sola pantalla (flujo A): kilómetros, cantidad e importe; el tercer valor se calcula. */
export function RefuelForm({
  household,
  vehicle,
  settings,
  vehicles = [],
  refuel,
  onVehicle,
  onCreated,
  onUpdated,
  onCancel,
}: {
  household: HouseholdView;
  vehicle: Vehicle;
  settings: VehiclesSettings;
  /** Entre los que se elige, en un alta. */
  vehicles?: readonly Vehicle[];
  refuel?: RefuelDetail;
  onVehicle?(vehicleId: string): void;
  onCreated?(saved: RefuelWritten): void;
  onUpdated?(): void;
  onCancel(): void;
}) {
  const t = useTranslations();
  const label = useEnumLabel();
  const today = useToday(household.timezone);
  const { decimal, money, quantity, unitPrice } = useFormat();
  const currency = useCurrency(household.id);
  const form = useRefuelForm({ vehicle, settings, today, refuel, decimalSeparator: decimal });
  const cost = useRecordCost({ household, amountText: form.amountText, date: form.draft.refuelDate, cost: refuel?.cost, createByDefault: form.expenseByDefault });
  const previous = useRefuels(household.id, vehicle.id);
  const create = useCreateRefuel();
  const update = useUpdateRefuel();
  const mutation = refuel ? update : create;
  const [receipts, setReceipts] = useState<readonly Attachment[]>([]);
  const [tried, setTried] = useState(false);
  const { draft, set, energyKind, amounts, calculated } = form;
  const stations = [...new Set((previous.data?.pages ?? []).flatMap((page) => page.items).flatMap((item) => (item.station ? [item.station] : [])))];
  const kind = energyKind ?? "";
  const electric = kind === "ELECTRICITY";
  const locked = cost.field.locked !== null;
  const calculatedHint = (field: typeof calculated, text: () => string) => (calculated === field ? { hint: t(form.fromHomePrice ? "vehicles.refuels.fromHomePrice" : "vehicles.refuels.calculated", { value: text() }) } : {});
  const problem = form.problem ? t(`vehicles.refuels.error.${form.problem}`) : cost.problem;
  // Que no cuadren se dice en cuanto pasa; lo demás, al intentar guardar.
  const shown = tried || form.problem === "mismatch" ? problem : null;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setTried(true);
    if (mutation.isPending || problem) return;
    const target = { householdId: household.id, vehicleId: vehicle.id };
    const options = cost.options ? { cost: cost.options } : {};
    if (!refuel) {
      create.mutate({ ...target, ...form.createInput(), ...options, ...(receipts.length > 0 ? { receiptAttachmentIds: receipts.map((file) => file.id) } : {}) }, { onSuccess: (saved) => onCreated?.(saved) });
      return;
    }
    const changes = { ...form.updateInput(), ...options };
    if (Object.keys(changes).length === 0) onUpdated?.();
    else update.mutate({ ...target, refuelId: refuel.id, ...changes }, { onSuccess: () => onUpdated?.() });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="refuel-form">
      <Card>
        <VehicleChoice vehicles={vehicles} value={vehicle.id} onChange={(id) => onVehicle?.(id)} />
        {form.energies.length > 1 || (energyKind && !form.energies.includes(energyKind)) ? (
          <SelectField
            label={t("vehicles.refuels.energy")}
            value={kind}
            options={[...new Set([...form.energies, ...(energyKind ? [energyKind] : [])])].map((value) => ({ value, label: label("energy", value) }))}
            onChange={(event) => set({ energyKind: form.energies.find((value) => value === event.target.value) ?? null })}
          />
        ) : null}
        {vehicle.tracksOdometer ? <OdometerField vehicle={refuel ? undefined : vehicle} value={draft.odometer} onChange={(odometer) => set({ odometer })} focusOnOpen={!refuel} /> : null}
        <TextField
          label={t("vehicles.refuels.quantity", { unit: form.unit ?? "" })}
          value={draft.quantity}
          inputMode="decimal"
          autoComplete="off"
          onChange={(event) => set({ quantity: event.target.value })}
          {...calculatedHint("quantity", () => quantity(amounts.quantityMilli ?? 0, kind))}
        />
        <AmountField
          householdId={household.id}
          label={t("vehicles.refuels.total")}
          value={draft.amount}
          disabled={locked}
          onChange={(amount) => set({ amount })}
          {...(currency ? calculatedHint("amount", () => money(amounts.amountCents ?? 0, currency)) : {})}
        />
        <TextField
          label={t("vehicles.refuels.unitPrice", { unit: form.unit ?? "", currency: currency || "" })}
          value={draft.unitPrice}
          inputMode="decimal"
          autoComplete="off"
          onChange={(event) => set({ unitPrice: event.target.value })}
          {...(currency ? calculatedHint("unitPrice", () => unitPrice(amounts.unitPriceMillis ?? 0, kind, currency)) : {})}
        />
        <CheckboxField label={t(electric ? "vehicles.refuels.fullCharge" : "vehicles.refuels.fullTank")} description={t(electric ? "vehicles.refuels.fullChargeHint" : "vehicles.refuels.fullTankHint")} checked={draft.isFullTank} onChange={(event) => set({ isFullTank: event.target.checked })} />
        {electric ? (
          <SelectField
            label={t("vehicles.refuels.chargeKind")}
            value={form.chargeKind ?? ""}
            options={[{ value: "", label: t("vehicles.common.optional") }, ...VEHICLE_CHARGE_KINDS.map((value) => ({ value, label: t(`vehicles.charge.${value}`) }))]}
            onChange={(event) => set({ chargeKind: VEHICLE_CHARGE_KINDS.find((value) => value === event.target.value) ?? "" })}
          />
        ) : null}
        <DateField label={t("vehicles.common.date")} value={draft.refuelDate} max={today} onChange={(refuelDate) => set({ refuelDate })} required />
      </Card>
      {cost.active || cost.dropsExpense ? (
        <Section title={t(cost.field.offersExpense ? (cost.field.values.addToExpenses ? "vehicles.refuels.costToExpenses" : "vehicles.refuels.costOnly") : "vehicles.refuels.cost")} open={cost.dropsExpense || cost.problem !== null || locked} testId="refuel-cost">
          <RecordCost cost={cost} />
        </Section>
      ) : null}
      {refuel ? null : <PendingFiles household={household} label={t("vehicles.files.addReceipt")} accept="image" camera files={receipts} onChange={setReceipts} />}
      <Section title={t("vehicles.refuels.more")} open={Boolean(refuel)}>
        <CheckboxField label={t("vehicles.refuels.missedPrevious")} description={t("vehicles.refuels.missedPreviousHint")} checked={draft.missedPrevious} onChange={(event) => set({ missedPrevious: event.target.checked })} />
        <TextField label={t("vehicles.refuels.station")} value={draft.station} maxLength={120} list="refuel-stations" onChange={(event) => set({ station: event.target.value })} />
        <datalist id="refuel-stations">
          {stations.map((station) => (
            <option key={station} value={station}>
              {station}
            </option>
          ))}
        </datalist>
        <TextAreaField label={t("vehicles.common.notes")} value={draft.notes} maxLength={2_000} onChange={(event) => set({ notes: event.target.value })} />
      </Section>
      <FormActions problem={shown} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
