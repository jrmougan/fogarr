import { Link } from "@tanstack/react-router";
import { Bird, Cat, Dog, Fish, PawPrint, Rabbit, Rat, Turtle, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { ageParts } from "@fogarr/module-pets/domain/age";
import type { Pet } from "@fogarr/module-pets/domain/types";
import { AttachmentImage, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { cn } from "@/ui";
import { backClass } from "./shared";
import type { PetTab } from "./tabs";

/** A dónde vuelve una pantalla: al inicio del módulo o a la ficha de una mascota (en una de sus pestañas). */
export type PetsBack = "home" | { petId: string; name?: string | undefined; tab?: PetTab };

/** Pantalla del módulo: volver, título y acciones. */
export function PetsPage({ household, title, back, action, testId, children }: { household: HouseholdView; title?: string; back?: PetsBack; action?: ReactNode; testId: string; children: ReactNode }) {
  const t = useTranslations();
  return (
    <div className="flex max-w-3xl flex-col gap-4" data-testid={testId}>
      {back === "home" ? (
        <Link to="/h/$householdId/pets" params={{ householdId: household.id }} className={cn(backClass, "print:hidden")}>
          ← {t("pets.nav.home")}
        </Link>
      ) : back ? (
        <Link to="/h/$householdId/pets/$petId" params={{ householdId: household.id, petId: back.petId }} search={back.tab ? { tab: back.tab } : {}} className={cn(backClass, "print:hidden")}>
          ← {back.name ?? t("pets.entity.pet")}
        </Link>
      ) : null}
      {title || action ? (
        <header className="flex flex-wrap items-start justify-between gap-2">
          {title ? <h1 className="text-xl font-bold break-words">{title}</h1> : <span />}
          {action}
        </header>
      ) : null}
      {children}
    </div>
  );
}

const SPECIES_ICONS: Record<string, LucideIcon> = { dog: Dog, cat: Cat, rabbit: Rabbit, rodent: Rat, bird: Bird, fish: Fish, reptile: Turtle };

/** Foto de la mascota o, si no tiene (o no carga), el icono de su especie. Decorativa: el nombre va al lado. */
export function PetPhoto({ householdId, pet, className }: { householdId: string; pet: Pick<Pet, "speciesKey" | "photoAttachmentId">; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const photo = pet.photoAttachmentId;
  if (photo && failed !== photo) return <AttachmentImage householdId={householdId} attachmentId={photo} alt="" className={cn("size-16 shrink-0", className)} onError={() => setFailed(photo)} />;
  const Species = SPECIES_ICONS[pet.speciesKey] ?? PawPrint;
  return (
    <span className={cn("flex size-16 shrink-0 items-center justify-center rounded-card border border-border bg-background text-muted", className)} data-testid="pet-icon" data-species={pet.speciesKey}>
      <Species aria-hidden="true" />
    </span>
  );
}

/** «3 años y 2 meses» o «≈ 4 años», con el día de hoy en la zona del hogar (RF-MAS-03); `null` sin nacimiento. */
export function usePetAge(timezone: string): (pet: Pick<Pet, "birthDate" | "isBirthDateApproximate" | "status" | "statusDate">) => string | null {
  const t = useTranslations();
  const today = useToday(timezone);
  return ({ birthDate, isBirthDateApproximate, status, statusDate }) => {
    // La edad de una mascota fallecida es la que tenía.
    const until = status === "DECEASED" && statusDate ? statusDate : today;
    if (!birthDate || birthDate > until) return null;
    const { years, months } = ageParts(birthDate, until);
    if (isBirthDateApproximate) return years > 0 ? t("pets.common.age.approxYears", { years }) : t("pets.common.age.approxMonths", { months });
    if (years === 0) return t("pets.common.age.months", { months });
    return months === 0 ? t("pets.common.age.years", { years }) : t("pets.common.age.yearsMonths", { years, months });
  };
}

/** Pantalla que no se puede usar: hogar archivado, mascota que ya no está, o sin permiso para escribir. */
export function ReadOnlyNote() {
  const t = useTranslations();
  return <p className="text-sm text-muted">{t("pets.common.readOnly")}</p>;
}
