import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { toPlainTime, zonedInstant } from "@fogarr/core/lib/dates";
import { useFinishMedication, useMedicationDoses, usePauseMedication, useRemoveMedication, useResumeMedication } from "@fogarr/module-pets/client/use-medications";
import { useMedicationToday, type TodayBoard } from "@fogarr/module-pets/client/use-today";
import type { MedicationDetail } from "@fogarr/module-pets/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, Icon, TextField } from "@/ui";
import { useLogText, useScheduleText } from "../components/care-text";
import { RemoveRecord } from "../components/cost";
import { FormActions } from "../components/fields";
import { OutcomeNote } from "../components/mark-row";
import { PetsPage } from "../components/page";
import { actionLinkClass, Badge, DataRow, ErrorNote, Loaded, mayDo, PagedList, useEnumLabel, useFormat } from "../components/shared";
import { TodayList } from "../components/today-list";
import { UnconfirmedDoses } from "../components/unconfirmed-doses";

/** La fila de una toma suelta que aún no existe. */
const LOOSE = "new";

/** «Apuntar una toma» que no estaba prevista (RF-MAS-42 d). */
function LooseDose({ household, medication, board }: { household: HouseholdView; medication: MedicationDetail; board: TodayBoard }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const [open, setOpen] = useState(false);
  const [time, setTime] = useState("");
  const [notes, setNotes] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const outcome = board.outcome(LOOSE);
  const sending = board.isSending(LOOSE);
  if (!open) {
    return (
      <Button
        variant={medication.schedule === "AS_NEEDED" ? "primary" : "secondary"}
        className="self-start"
        onClick={() => {
          setTime(toPlainTime(new Date(), household.timezone));
          setNotes("");
          setOpen(true);
        }}
        data-testid="loose-dose"
      >
        <Icon name="Plus" />
        {t(medication.schedule === "AS_NEEDED" ? "pets.doses.logNow" : "pets.doses.logLoose")}
      </Button>
    );
  }
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (sending) return;
    const at = time ? zonedInstant(today, time, household.timezone) : null;
    const found = at === null ? "time" : at.getTime() > Date.now() ? "future" : null;
    setProblem(found);
    if (at === null || found) return;
    void board.logDose(LOOSE, { medicationId: medication.id, status: "GIVEN", loggedAt: at.toISOString(), ...(notes.trim() ? { notes: notes.trim() } : {}) }).then((saved) => {
      if (saved) setOpen(false);
    });
  }
  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="loose-dose-form">
      <TextField label={t("pets.doses.realTime")} type="time" value={time} required onChange={(event) => setTime(event.target.value)} />
      <TextAreaField label={t("pets.common.notes")} value={notes} maxLength={500} onChange={(event) => setNotes(event.target.value)} />
      <FormActions problem={problem ? t(`pets.doses.problem.${problem}`) : null} error={outcome?.kind === "error" ? outcome.error : null} pending={sending} onCancel={() => setOpen(false)} />
    </form>
  );
}

type Change = "pause" | "resume" | "finish";

/** Pausar, reanudar y finalizar (RF-MAS-43), cada una diciendo antes qué pasa con sus tomas. */
function StatusActions({ household, medication }: { household: HouseholdView; medication: MedicationDetail }) {
  const t = useTranslations();
  const [asking, setAsking] = useState<Change | null>(null);
  const mutations = { pause: usePauseMedication(), resume: useResumeMedication(), finish: useFinishMedication() };
  const offered: Change[] = medication.status === "ACTIVE" ? ["pause", "finish"] : medication.status === "PAUSED" ? ["resume", "finish"] : [];
  const close = () => {
    if (asking) mutations[asking].reset();
    setAsking(null);
  };
  return (
    <div className="flex flex-wrap gap-2">
      {offered.map((change) => (
        <Button key={change} variant="secondary" onClick={() => setAsking(change)} data-testid={`medication-${change}`}>
          {t(`pets.medications.${change}.action`)}
        </Button>
      ))}
      <ConfirmDialog
        open={asking !== null}
        title={asking ? t(`pets.medications.${asking}.title`, { name: medication.name }) : ""}
        confirmLabel={asking ? t(`pets.medications.${asking}.action`) : ""}
        cancelLabel={t("common.cancel")}
        pending={asking !== null && mutations[asking].isPending}
        onConfirm={() => {
          if (asking) mutations[asking].mutate({ householdId: household.id, medicationId: medication.id }, { onSuccess: close });
        }}
        onCancel={close}
      >
        {asking ? <p>{t(`pets.medications.${asking}.body`)}</p> : null}
        <ErrorNote error={asking ? mutations[asking].error : null} />
      </ConfirmDialog>
    </div>
  );
}

/** Tomas marcadas, de la última a la más antigua (RF-MAS-43 c). */
function DoseHistory({ household, medication, board }: { household: HouseholdView; medication: MedicationDetail; board: TodayBoard }) {
  const t = useTranslations();
  const { dateTime } = useFormat(household);
  const logText = useLogText(household);
  const doses = useMedicationDoses(household.id, medication.id);
  const items = doses.data?.pages.flatMap((page) => page.items) ?? [];
  const canMark = mayDo(household, "pets.medication.logDose");
  return (
    <Card title={t("pets.doses.history")}>
      <PagedList query={doses} isEmpty={items.length === 0} empty={<p className="text-sm text-muted">{t("pets.doses.historyEmpty")}</p>}>
        <ul className="flex flex-col gap-2" data-testid="dose-history">
          {items.map((dose) => {
            const key = `log:${dose.id}`;
            const when = dose.scheduledAt ? t("pets.doses.scheduledFor", { when: dateTime(dose.scheduledAt) }) : t("pets.doses.loose");
            return (
              <li key={dose.id} className="flex items-start justify-between gap-3 border-b border-border pb-2 last:border-0" data-testid="dose-row" data-status={dose.status}>
                <div className="min-w-0 text-sm">
                  <p>{logText({ isDose: true, status: dose.status, log: dose })}</p>
                  <p className="text-muted">{when}</p>
                  {dose.notes ? <p className="break-words text-muted">{dose.notes}</p> : null}
                  <OutcomeNote household={household} isDose outcome={board.outcome(key)} />
                </div>
                {dose.canUndo && canMark ? (
                  <Button variant="ghost" className="px-2" disabled={board.isSending(key)} aria-label={t("pets.today.undoOf", { name: `${medication.name}, ${when}` })} onClick={() => void board.undo(key, { kind: "DOSE", logId: dose.id })}>
                    {t("pets.today.undo")}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </PagedList>
    </Card>
  );
}

function MedicationBody({ household, medication, board, onRemoved }: { household: HouseholdView; medication: MedicationDetail; board: TodayBoard; onRemoved(): void }) {
  const t = useTranslations();
  const { date, dateTime } = useFormat(household);
  const schedule = useScheduleText();
  const remove = useRemoveMedication();
  const { given, skipped, unconfirmed, planned } = medication.adherence;
  const canUpdate = medication.canUpdate && mayDo(household, "pets.health.update");
  return (
    <>
      <UnconfirmedDoses household={household} board={board} />
      <Card title={t("pets.doses.todayTitle")}>
        {board.view.items.length > 0 ? <TodayList household={household} board={board} showPet={false} /> : <p className="text-sm text-muted">{t("pets.doses.todayEmpty")}</p>}
        {medication.status === "ACTIVE" && mayDo(household, "pets.medication.logDose") ? <LooseDose household={household} medication={medication} board={board} /> : null}
      </Card>
      <Card title={t("pets.medications.planTitle")}>
        <dl className="flex flex-col gap-2" data-testid="medication-plan">
          <DataRow label={t("pets.medications.dose")}>{medication.dose}</DataRow>
          <DataRow label={t("pets.medications.scheduleLabel")}>{schedule(medication)}</DataRow>
          <DataRow label={t("pets.medications.nextLabel")}>{medication.status === "ACTIVE" && medication.nextDoseAt ? dateTime(medication.nextDoseAt) : null}</DataRow>
          <DataRow label={t("pets.medications.startDate")}>{date(medication.startDate)}</DataRow>
          <DataRow label={t("pets.medications.endLabel")}>{medication.endDate ? date(medication.endDate) : t("pets.medications.noEnd")}</DataRow>
          <DataRow label={t("pets.medications.route")}>{medication.route}</DataRow>
          <DataRow label={t("pets.medications.withFood")}>{medication.withFood === null ? null : t(medication.withFood ? "pets.medications.food.yes" : "pets.medications.food.no")}</DataRow>
          <DataRow label={t("pets.medications.reason")}>{medication.reason}</DataRow>
          <DataRow label={t("pets.medications.instructions")}>{medication.instructions}</DataRow>
        </dl>
        {medication.visitId ? (
          <Link to="/h/$householdId/pets/visits/$visitId" params={{ householdId: household.id, visitId: medication.visitId }} className={actionLinkClass}>
            {t("pets.medications.openVisit")}
          </Link>
        ) : null}
        <p className="text-sm text-muted">{t("pets.medications.disclaimer")}</p>
        {canUpdate ? <StatusActions household={household} medication={medication} /> : null}
      </Card>
      {medication.schedule === "AS_NEEDED" ? null : (
        <Card title={t("pets.doses.adherence")}>
          <p className="text-sm" data-testid="adherence">
            {t("pets.doses.adherenceGiven", { given, planned })}
          </p>
          <p className="text-sm text-muted">{t("pets.doses.adherenceRest", { skipped, unconfirmed })}</p>
        </Card>
      )}
      <DoseHistory household={household} medication={medication} board={board} />
      {medication.canDelete && mayDo(household, "pets.health.delete") ? (
        <RemoveRecord
          title={t("pets.medications.removeTitle", { name: medication.name })}
          description={t("pets.medications.removeBody")}
          pending={remove.isPending}
          error={remove.error}
          onRemove={() => remove.mutate({ householdId: household.id, medicationId: medication.id }, { onSuccess: onRemoved })}
        />
      ) : null}
    </>
  );
}

/** Una medicación (`/pets/medications/{id}`): lo que falta por confirmar, lo de hoy, la pauta y su historial. */
export function MedicationPage({ household, medicationId, onRemoved }: { household: HouseholdView; medicationId: string; onRemoved(petId: string): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const today = useToday(household.timezone);
  const { query, board } = useMedicationToday(household.id, medicationId, { memberId: household.member.id, timeZone: household.timezone, today });
  const medication = query.data;
  const editable = medication?.canUpdate && mayDo(household, "pets.health.update");
  return (
    <PetsPage
      household={household}
      title={medication?.name ?? t("pets.entity.medication")}
      back={medication ? { petId: medication.petId, name: medication.petName, tab: "health" } : "home"}
      testId="medication-page"
      action={
        editable ? (
          <Button asChild variant="secondary">
            <Link to="/h/$householdId/pets/medications/$medicationId/edit" params={{ householdId: household.id, medicationId }} data-testid="medication-edit">
              <Icon name="Pencil" />
              {t("pets.common.edit")}
            </Link>
          </Button>
        ) : null
      }
    >
      <Loaded query={query} notFound={t("pets.common.recordMissing")}>
        {(data) => (
          <>
            <p>
              <Badge data-testid="medication-status">{label("medicationStatus", data.status)}</Badge>
            </p>
            {query.isError ? (
              <output className="block text-sm text-danger">
                {t("pets.today.stale")}
              </output>
            ) : null}
            {board ? <MedicationBody household={household} medication={data} board={board} onRemoved={() => onRemoved(data.petId)} /> : null}
          </>
        )}
      </Loaded>
    </PetsPage>
  );
}
