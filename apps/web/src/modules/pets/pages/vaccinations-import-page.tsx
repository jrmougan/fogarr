import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateVaccinations } from "@fogarr/module-pets/client/use-bulk";
import { bulkVaccinationsInput, useBulkVaccinationsForm } from "@fogarr/module-pets/client/use-bulk-vaccinations-form";
import type { PetDetail } from "@fogarr/module-pets/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Icon, TextField } from "@/ui";
import { DateField, FormActions } from "../components/fields";
import { ReadOnlyNote } from "../components/page";
import { PetScreen } from "../components/pet-screen";
import { mayWrite } from "../components/shared";

function ImportForm({ household, pet, onSaved, onCancel }: { household: HouseholdView; pet: PetDetail; onSaved(): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const form = useBulkVaccinationsForm(today);
  const create = useCreateVaccinations();
  const [tried, setTried] = useState(false);
  const problem = form.count === 0 ? t("pets.bulk.error.empty") : form.problems.size > 0 ? t("pets.bulk.error.rows", { count: form.problems.size }) : null;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (create.isPending) return;
    setTried(true);
    if (problem) return;
    create.mutate({ householdId: household.id, ...bulkVaccinationsInput(form.rows, pet.id) }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="vaccinations-import-form">
      <p className="text-sm text-muted">{t("pets.bulk.hint")}</p>
      <ol className="flex flex-col gap-3">
        {form.rows.map((row, index) => {
          const found = tried ? form.problems.get(row.key) : undefined;
          return (
            <li key={row.key}>
              <fieldset className="flex flex-col gap-3 rounded-card border border-border bg-surface p-3" data-testid="import-row">
                <legend className="px-1 text-sm font-medium">{t("pets.bulk.row", { number: index + 1 })}</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  <DateField label={t("pets.common.date")} value={row.administeredOn} max={today} onChange={(administeredOn) => form.set(row.key, { administeredOn })} />
                  <TextField label={t("pets.vaccinations.name")} value={row.name} maxLength={120} autoComplete="off" onChange={(event) => form.set(row.key, { name: event.target.value })} />
                  <TextField label={t("pets.bulk.optional", { label: t("pets.vaccinations.productName") })} value={row.productName} maxLength={120} autoComplete="off" onChange={(event) => form.set(row.key, { productName: event.target.value })} />
                  <TextField label={t("pets.bulk.optional", { label: t("pets.vaccinations.batchNumber") })} value={row.batchNumber} maxLength={60} autoComplete="off" onChange={(event) => form.set(row.key, { batchNumber: event.target.value })} />
                </div>
                {found ? (
                  <p role="alert" className="text-sm text-danger" data-testid="import-row-error">
                    {t(`pets.vaccinations.error.${found === "administeredOn" ? "pastDate" : found}`)}
                  </p>
                ) : null}
                <Button variant="ghost" className="self-start" onClick={() => form.remove(row.key)} aria-label={t("pets.bulk.removeRow", { number: index + 1 })} data-testid="import-remove">
                  <Icon name="X" />
                  {t("pets.bulk.remove")}
                </Button>
              </fieldset>
            </li>
          );
        })}
      </ol>
      <Button variant="secondary" className="self-start" onClick={form.add} disabled={!form.canAdd} data-testid="import-add">
        <Icon name="Plus" />
        {t("pets.bulk.add")}
      </Button>
      {create.error ? <p className="text-sm">{t("pets.bulk.nothingSaved")}</p> : null}
      <FormActions problem={tried ? problem : null} error={create.error} pending={create.isPending} onCancel={onCancel} label={t("pets.bulk.save", { count: form.count })} />
    </form>
  );
}

/** Volcar la cartilla en papel (RF-MAS-24): varias vacunas de una vez, todas o ninguna. */
export function VaccinationsImportPage({ household, petId, onSaved, onCancel }: { household: HouseholdView; petId: string; onSaved(): void; onCancel(): void }) {
  const t = useTranslations();
  return (
    <PetScreen household={household} petId={petId} tab="health" title={t("pets.bulk.title")} testId="vaccinations-import-page">
      {(pet) => (mayWrite(household, pet, "pets.health.create") ? <ImportForm household={household} pet={pet} onSaved={onSaved} onCancel={onCancel} /> : <ReadOnlyNote />)}
    </PetScreen>
  );
}
