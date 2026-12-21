import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Attachment } from "@fogarr/core/contract";
import { inspectionCreateInput, inspectionUpdateInput, useInspectionForm } from "@fogarr/module-vehicles/client/use-inspection-form";
import { useCreateInspection, useUpdateInspection } from "@fogarr/module-vehicles/client/use-inspections";
import type { InspectionDetail } from "@fogarr/module-vehicles/contract";
import { VEHICLE_INSPECTION_RESULTS, type VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { ContactPicker, TextAreaField, useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Card, SelectField, TextField } from "@/ui";
import { RecordCost, useRecordCost } from "./cost";
import { AmountField, DateField, FormActions, OdometerField } from "./fields";
import { PendingFiles } from "./files";
import { useFormat, useVehiclesConfig } from "./shared";

const STATION_KINDS = ["inspectionStation"] as const;

/** Una inspección (flujo D, RF-VEH-21 y RF-VEH-22): propone la fecha según el resultado y el país. */
export function InspectionForm({ household, vehicle, inspection, onSaved, onCancel }: { household: HouseholdView; vehicle: VehicleDetail; inspection?: InspectionDetail; onSaved(saved: InspectionDetail): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { decimal } = useFormat();
  const { settings } = useVehiclesConfig(household.id);
  const create = useCreateInspection();
  const update = useUpdateInspection();
  const mutation = inspection ? update : create;
  const form = useInspectionForm({ today, profile: settings.countryProfile, vehicle, inspection, decimal });
  const { draft } = form;
  const cost = useRecordCost({ household, amountText: draft.amount, date: draft.inspectionDate, cost: inspection?.cost, createByDefault: settings.createExpenseByDefault.inspection });
  const [reports, setReports] = useState<readonly Attachment[]>([]);
  const [shown, setShown] = useState(false);
  const problem = form.problem ? t(`vehicles.inspections.error.${form.problem}`) : cost.problem;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setShown(problem !== null);
    if (problem !== null) return;
    const target = { householdId: household.id, vehicleId: vehicle.id };
    if (!inspection) {
      create.mutate({ ...target, ...inspectionCreateInput(draft, cost.options), ...(reports.length > 0 ? { documentAttachmentIds: reports.map((file) => file.id) } : {}) }, { onSuccess: onSaved });
      return;
    }
    const changes = inspectionUpdateInput(draft, inspection, cost.options);
    if (Object.keys(changes).length === 0) onCancel();
    else update.mutate({ ...target, inspectionId: inspection.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="inspection-form">
      <Card>
        <DateField label={t("vehicles.inspections.field.date")} value={draft.inspectionDate} max={today} required onChange={(inspectionDate) => form.set({ inspectionDate })} />
        <SelectField
          label={t("vehicles.inspections.field.result")}
          value={draft.result}
          options={VEHICLE_INSPECTION_RESULTS.map((value) => ({ value, label: t(`vehicles.inspectionResult.${value}`) }))}
          onChange={(event) => form.set({ result: VEHICLE_INSPECTION_RESULTS.find((value) => value === event.target.value) ?? "FAVORABLE" })}
        />
        {form.isFavorable ? (
          <DateField label={t("vehicles.inspections.field.validUntilDate")} value={draft.validUntilDate} min={draft.inspectionDate} hint={form.isProposed ? t("vehicles.inspections.field.validUntilHint") : undefined} onChange={(validUntilDate) => form.set({ validUntilDate })} />
        ) : (
          <DateField label={t("vehicles.inspections.field.recheckByDate")} value={draft.recheckByDate} min={draft.inspectionDate} hint={form.isProposed ? t("vehicles.inspections.field.recheckHint") : undefined} onChange={(recheckByDate) => form.set({ recheckByDate })} />
        )}
        {draft.result === "NEGATIVE" ? <p className="text-sm text-danger">{t("vehicles.inspections.cannotDrive")}</p> : null}
        {vehicle.tracksOdometer ? <OdometerField vehicle={vehicle} value={draft.odometer} onChange={(odometer) => form.set({ odometer })} /> : null}
        {can(household, "core.contact.read") ? <ContactPicker household={household} value={draft.stationContactId} onChange={(stationContactId) => form.set({ stationContactId })} kinds={STATION_KINDS} label={t("vehicles.inspections.field.station")} /> : null}
      </Card>
      <Card>
        <AmountField householdId={household.id} value={draft.amount} disabled={cost.field.locked !== null} onChange={(amount) => form.set({ amount })} />
        <RecordCost cost={cost} />
      </Card>
      <Card>
        <TextField label={t("vehicles.inspections.field.reportNumber")} value={draft.reportNumber} maxLength={60} autoComplete="off" onChange={(event) => form.set({ reportNumber: event.target.value })} />
        <TextAreaField label={t("vehicles.inspections.field.defects")} value={draft.defects} maxLength={5_000} onChange={(event) => form.set({ defects: event.target.value })} />
        {inspection ? null : <PendingFiles household={household} label={t("vehicles.inspections.addReport")} camera files={reports} onChange={setReports} />}
      </Card>
      <FormActions problem={shown ? problem : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
