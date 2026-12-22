import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { PetDetail } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { DueStatusBadge } from "./due";
import { PetPhoto, usePetAge } from "./page";
import { actionLinkClass, Badge, ContactLine, isCurrentPet, useEnumLabel, useFormat } from "./shared";

/** Lo que nadie debería pasar por alto: alergias y enfermedades crónicas (RF-MAS-08). */
function HealthAlerts({ pet }: { pet: PetDetail }) {
  const t = useTranslations();
  if (!pet.allergies && !pet.chronicConditions) return null;
  return (
    <section aria-label={t("pets.detail.alerts")} className="flex flex-col gap-2 rounded-card border-2 border-danger bg-surface p-3" data-testid="pet-alerts">
      {pet.allergies ? (
        <p className="text-sm break-words whitespace-pre-line">
          <strong className="text-danger">{t("pets.form.allergies")}:</strong> {pet.allergies}
        </p>
      ) : null}
      {pet.chronicConditions ? (
        <p className="text-sm break-words whitespace-pre-line">
          <strong className="text-danger">{t("pets.form.chronicConditions")}:</strong> {pet.chronicConditions}
        </p>
      ) : null}
    </section>
  );
}

/** Cabecera de la ficha: foto, nombre, edad, peso, alergias, veterinario, pasaporte y cartilla (RF-MAS-61 y 82). */
export function PetHeader({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date, weight } = useFormat(household);
  const age = usePetAge(household.timezone)(pet);
  const documents = [
    { id: pet.passportDocumentId, label: t("pets.document.passport"), testId: "pet-passport" },
    { id: pet.healthBookletDocumentId, label: t("pets.document.healthBooklet"), testId: "pet-booklet" },
  ];
  const current = isCurrentPet(pet);
  return (
    <header className="flex flex-col gap-3" data-testid="pet-header">
      <div className="flex items-start gap-3">
        <PetPhoto householdId={household.id} pet={pet} className="size-20" />
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold break-words">{pet.name}</h1>
          <p className="text-sm break-words text-muted">{[pet.speciesName, pet.breed, age].filter(Boolean).join(" · ")}</p>
          {pet.weightGrams === null ? null : (
            <p className="text-sm tabular-nums" data-testid="pet-weight">
              {pet.weighedOn ? t("pets.detail.weightOn", { weight: weight(pet.weightGrams), date: date(pet.weighedOn) }) : weight(pet.weightGrams)}
            </p>
          )}
          <p className="mt-1 flex flex-wrap gap-2">
            {pet.status === "ACTIVE" ? null : (
              <Badge tone={pet.status === "LOST" ? "danger" : "muted"} data-testid="pet-status">
                {pet.statusDate ? t("pets.detail.statusOn", { status: label("petStatus", pet.status), date: date(pet.statusDate) }) : label("petStatus", pet.status)}
              </Badge>
            )}
            {current && pet.overdueCount > 0 ? <DueStatusBadge status="OVERDUE" count={pet.overdueCount} /> : null}
          </p>
        </div>
      </div>
      <HealthAlerts pet={pet} />
      {pet.primaryVetContact ? (
        <p className="flex flex-wrap items-center gap-x-2 text-sm" data-testid="pet-vet">
          <span className="text-muted">{t("pets.form.primaryVet")}:</span>
          <ContactLine household={household} contact={pet.primaryVetContact} />
        </p>
      ) : null}
      {documents.some((document) => document.id !== null) ? (
        <p className="flex flex-wrap gap-x-4">
          {documents.map((document) =>
            document.id === null ? null : (
              <Link key={document.testId} to="/h/$householdId/documents" params={{ householdId: household.id }} search={{ open: document.id }} className={actionLinkClass} data-testid={document.testId}>
                {document.label}
              </Link>
            ),
          )}
        </p>
      ) : null}
    </header>
  );
}

/** «Falta la identificación»: avisa y no bloquea nada (RF-MAS-04 c). */
export function MissingIdentification({ household, pet, canEdit }: { household: HouseholdView; pet: Pick<PetDetail, "id" | "missingIdentification">; canEdit: boolean }) {
  const t = useTranslations();
  if (!pet.missingIdentification) return null;
  return (
    <section className="flex flex-col gap-1 rounded-card border border-primary bg-surface p-3" data-testid="pet-missing-identification">
      <h2 className="text-sm font-semibold">{t("pets.detail.missingIdentification")}</h2>
      <p className="text-sm text-muted">{t("pets.common.checkRules")}</p>
      {canEdit ? (
        <Link to="/h/$householdId/pets/$petId/edit" params={{ householdId: household.id, petId: pet.id }} className={actionLinkClass}>
          {t("pets.detail.addIdentification")}
        </Link>
      ) : null}
    </section>
  );
}
