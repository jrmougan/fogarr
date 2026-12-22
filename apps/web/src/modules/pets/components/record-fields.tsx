import { useTranslations } from "use-intl";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { selectablePlans } from "@fogarr/module-pets/client/use-health-record-form";
import type { CarePlan, PetCarePlanKind } from "@fogarr/module-pets/domain/types";
import { ContactPicker } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { SelectField } from "@/ui";
import { useFormat } from "./shared";

const VET_KINDS = ["vetClinic", "vetEmergency"] as const;

export function VetField({ household, value, onChange }: { household: HouseholdView; value: string | null; onChange(contactId: string | null): void }) {
  const t = useTranslations();
  if (!can(household, "core.contact.read")) return null;
  return <ContactPicker household={household} value={value} onChange={onChange} kinds={VET_KINDS} label={t("pets.visits.clinic")} />;
}

/** La pauta que cumple el registro y qué fecha queda después (RF-MAS-31). Sin pautas que encajen, nada. */
export function PlanField({ household, plans, kinds, value, plan, nextDueDate, onChange }: { household: HouseholdView; plans: readonly CarePlan[]; kinds: readonly PetCarePlanKind[]; value: string | null; plan: CarePlan | null; nextDueDate: PlainDate | null; onChange(carePlanId: string | null): void }) {
  const t = useTranslations();
  const { day } = useFormat(household);
  const options = selectablePlans(plans, kinds, value);
  if (options.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <SelectField label={t("pets.carePlans.fulfills")} value={value ?? ""} options={[{ value: "", label: t("pets.carePlans.noPlan") }, ...options.map(({ id, name }) => ({ value: id, label: name }))]} onChange={(event) => onChange(event.target.value || null)} />
      {plan && nextDueDate ? (
        <output className="block text-sm font-medium" data-testid="next-due">
          {t("pets.carePlans.next", { date: day(nextDueDate) })}
        </output>
      ) : null}
    </div>
  );
}
