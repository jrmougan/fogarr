import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateMedication, useUpdateMedication } from "@fogarr/module-pets/client/use-medications";
import { medicationCreateInput, MAX_INTERVAL_DAYS, MAX_INTERVAL_HOURS, previewSchedule, useMedicationForm, type MedicationDraft } from "@fogarr/module-pets/client/use-medication-form";
import { useVisits } from "@fogarr/module-pets/client/use-visits";
import { MIN_DOSE_GAP_MINUTES } from "@fogarr/module-pets/domain/medication-schedule";
import { PET_MEDICATION_SCHEDULES, type MedicationDetail, type Pet } from "@fogarr/module-pets/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Card, SelectField, TextField } from "@/ui";
import { DateField, FormActions } from "./fields";
import { useEnumLabel, useFormat } from "./shared";
import { TimesField } from "./times-field";

/** Las próximas tomas de lo escrito, en la hora del hogar (RF-MAS-41). */
function SchedulePreviewNote({ household, draft }: { household: HouseholdView; draft: MedicationDraft }) {
  const t = useTranslations();
  const { dateTime } = useFormat(household);
  const [now] = useState(() => new Date());
  if (draft.schedule === "AS_NEEDED") return <p className="text-sm text-muted">{t("pets.medications.asNeededHint")}</p>;
  const preview = previewSchedule(draft, now, household.timezone);
  if (preview === null) return null;
  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="medication-preview">
      <p className="font-medium">{t(preview.next.length > 0 ? "pets.medications.previewTitle" : "pets.medications.previewNone")}</p>
      {preview.times && preview.next.length > 0 ? <p>{t("pets.medications.schedule.daily", { times: preview.times.join(", ") })}</p> : null}
      <ul className="text-muted">
        {preview.next.map((at) => (
          <li key={at.toISOString()}>{dateTime(at.toISOString())}</li>
        ))}
      </ul>
      {preview.next.length > 0 ? <p className="text-muted">{t("pets.medications.previewHint")}</p> : null}
    </div>
  );
}

/** Alta y edición de una medicación (RF-MAS-40). La dosis es lo que escriba quien la apunta. */
export function MedicationForm({ household, pets, petId: initialPet, visitId, medication, onSaved, onCancel }: { household: HouseholdView; pets: readonly Pet[]; petId?: string | undefined; visitId?: string | undefined; medication?: MedicationDetail; onSaved(medicationId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const today = useToday(household.timezone);
  const { date } = useFormat(household);
  const form = useMedicationForm({ today, timeZone: household.timezone, medication, visitId: visitId ?? null });
  const { draft, set } = form;
  const [chosen, setChosen] = useState(medication?.petId ?? initialPet ?? (pets.length === 1 ? (pets[0]?.id ?? "") : ""));
  // Si la mascota del enlace ya no está en casa, hay que elegir otra.
  const petId = medication || pets.some((pet) => pet.id === chosen) ? chosen : "";
  const visits = useVisits(household.id, petId || undefined, { enabled: petId !== "" });
  const visitItems = visits.data?.pages.flatMap((page) => page.items) ?? [];
  const create = useCreateMedication();
  const update = useUpdateMedication();
  const mutation = medication ? update : create;
  const [tried, setTried] = useState(false);
  const problem = petId === "" ? "pet" : form.problem;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    setTried(true);
    if (problem) return;
    const options = { onSuccess: (saved: MedicationDetail) => onSaved(saved.id) };
    if (!medication) {
      create.mutate({ householdId: household.id, ...medicationCreateInput(draft, petId) }, options);
      return;
    }
    const changes = form.changes();
    if (Object.keys(changes).length === 0) onSaved(medication.id);
    else update.mutate({ householdId: household.id, medicationId: medication.id, ...changes }, options);
  }

  const interval = draft.schedule === "EVERY_N_HOURS" || draft.schedule === "EVERY_N_DAYS";
  const unknownVisit = draft.visitId !== null && !visitItems.some((visit) => visit.id === draft.visitId);
  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="medication-form">
      <p className="text-sm text-muted" data-testid="dose-disclaimer">
        {t("pets.medications.disclaimer")}
      </p>
      {medication ? (
        <p className="rounded-card border border-border p-3 text-sm" data-testid="medication-edit-note">
          {t(form.scheduleChanged ? "pets.medications.editNoteChanged" : "pets.medications.editNote")}
          {form.asksAgainToday ? (
            <span className="mt-2 block font-medium" data-testid="medication-again-today">
              {t("pets.medications.againToday")}
            </span>
          ) : null}
        </p>
      ) : null}
      <Card>
        {medication ? null : (
          <SelectField
            label={t("pets.entity.pet")}
            value={petId}
            required
            options={[...(petId === "" ? [{ value: "", label: t("pets.medications.choosePet") }] : []), ...pets.map((pet) => ({ value: pet.id, label: pet.name }))]}
            onChange={(event) => {
              setChosen(event.target.value);
              set({ visitId: null });
            }}
          />
        )}
        <TextField label={t("pets.medications.name")} value={draft.name} maxLength={120} required autoComplete="off" onChange={(event) => set({ name: event.target.value })} />
        <TextField label={t("pets.medications.dose")} hint={t("pets.medications.doseHint")} value={draft.dose} maxLength={120} autoComplete="off" onChange={(event) => set({ dose: event.target.value })} />
      </Card>
      <Card title={t("pets.medications.whenTitle")}>
        <SelectField
          label={t("pets.medications.scheduleLabel")}
          value={draft.schedule}
          options={PET_MEDICATION_SCHEDULES.map((value) => ({ value, label: label("medicationSchedule", value) }))}
          onChange={(event) => set({ schedule: PET_MEDICATION_SCHEDULES.find((value) => value === event.target.value) ?? "DAILY_TIMES" })}
        />
        {draft.schedule === "DAILY_TIMES" ? <TimesField legend={t("pets.medications.times")} form={form} /> : null}
        {draft.schedule === "EVERY_N_HOURS" ? <TextField label={t("pets.medications.everyHours")} type="number" inputMode="numeric" min={1} max={MAX_INTERVAL_HOURS} step={1} value={draft.intervalHours} required onChange={(event) => set({ intervalHours: event.target.value })} /> : null}
        {draft.schedule === "EVERY_N_DAYS" ? <TextField label={t("pets.medications.everyDays")} type="number" inputMode="numeric" min={1} max={MAX_INTERVAL_DAYS} step={1} value={draft.intervalDays} required onChange={(event) => set({ intervalDays: event.target.value })} /> : null}
        <DateField label={t("pets.medications.startDate")} value={draft.startDate} required onChange={(startDate) => set({ startDate })} />
        {interval ? <TextField label={t("pets.medications.firstDoseTime")} hint={t("pets.medications.firstDoseHint")} type="time" value={draft.firstDoseTime} required onChange={(event) => set({ firstDoseTime: event.target.value })} /> : null}
        <DateField label={t("pets.medications.endDate")} hint={t("pets.medications.endDateHint")} value={draft.endDate} min={draft.startDate || undefined} onChange={(endDate) => set({ endDate })} />
        <SchedulePreviewNote household={household} draft={draft} />
      </Card>
      <Card title={t("pets.medications.detailsTitle")}>
        <TextField label={t("pets.medications.route")} hint={t("pets.medications.routeHint")} value={draft.route} maxLength={60} onChange={(event) => set({ route: event.target.value })} />
        <SelectField
          label={t("pets.medications.withFood")}
          value={draft.withFood}
          options={[
            { value: "", label: t("pets.common.none") },
            { value: "yes", label: t("pets.medications.food.yes") },
            { value: "no", label: t("pets.medications.food.no") },
          ]}
          onChange={(event) => set({ withFood: event.target.value === "yes" ? "yes" : event.target.value === "no" ? "no" : "" })}
        />
        <TextField label={t("pets.medications.reason")} value={draft.reason} maxLength={500} onChange={(event) => set({ reason: event.target.value })} />
        <TextAreaField label={t("pets.medications.instructions")} value={draft.instructions} maxLength={2_000} onChange={(event) => set({ instructions: event.target.value })} />
        {visitItems.length > 0 || unknownVisit ? (
          <SelectField
            label={t("pets.medications.visit")}
            value={draft.visitId ?? ""}
            options={[
              { value: "", label: t("pets.common.none") },
              ...(unknownVisit ? [{ value: draft.visitId ?? "", label: t("pets.entity.vetVisit") }] : []),
              ...visitItems.map((visit) => ({ value: visit.id, label: `${date(visit.visitDate)} · ${label("visitReason", visit.reason)}` })),
            ]}
            onChange={(event) => set({ visitId: event.target.value || null })}
          />
        ) : null}
      </Card>
      <FormActions problem={tried && problem ? t(`pets.medications.problem.${problem}`, { minutes: MIN_DOSE_GAP_MINUTES, hours: MAX_INTERVAL_HOURS, days: MAX_INTERVAL_DAYS }) : null} error={mutation.error} pending={mutation.isPending} onCancel={onCancel} />
    </form>
  );
}
