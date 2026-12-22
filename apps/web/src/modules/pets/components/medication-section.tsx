import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useMedications } from "@fogarr/module-pets/client/use-medications";
import type { Medication, PetDetail } from "@fogarr/module-pets/domain/types";
import { can, type HouseholdView } from "@/core/household";
import { Button, Icon } from "@/ui";
import { useScheduleText } from "./care-text";
import { Section } from "./fields";
import { Badge, EmptyState, mayWrite, PagedList, useEnumLabel, useFormat } from "./shared";

function MedicationRow({ household, medication }: { household: HouseholdView; medication: Medication }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const schedule = useScheduleText();
  const { dateTime } = useFormat(household);
  return (
    <li className="flex flex-col gap-0.5 rounded-card border border-border bg-surface p-3" data-testid="medication-row" data-medication={medication.name} data-status={medication.status}>
      <Link to="/h/$householdId/pets/medications/$medicationId" params={{ householdId: household.id, medicationId: medication.id }} className="inline-flex min-h-11 items-center text-sm font-medium break-words hover:underline">
        {medication.name}
      </Link>
      <p className="text-sm text-muted">{[medication.dose, schedule(medication)].filter(Boolean).join(" · ")}</p>
      {medication.status === "ACTIVE" && medication.nextDoseAt ? <p className="text-sm">{t("pets.medications.next", { when: dateTime(medication.nextDoseAt) })}</p> : null}
      <p className="flex flex-wrap gap-2">
        <Badge>{label("medicationStatus", medication.status)}</Badge>
        {medication.unconfirmedCount > 0 ? <Badge tone="danger">{t("pets.doses.unconfirmedShort", { count: medication.unconfirmedCount })}</Badge> : null}
      </p>
    </li>
  );
}

const isOpen = (medication: Medication): boolean => medication.status === "ACTIVE" || medication.status === "PAUSED" || medication.unconfirmedCount > 0;

/** Medicación de una mascota: la que está en curso (o tiene tomas sin confirmar) y, plegada, la anterior. */
export function MedicationSection({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const allowed = can(household, "pets.health.read");
  const medications = useMedications(household.id, pet.id, { enabled: allowed });
  if (!allowed) return null;
  const items = medications.data?.pages.flatMap((page) => page.items) ?? [];
  const list = (rows: readonly Medication[]) => (
    <ul className="flex flex-col gap-2">
      {rows.map((medication) => (
        <MedicationRow key={medication.id} household={household} medication={medication} />
      ))}
    </ul>
  );
  const open = items.filter(isOpen);
  const past = items.filter((medication) => !isOpen(medication));
  return (
    <section className="flex flex-col gap-3" data-testid="medication-section">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("pets.medications.title")}</h2>
        {mayWrite(household, pet, "pets.health.create") ? (
          <Button asChild variant="secondary">
            <Link to="/h/$householdId/pets/medications/new" params={{ householdId: household.id }} search={{ pet: pet.id }} data-testid="medication-new">
              <Icon name="Plus" />
              {t("pets.medications.new")}
            </Link>
          </Button>
        ) : null}
      </header>
      <PagedList query={medications} isEmpty={items.length === 0} empty={<EmptyState text={t("pets.medications.empty")} testId="medications-empty" />}>
        {open.length > 0 ? list(open) : <p className="text-sm text-muted">{t("pets.medications.noneOpen")}</p>}
        {past.length > 0 ? <Section title={t("pets.medications.past", { count: past.length })}>{list(past)}</Section> : null}
      </PagedList>
    </section>
  );
}
