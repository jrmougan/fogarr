import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { Pet } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { DueStatusBadge, useDueText } from "./due";
import { PetPhoto, usePetAge } from "./page";
import { Badge, isCurrentPet, useEnumLabel } from "./shared";

/** Tarjeta de una mascota: foto, edad y lo que tiene vencido o cerca. */
export function PetCard({ household, pet }: { household: HouseholdView; pet: Pet }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const age = usePetAge(household.timezone)(pet);
  const dueText = useDueText(household);
  return (
    <li className="flex items-start gap-3 rounded-card border border-border bg-surface p-3" data-testid="pet-card" data-pet={pet.name}>
      <PetPhoto householdId={household.id} pet={pet} />
      <div className="min-w-0 flex-1">
        <Link to="/h/$householdId/pets/$petId" params={{ householdId: household.id, petId: pet.id }} className="inline-flex min-h-11 items-center font-semibold break-words hover:underline">
          {pet.name}
        </Link>
        <p className="text-sm break-words text-muted">{[pet.breed ?? pet.speciesName, age].filter(Boolean).join(" · ")}</p>
        {isCurrentPet(pet) && pet.nextCare ? (
          <p className="text-sm break-words" data-testid="pet-next">
            {pet.nextCare.title}: {dueText(pet.nextCare)}
          </p>
        ) : null}
        <p className="mt-1 flex flex-wrap gap-2">
          {pet.status === "ACTIVE" ? null : <Badge tone={pet.status === "LOST" ? "danger" : "muted"}>{label("petStatus", pet.status)}</Badge>}
          {isCurrentPet(pet) && pet.overdueCount > 0 ? <DueStatusBadge status="OVERDUE" count={pet.overdueCount} /> : null}
          {isCurrentPet(pet) && pet.overdueCount === 0 && pet.nextCare?.status === "DUE_SOON" ? <DueStatusBadge status="DUE_SOON" /> : null}
          {isCurrentPet(pet) && pet.missingIdentification ? <Badge>{t("pets.list.missingIdentification")}</Badge> : null}
        </p>
      </div>
    </li>
  );
}
