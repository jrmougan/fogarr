import { useState } from "react";
import { useTranslations } from "use-intl";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { useSetPetStatus } from "@fogarr/module-pets/client/use-pets";
import { PET_STATUSES, type PetDetail, type PetStatus } from "@fogarr/module-pets/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, ConfirmDialog } from "@/ui";
import { DateField } from "./fields";
import { ErrorNote, mayDo } from "./shared";

/**
 * Cambio de estado (RF-MAS-07). «Fallecida» y «cedida» detienen avisos, pautas, medicación y rutinas: se dice
 * antes de confirmar. Volver a «en casa» no reactiva nada solo.
 */
export function StatusSection({ household, pet, onChanged }: { household: HouseholdView; pet: PetDetail; onChanged(status: PetStatus): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const change = useSetPetStatus();
  const [target, setTarget] = useState<PetStatus | null>(null);
  const [date, setDate] = useState<string>(today);
  if (!mayDo(household, "pets.pet.update")) return null;
  const invalid = !isPlainDate(date) || date > today;
  const close = () => {
    setTarget(null);
    change.reset();
  };
  return (
    <section className="flex flex-col gap-2" data-testid="pet-status-section">
      <h2 className="text-base font-semibold">{t("pets.form.statusTitle")}</h2>
      <div className="flex flex-wrap gap-2">
        {PET_STATUSES.filter((status) => status !== pet.status).map((status) => (
          <Button
            key={status}
            variant="secondary"
            onClick={() => {
              setDate(today);
              setTarget(status);
            }}
            data-testid={`pet-status-${status}`}
          >
            {t(`pets.form.statusAction.${status}`)}
          </Button>
        ))}
      </div>
      <ConfirmDialog
        open={target !== null}
        title={target ? t(`pets.form.statusConfirm.${target}`, { name: pet.name }) : ""}
        confirmLabel={target ? t(`pets.form.statusAction.${target}`) : ""}
        cancelLabel={t("common.cancel")}
        pending={change.isPending}
        confirmDisabled={invalid}
        onCancel={close}
        onConfirm={() => {
          if (!target || change.isPending) return;
          change.mutate({ householdId: household.id, petId: pet.id, status: target, statusDate: date }, { onSuccess: () => { close(); onChanged(target); } });
        }}
      >
        {target ? <p data-testid="pet-status-effects">{t(`pets.form.statusEffects.${target}`)}</p> : null}
        <DateField label={t("pets.common.date")} value={date} max={today} onChange={setDate} required />
        <ErrorNote error={change.error} />
      </ConfirmDialog>
    </section>
  );
}
