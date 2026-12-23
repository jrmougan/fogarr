import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { PetDetail } from "@fogarr/module-pets/domain/types";
import { ActivityTimeline } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { DueRow } from "./due";
import { MissingIdentification } from "./pet-header";
import { actionLinkClass, DataRow, isCurrentPet, linkClass, mayDo, mayWrite, useEnumLabel, useFormat, useMemberName } from "./shared";

/** Pestaña «Resumen»: lo que toca, la medicación en curso, el peso y los datos de la ficha. */
export function SummaryTab({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date, weight } = useFormat(household);
  const memberName = useMemberName(household.id);
  const optionalDate = (value: string | null) => (value ? date(value) : null);
  const params = { householdId: household.id, petId: pet.id };
  const canEdit = mayDo(household, "pets.pet.update");
  const identification = [pet.microchipNumber, pet.passportNumber, pet.registryName, pet.registryNumber].some(Boolean);
  return (
    <div className="flex flex-col gap-4" data-testid="summary-tab">
      {isCurrentPet(pet) ? <MissingIdentification household={household} pet={pet} canEdit={canEdit} /> : null}
      {isCurrentPet(pet) ? (
        <Card title={t("pets.due.title")}>
          {pet.upcoming.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {pet.upcoming.map((due) => (
                <DueRow key={due.id} household={household} due={due} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">{t("pets.due.empty")}</p>
          )}
        </Card>
      ) : null}
      {pet.activeMedications.length > 0 ? (
        <Card title={t("pets.detail.activeMedications")}>
          <ul data-testid="summary-medications">
            {pet.activeMedications.map((medication) => (
              <li key={medication.id}>
                <Link to="/h/$householdId/pets/medications/$medicationId" params={{ householdId: household.id, medicationId: medication.id }} className={`inline-flex min-h-11 items-center text-sm ${linkClass}`}>
                  {medication.name}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Card title={t("pets.weights.title")}>
        <p className="text-sm">{pet.weightGrams === null ? t("pets.weights.none") : pet.weighedOn ? t("pets.detail.weightOn", { weight: weight(pet.weightGrams), date: date(pet.weighedOn) }) : weight(pet.weightGrams)}</p>
        <Link to="/h/$householdId/pets/$petId/weights" params={params} className={actionLinkClass} data-testid="summary-weights">
          {t(mayWrite(household, pet, "pets.weight.create") ? "pets.weights.seeAndAdd" : "pets.weights.see")}
        </Link>
      </Card>
      <Card title={t("pets.detail.data")}>
        <dl className="flex flex-col gap-2" data-testid="pet-data">
          <DataRow label={t("pets.form.species")}>{pet.speciesName}</DataRow>
          <DataRow label={t("pets.form.breed")}>{pet.breed}</DataRow>
          <DataRow label={t("pets.form.sex")}>{pet.sex === "UNKNOWN" ? null : label("sex", pet.sex)}</DataRow>
          <DataRow label={t("pets.form.neutered")}>{pet.isNeutered === null ? null : t(`pets.form.neuteredValue.${pet.isNeutered ? "yes" : "no"}`)}</DataRow>
          <DataRow label={t("pets.form.birthDate")}>{pet.birthDate ? (pet.isBirthDateApproximate ? `≈ ${date(pet.birthDate)}` : date(pet.birthDate)) : null}</DataRow>
          <DataRow label={t("pets.form.arrivalDate")}>{optionalDate(pet.arrivalDate)}</DataRow>
          <DataRow label={t("pets.form.description")}>{pet.description}</DataRow>
          <DataRow label={t("pets.form.primaryCarer")}>{pet.primaryCarerMemberId ? memberName(pet.primaryCarerMemberId) : null}</DataRow>
          <DataRow label={t("pets.common.notes")}>{pet.notes}</DataRow>
        </dl>
      </Card>
      {identification ? (
        <Card title={t("pets.form.identification")}>
          <dl className="flex flex-col gap-2" data-testid="pet-identification">
            <DataRow label={t("pets.form.microchipNumber")}>{pet.microchipNumber}</DataRow>
            <DataRow label={t("pets.form.microchipDate")}>{optionalDate(pet.microchipDate)}</DataRow>
            <DataRow label={t("pets.form.microchipLocation")}>{pet.microchipLocation}</DataRow>
            <DataRow label={t("pets.form.passportNumber")}>{pet.passportNumber}</DataRow>
            <DataRow label={t("pets.form.registryName")}>{pet.registryName}</DataRow>
            <DataRow label={t("pets.form.registryNumber")}>{pet.registryNumber}</DataRow>
          </dl>
        </Card>
      ) : null}
      <Link to="/h/$householdId/pets/$petId/care-sheet" params={params} className={actionLinkClass} data-testid="summary-care-sheet">
        {t("pets.print.openCareSheet")}
      </Link>
      {can(household, "pets.health.read") ? (
        <Link to="/h/$householdId/pets/$petId" params={params} search={{ tab: "health" }} className={actionLinkClass}>
          {t("pets.detail.seeHealth")}
        </Link>
      ) : null}
      <ActivityTimeline household={household} entity={{ moduleId: "pets", entityType: "pet", entityId: pet.id }} />
    </div>
  );
}
