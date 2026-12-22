import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { toPlainTime, zonedInstant } from "@fogarr/core/lib/dates";
import { useCareMarks } from "@fogarr/module-pets/client/use-today";
import { orderedCareKinds } from "@fogarr/module-pets/client/use-care-task-form";
import type { Pet, PetCareTaskKind } from "@fogarr/module-pets/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Icon, SelectField, TextField } from "@/ui";
import { FormActions } from "./fields";
import { useEnumLabel } from "./shared";

/** La fila de un cuidado suelto que aún no existe. */
const KEY = "new";

function CareLogFields({ household, pets, onClose }: { household: HouseholdView; pets: readonly Pick<Pet, "id" | "name" | "speciesKey">[]; onClose(saved: boolean): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const today = useToday(household.timezone);
  const { actions } = useCareMarks(household.id, household.member.id);
  const [petId, setPetId] = useState(pets.length === 1 ? (pets[0]?.id ?? "") : "");
  const species = pets.filter((pet) => petId === "" || pet.id === petId).map((pet) => pet.speciesKey);
  const kinds = orderedCareKinds(species);
  const [kind, setKind] = useState<PetCareTaskKind>("WALK");
  const [title, setTitle] = useState("");
  const [time, setTime] = useState(() => toPlainTime(new Date(), household.timezone));
  const [notes, setNotes] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const outcome = actions.outcome(KEY);
  const sending = actions.isSending(KEY);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (sending) return;
    const at = time ? zonedInstant(today, time, household.timezone) : null;
    const found = at === null ? "time" : at.getTime() > Date.now() ? "future" : null;
    setProblem(found);
    if (at === null || found) return;
    const input = { petId: petId || null, kind, forDate: today, loggedAt: at.toISOString(), status: "DONE" as const, ...(title.trim() ? { title: title.trim() } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}) };
    void actions.logCare(KEY, input).then((saved) => {
      if (saved) onClose(true);
    });
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="care-log-form">
      <SelectField label={t("pets.care.pet")} value={petId} options={[{ value: "", label: t("pets.care.allPets") }, ...pets.map((pet) => ({ value: pet.id, label: pet.name }))]} onChange={(event) => setPetId(event.target.value)} />
      <SelectField label={t("pets.care.kind")} value={kind} options={kinds.map((value) => ({ value, label: label("careTaskKind", value) }))} onChange={(event) => setKind(kinds.find((value) => value === event.target.value) ?? "OTHER")} />
      <TextField label={t("pets.care.logTitle")} hint={t("pets.care.logTitleHint")} value={title} maxLength={100} onChange={(event) => setTitle(event.target.value)} />
      <TextField label={t("pets.care.logTime")} type="time" value={time} required onChange={(event) => setTime(event.target.value)} />
      <TextAreaField label={t("pets.common.notes")} value={notes} maxLength={500} onChange={(event) => setNotes(event.target.value)} />
      <FormActions problem={problem ? t(`pets.doses.problem.${problem}`) : null} error={outcome?.kind === "error" ? outcome.error : null} pending={sending} onCancel={() => onClose(false)} />
    </form>
  );
}

/** «Apuntar otro cuidado» (RF-MAS-103): algo hecho hoy que no está en ninguna rutina. */
export function CareLogButton({ household, pets }: { household: HouseholdView; pets: readonly Pick<Pet, "id" | "name" | "speciesKey">[] }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  if (open) {
    return (
      <CareLogFields
        household={household}
        pets={pets}
        onClose={(done) => {
          setOpen(false);
          setSaved(done);
        }}
      />
    );
  }
  return (
    <>
      <Button
        variant="secondary"
        className="self-start"
        onClick={() => {
          setSaved(false);
          setOpen(true);
        }}
        data-testid="care-log-new"
      >
        <Icon name="Plus" />
        {t("pets.care.logExtra")}
      </Button>
      {saved ? (
        <output className="block text-sm">
          {t("pets.care.logSaved")}
        </output>
      ) : null}
    </>
  );
}
