import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import type { ContactRef, PetDetail } from "@fogarr/module-pets/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button } from "@/ui";
import { PetPhoto, usePetAge } from "./page";
import { DataRow, useEnumLabel, useFormat } from "./shared";

// Piezas de los imprimibles (RF-MAS-23 y RF-MAS-122). En papel mandan los colores claros, también con el
// tema oscuro: el navegador no imprime los fondos y el texto claro no se leería.
const PAPER = "print:text-black print:[--fg-border:#a8a29e] print:[--fg-danger:#000000] print:[--fg-surface:#ffffff] print:[--fg-text-muted:#44403c] print:[--fg-text:#000000]";

/** La hoja: el botón no sale en papel; el título, la mascota y el día, sí. */
export function PrintSheet({ household, pet, title, children }: { household: HouseholdView; pet: PetDetail; title: string; children: ReactNode }) {
  const t = useTranslations();
  const { date } = useFormat(household);
  const today = useToday(household.timezone);
  const age = usePetAge(household.timezone)(pet);
  return (
    <>
      <div className="flex flex-col items-start gap-2 print:hidden">
        <Button onClick={() => window.print()} data-testid="print">
          {t("pets.print.print")}
        </Button>
        <p className="text-sm text-muted">{t("pets.print.hint")}</p>
      </div>
      <article className={`flex flex-col gap-5 text-text ${PAPER}`} data-testid="print-sheet" data-print-sheet="">
        <header className="flex items-start gap-4">
          <PetPhoto householdId={household.id} pet={pet} className="size-24" />
          <div className="min-w-0">
            <h1 className="text-2xl font-bold break-words">{pet.name}</h1>
            <p className="text-sm">{[pet.speciesName, pet.breed, age].filter(Boolean).join(" · ")}</p>
            <p className="text-sm text-muted">{t("pets.print.asOf", { title, date: date(today) })}</p>
          </div>
        </header>
        {children}
      </article>
    </>
  );
}

export function PrintSection({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section className="flex flex-col gap-2 border-t border-border pt-3" data-testid={testId}>
      <h2 className="text-base font-semibold break-after-avoid">{title}</h2>
      {children}
    </section>
  );
}

/** Quién es: lo que identifica a la mascota y lo que nadie debe pasar por alto. */
export function IdentificationSection({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date, weight } = useFormat(household);
  const microchip = [pet.microchipNumber, pet.microchipDate ? date(pet.microchipDate) : null, pet.microchipLocation].filter(Boolean).join(" · ");
  const known = pet.sex !== "UNKNOWN" || pet.isNeutered !== null || pet.weightGrams !== null || [pet.birthDate, pet.description, microchip, pet.passportNumber, pet.registryName, pet.registryNumber].some(Boolean);
  if (!known) return null;
  return (
    <PrintSection title={t("pets.form.identification")} testId="print-identification">
      <dl className="flex flex-col gap-1">
        <DataRow label={t("pets.form.sex")}>{pet.sex === "UNKNOWN" ? null : label("sex", pet.sex)}</DataRow>
        <DataRow label={t("pets.form.neutered")}>{pet.isNeutered === null ? null : t(`pets.form.neuteredValue.${pet.isNeutered ? "yes" : "no"}`)}</DataRow>
        <DataRow label={t("pets.form.birthDate")}>{pet.birthDate ? `${pet.isBirthDateApproximate ? "≈ " : ""}${date(pet.birthDate)}` : null}</DataRow>
        <DataRow label={t("pets.weights.title")}>{pet.weightGrams === null ? null : pet.weighedOn ? t("pets.detail.weightOn", { weight: weight(pet.weightGrams), date: date(pet.weighedOn) }) : weight(pet.weightGrams)}</DataRow>
        <DataRow label={t("pets.form.description")}>{pet.description}</DataRow>
        <DataRow label={t("pets.form.microchipNumber")}>{microchip}</DataRow>
        <DataRow label={t("pets.form.passportNumber")}>{pet.passportNumber}</DataRow>
        <DataRow label={t("pets.form.registryNumber")}>{[pet.registryName, pet.registryNumber].filter(Boolean).join(" · ")}</DataRow>
      </dl>
    </PrintSection>
  );
}

export function AlertsSection({ pet }: { pet: PetDetail }) {
  const t = useTranslations();
  if (!pet.allergies && !pet.chronicConditions) return null;
  return (
    <PrintSection title={t("pets.detail.alerts")} testId="print-alerts">
      <dl className="flex flex-col gap-1 font-medium">
        <DataRow label={t("pets.form.allergies")}>{pet.allergies}</DataRow>
        <DataRow label={t("pets.form.chronicConditions")}>{pet.chronicConditions}</DataRow>
      </dl>
    </PrintSection>
  );
}

/** Un contacto en papel: el nombre y todos sus teléfonos, escritos. */
export function PrintContact({ label, contact }: { label: string; contact: Pick<ContactRef, "name" | "phone" | "phoneAlt" | "emergencyPhone"> }) {
  const t = useTranslations();
  const phones = [contact.phone, contact.phoneAlt, contact.emergencyPhone ? t("pets.print.emergencyPhone", { phone: contact.emergencyPhone }) : null].filter(Boolean);
  return <DataRow label={label}>{[contact.name, ...phones].join(" · ")}</DataRow>;
}
