import { useState } from "react";
import { useTranslations } from "use-intl";
import { useCopyCarePlans } from "@fogarr/module-pets/client/use-bulk";
import { useCarePlans } from "@fogarr/module-pets/client/use-care-plans";
import { usePets } from "@fogarr/module-pets/client/use-pets";
import type { CarePlan, PetDetail } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, CheckboxField, ConfirmDialog, SelectField } from "@/ui";
import { useIntervalText } from "./interval-text";
import { ErrorNote, useEnumLabel } from "./shared";

/** Las que admite el servidor de una vez. */
const MAX_COPIED = 50;

const sameAs = (plan: CarePlan) => (other: CarePlan) => other.kind === plan.kind && other.name.trim().toLocaleLowerCase() === plan.name.trim().toLocaleLowerCase();

/** «Copiar pautas de otra mascota» (RF-MAS-35): solo si otra las tiene. Se copian sin fechas. */
export function CopyCarePlans({ household, pet, existing }: { household: HouseholdView; pet: PetDetail; existing: readonly CarePlan[] }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const every = useIntervalText();
  const all = useCarePlans(household.id, undefined);
  const others = (all.data?.pages ?? []).flatMap((page) => page.items).filter((plan) => plan.petId !== pet.id);
  // También las que ya no están: sus pautas pueden servir para la que llega.
  const pets = usePets(household.id, { scope: "ALL", enabled: others.length > 0 });
  const sources = (pets.data?.items ?? []).filter((item) => others.some((plan) => plan.petId === item.id));
  const copy = useCopyCarePlans();
  const [open, setOpen] = useState(false);
  const [chosenPet, setChosenPet] = useState<string | null>(null);
  /** Lo que se ha cambiado a mano respecto a lo propuesto. */
  const [marks, setMarks] = useState<Readonly<Record<string, boolean>>>({});
  const sourceId = chosenPet ?? sources[0]?.id;
  const plans = others.filter((plan) => plan.petId === sourceId);
  const repeated = (plan: CarePlan) => existing.some(sameAs(plan));
  const chosen = plans.filter((plan) => marks[plan.id] ?? !repeated(plan));
  if (sources.length === 0 && !all.hasNextPage) return null;
  const close = () => {
    setOpen(false);
    setChosenPet(null);
    setMarks({});
    copy.reset();
  };
  return (
    <>
      <Button variant="secondary" className="self-start" onClick={() => setOpen(true)} data-testid="care-plans-copy">
        {t("pets.carePlans.copy.action")}
      </Button>
      <ConfirmDialog
        open={open}
        title={t("pets.carePlans.copy.title", { name: pet.name })}
        confirmLabel={t("pets.carePlans.copy.confirm", { count: chosen.length })}
        cancelLabel={t("common.cancel")}
        pending={copy.isPending}
        confirmDisabled={chosen.length === 0 || chosen.length > MAX_COPIED}
        onCancel={close}
        onConfirm={() => copy.mutate({ householdId: household.id, petId: pet.id, carePlanIds: chosen.map((plan) => plan.id) }, { onSuccess: close })}
      >
        <p data-testid="care-plans-copy-hint">{t("pets.carePlans.copy.hint")}</p>
        {sources.length > 0 ? <SelectField label={t("pets.carePlans.copy.from")} value={sourceId ?? ""} options={sources.map((item) => ({ value: item.id, label: item.name }))} onChange={(event) => setChosenPet(event.target.value)} /> : null}
        {plans.map((plan) => (
          <CheckboxField
            key={plan.id}
            label={plan.name}
            description={[label("carePlanKind", plan.kind), every(plan), repeated(plan) ? t("pets.carePlans.copy.repeated", { name: pet.name }) : null].filter(Boolean).join(" · ")}
            checked={marks[plan.id] ?? !repeated(plan)}
            onChange={(event) => setMarks((current) => ({ ...current, [plan.id]: event.target.checked }))}
          />
        ))}
        {all.hasNextPage ? (
          <Button variant="secondary" className="self-start" onClick={() => void all.fetchNextPage()} disabled={all.isFetchingNextPage}>
            {t("pets.common.more")}
          </Button>
        ) : null}
        <ErrorNote error={copy.error ?? all.error} />
      </ConfirmDialog>
    </>
  );
}
