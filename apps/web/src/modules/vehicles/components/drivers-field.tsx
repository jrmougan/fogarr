import { useState } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { setPrimaryDriver, toggleDriver } from "@fogarr/module-vehicles/client/use-vehicle-form";
import type { VehicleDriver } from "@fogarr/module-vehicles/domain/types";
import { CheckboxField, SelectField } from "@/ui";

/** Conductores habituales y cuál es el principal (RF-VEH-32): miembros activos y los ya elegidos. */
export function DriversField({ householdId, value, onChange }: { householdId: string; value: readonly VehicleDriver[]; onChange(drivers: VehicleDriver[]): void }) {
  const t = useTranslations();
  const [initial] = useState(value);
  const members = useMembers(householdId, { includeInactive: true });
  const people = (members.data?.items ?? []).filter((member) => member.status === "ACTIVE" || initial.some((driver) => driver.memberId === member.id));
  const nameOf = (memberId: string) => people.find((member) => member.id === memberId)?.displayName ?? "…";
  return (
    <fieldset className="flex flex-col gap-2" data-testid="vehicle-drivers">
      <legend className="mb-2 text-sm font-medium">{t("vehicles.form.drivers")}</legend>
      <p className="text-sm text-muted">{t("vehicles.form.driversHint")}</p>
      {people.map((member) => (
        <CheckboxField key={member.id} label={member.displayName} checked={value.some((driver) => driver.memberId === member.id)} onChange={(event) => onChange(toggleDriver(value, member.id, event.target.checked))} />
      ))}
      {value.length > 1 ? (
        <SelectField
          label={t("vehicles.form.primaryDriver")}
          value={value.find((driver) => driver.isPrimary)?.memberId ?? ""}
          options={value.map((driver) => ({ value: driver.memberId, label: nameOf(driver.memberId) }))}
          onChange={(event) => onChange(setPrimaryDriver(value, event.target.value))}
        />
      ) : null}
    </fieldset>
  );
}
