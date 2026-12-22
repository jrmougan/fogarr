import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { toPlainDate, toPlainTime, zonedInstant } from "@fogarr/core/lib/dates";
import { unconfirmedKey, type SettledDose } from "@fogarr/module-pets/client/care-marks";
import type { TodayBoard } from "@fogarr/module-pets/client/use-today";
import type { UnconfirmedDose } from "@fogarr/module-pets/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, TextField } from "@/ui";
import { useLogText } from "./care-text";
import { DateField } from "./fields";
import { OutcomeNote } from "./mark-row";
import { mayDo, useFormat } from "./shared";

/** Como en el servidor: antes es que el día está mal puesto. */
const MAX_EARLY_MS = 24 * 3_600_000;

/** «Dada» de una toma que nadie marcó (RF-MAS-46 f): pregunta cuándo, proponiendo la hora prevista. */
export function RealTimeForm({ household, scheduledAt, name, onSave, onCancel }: { household: HouseholdView; scheduledAt: string; name: string; onSave(loggedAt: string): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const scheduled = new Date(scheduledAt);
  const [date, setDate] = useState(() => toPlainDate(scheduled, household.timezone));
  const [time, setTime] = useState(() => toPlainTime(scheduled, household.timezone));
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-2"
      aria-label={t("pets.doses.whenOf", { name })}
      noValidate
      data-testid="dose-real-time"
      onSubmit={(event) => {
        event.preventDefault();
        const at = date && time ? zonedInstant(date, time, household.timezone) : null;
        if (at === null) setProblem(t("pets.doses.problem.time"));
        else if (at.getTime() > Date.now()) setProblem(t("pets.doses.problem.future"));
        else if (scheduled.getTime() - at.getTime() > MAX_EARLY_MS) setProblem(t("pets.doses.problem.early"));
        else onSave(at.toISOString());
      }}
    >
      <p className="text-sm">{t("pets.doses.askTime")}</p>
      <DateField label={t("pets.doses.realDate")} value={date} max={today} required onChange={setDate} />
      <TextField label={t("pets.doses.realTime")} type="time" value={time} required onChange={(event) => setTime(event.target.value)} />
      {problem ? (
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit">{t("pets.doses.saveRealTime")}</Button>
        <Button variant="secondary" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}

function UnconfirmedRow({ household, board, dose, settled, canMark }: { household: HouseholdView; board: TodayBoard; dose: UnconfirmedDose; settled: SettledDose | null; canMark: boolean }) {
  const t = useTranslations();
  const { dateTime } = useFormat(household);
  const logText = useLogText(household);
  const row = useRef<HTMLLIElement>(null);
  const [correcting, setCorrecting] = useState(false);
  const key = unconfirmedKey(dose);
  const when = dateTime(dose.scheduledAt);
  const name = t("pets.today.rowName", { title: dose.medicationName, pet: dose.petName, time: when });
  const sending = board.isSending(key);
  const mark = (given: boolean, loggedAt?: string) => {
    setCorrecting(false);
    // El botón pulsado desaparece: el foco se queda en su fila.
    row.current?.focus();
    void board.markDose(dose, given, loggedAt);
  };
  return (
    <li ref={row} tabIndex={-1} className="flex flex-col gap-2 rounded-card border border-border p-3 focus-visible:outline-2 focus-visible:outline-primary" data-testid="unconfirmed-dose" data-scheduled={dose.scheduledAt} data-settled={settled ? settled.status : undefined}>
      <div>
        <p className="text-sm font-medium break-words">
          {dose.medicationName} · {dose.petName}
        </p>
        <p className="text-sm text-muted">{[when, dose.dose].filter(Boolean).join(" · ")}</p>
        {settled ? (
          <p className="text-sm" data-testid="mark-log">
            {logText({ isDose: true, status: settled.status, log: settled.log })}
          </p>
        ) : null}
      </div>
      <OutcomeNote household={household} isDose outcome={board.outcome(key)} />
      {!canMark ? null : settled ? (
        settled.log.canUndo ? (
          <Button variant="secondary" className="self-start" disabled={sending} aria-label={t("pets.today.undoOf", { name })} onClick={() => void board.undoDose(dose, settled.log.id)} data-testid="mark-undo">
            {t("pets.today.undo")}
          </Button>
        ) : null
      ) : correcting ? (
        <RealTimeForm household={household} scheduledAt={dose.scheduledAt} name={name} onSave={(loggedAt) => mark(true, loggedAt)} onCancel={() => setCorrecting(false)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button disabled={sending} aria-label={t("pets.doses.givenOf", { name })} onClick={() => setCorrecting(true)} data-testid="dose-given">
            {t("pets.doseStatus.GIVEN")}
          </Button>
          <Button variant="secondary" disabled={sending} aria-label={t("pets.doses.skippedOf", { name })} onClick={() => mark(false)} data-testid="dose-skipped">
            {t("pets.doseStatus.SKIPPED")}
          </Button>
        </div>
      )}
    </li>
  );
}

/**
 * Tomas que nadie marcó, de cualquier día (RF-MAS-46): cada una con su día y su hora, de la más antigua a la
 * más reciente. Las marcadas aquí se quedan a la vista para poder deshacerlas.
 */
export function UnconfirmedDoses({ household, board }: { household: HouseholdView; board: TodayBoard }) {
  const t = useTranslations();
  const { unconfirmed, settled } = board.view;
  if (unconfirmed.length + settled.length === 0) return null;
  const canMark = mayDo(household, "pets.medication.logDose");
  const rows = [...unconfirmed.map((dose) => ({ dose, settled: null })), ...settled.map((entry) => ({ dose: entry.dose, settled: entry }))].sort((a, b) => Date.parse(a.dose.scheduledAt) - Date.parse(b.dose.scheduledAt));
  return (
    <section className="flex flex-col gap-2" aria-label={t("pets.doses.unconfirmedTitle")} data-testid="unconfirmed-doses" data-count={unconfirmed.length}>
      <h3 className="text-sm font-semibold">{t("pets.doses.unconfirmedCount", { count: unconfirmed.length })}</h3>
      {unconfirmed.length > 0 ? <p className="text-sm text-muted">{t("pets.doses.unconfirmedHint")}</p> : null}
      <ul className="flex flex-col gap-2">
        {rows.map((entry) => (
          <UnconfirmedRow key={unconfirmedKey(entry.dose)} household={household} board={board} canMark={canMark} {...entry} />
        ))}
      </ul>
    </section>
  );
}
