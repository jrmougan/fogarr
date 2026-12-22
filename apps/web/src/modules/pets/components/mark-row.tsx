import { useEffect, useRef, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import type { TodayLog } from "@fogarr/module-pets/client/care-marks";
import type { MarkOutcome } from "@fogarr/module-pets/client/use-today";
import type { HouseholdView } from "@/core/household";
import { Button, cn } from "@/ui";
import { useLogText } from "./care-text";
import { Badge, useErrorText } from "./shared";

/** Cómo acabó el último toque: otra persona se había adelantado, o no se ha guardado. */
export function OutcomeNote({ household, isDose, outcome }: { household: HouseholdView; isDose: boolean; outcome: MarkOutcome | undefined }) {
  const t = useTranslations();
  const logText = useLogText(household);
  const errorText = useErrorText();
  if (!outcome) return null;
  if (outcome.kind === "error") {
    return (
      <p role="alert" className="text-sm text-danger" data-testid="mark-error">
        {t("pets.today.notSaved", { reason: errorText(outcome.error) })}
      </p>
    );
  }
  return (
    <output className="block text-sm font-medium" data-testid="mark-already">
      {logText({ isDose, status: outcome.status, log: outcome.log }, true)}
    </output>
  );
}

export interface MarkRowProps {
  household: HouseholdView;
  isDose: boolean;
  title: string;
  /** Lo que identifica la fila para quien no la ve: tarea, mascota y hora. */
  name: string;
  time: string;
  facts: ReactNode;
  status: string;
  log: TodayLog | null;
  sending: boolean;
  outcome: MarkOutcome | undefined;
  canMark: boolean;
  highlighted?: boolean;
  onMark(done: boolean): void;
  onUndo(): void;
}

/**
 * Una fila de «Hoy» con su casilla (RF-MAS-102). Marcada, la casilla no hace nada: se deshace con su propio
 * botón, para que un doble toque no la desmarque.
 */
export function MarkRow({ household, isDose, title, name, time, facts, status, log, sending, outcome, canMark, highlighted = false, onMark, onUndo }: MarkRowProps) {
  const t = useTranslations();
  const logText = useLogText(household);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlighted) row.current?.focus();
  }, [highlighted]);
  const done = log !== null && status !== "SKIPPED";
  const open = log === null && canMark;
  return (
    <li
      ref={row}
      tabIndex={-1}
      aria-current={highlighted ? "true" : undefined}
      className={cn("flex items-start gap-3 rounded-card border border-border p-2 focus-visible:outline-2 focus-visible:outline-primary", highlighted && "border-primary")}
      data-testid="today-row"
      data-title={title}
      data-status={status}
    >
      <input
        type="checkbox"
        checked={done}
        // No `disabled`: al marcar perdería el foco.
        aria-disabled={!open || sending}
        aria-label={t(isDose ? "pets.today.checkDose" : "pets.today.checkCare", { name })}
        onChange={() => {
          if (open && !sending) onMark(true);
        }}
        className={cn("size-11 shrink-0 cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary", !open && "cursor-default", !open && !done && "opacity-50")}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-sm font-medium break-words">
          <span className="tabular-nums">{time}</span> · {title}
        </p>
        <p className="text-sm break-words text-muted">{facts}</p>
        {log ? (
          <p className="text-sm" data-testid="mark-log">
            {logText({ isDose, status, log })}
            {log.notes ? <span className="block text-muted">{log.notes}</span> : null}
          </p>
        ) : (
          <p>
            <Badge tone={status === "LATE" || status === "UNCONFIRMED" ? "danger" : "muted"}>{t(`pets.todayStatus.${status === "LATE" || status === "UNCONFIRMED" ? status : "PENDING"}`)}</Badge>
          </p>
        )}
        <OutcomeNote household={household} isDose={isDose} outcome={outcome} />
      </div>
      {open ? (
        <Button variant="ghost" className="px-2" disabled={sending} aria-label={t("pets.today.skipOf", { name })} onClick={() => onMark(false)} data-testid="mark-skip">
          {t("pets.today.skip")}
        </Button>
      ) : log?.canUndo && canMark ? (
        <Button variant="ghost" className="px-2" disabled={sending} aria-label={t("pets.today.undoOf", { name })} onClick={onUndo} data-testid="mark-undo">
          {t("pets.today.undo")}
        </Button>
      ) : null}
    </li>
  );
}
