import { useState } from "react";
import { useTranslations } from "use-intl";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { useArchiveVehicle } from "@fogarr/module-vehicles/client/use-vehicles";
import { VEHICLE_ARCHIVE_REASONS, type VehicleArchiveReason, type VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, ConfirmDialog, SelectField } from "@/ui";
import { AmountField, DateField, OdometerField } from "./fields";
import { parseCents, parseKm } from "./numbers";
import { ErrorNote } from "./shared";

/** «Archivar» por venta o baja (RF-VEH-04, flujo G): deja de avisar y queda en solo lectura. */
export function ArchiveSection({ household, vehicle, onArchived }: { household: HouseholdView; vehicle: VehicleDetail; onArchived(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const archive = useArchiveVehicle();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<VehicleArchiveReason>("SOLD");
  const [date, setDate] = useState<string>(today);
  const [price, setPrice] = useState("");
  const [odometer, setOdometer] = useState("");
  const salePriceCents = reason === "SOLD" && price.trim() !== "" ? parseCents(price) : undefined;
  const finalOdometerKm = vehicle.tracksOdometer && odometer.trim() !== "" ? parseKm(odometer) : undefined;
  const invalid = !isPlainDate(date) || salePriceCents === null || finalOdometerKm === null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t("vehicles.form.archiveTitle")}</h2>
      <p className="text-sm text-muted">{t("vehicles.form.archiveHint")}</p>
      <Button variant="secondary" className="self-start" onClick={() => setOpen(true)} data-testid="vehicle-archive">
        {t("vehicles.form.archive")}
      </Button>
      <ConfirmDialog
        open={open}
        title={t("vehicles.form.archiveConfirm", { name: vehicle.name })}
        confirmLabel={t("vehicles.form.archive")}
        cancelLabel={t("common.cancel")}
        pending={archive.isPending}
        confirmDisabled={invalid}
        onCancel={() => {
          setOpen(false);
          archive.reset();
        }}
        onConfirm={() =>
          archive.mutate(
            { householdId: household.id, vehicleId: vehicle.id, reason, disposalDate: date, ...(typeof salePriceCents === "number" ? { salePriceCents } : {}), ...(typeof finalOdometerKm === "number" ? { finalOdometerKm } : {}) },
            { onSuccess: onArchived },
          )
        }
      >
        <SelectField
          label={t("vehicles.form.archiveReason")}
          value={reason}
          options={VEHICLE_ARCHIVE_REASONS.map((value) => ({ value, label: t(`vehicles.archiveReason.${value}`) }))}
          onChange={(event) => setReason(VEHICLE_ARCHIVE_REASONS.find((value) => value === event.target.value) ?? "OTHER")}
        />
        <DateField label={t("vehicles.common.date")} value={date} max={today} onChange={setDate} required {...(isPlainDate(date) ? {} : { hint: t("vehicles.common.invalidDate") })} />
        {reason === "SOLD" ? <AmountField householdId={household.id} label={t("vehicles.form.salePrice")} value={price} onChange={setPrice} /> : null}
        {vehicle.tracksOdometer ? <OdometerField vehicle={vehicle} label={t("vehicles.form.finalOdometer")} value={odometer} onChange={setOdometer} /> : null}
        <ErrorNote error={archive.error} />
      </ConfirmDialog>
    </section>
  );
}
