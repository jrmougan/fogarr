import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { useInvalidateMaintenance } from "@fogarr/module-maintenance/client/use-invalidate";
import { useCompleteTask, useSkipTask } from "@fogarr/module-maintenance/client/use-tasks";
import type { CompleteTaskOutput } from "@fogarr/module-maintenance/contract";
import type { CompleteTaskInput, TaskSummary } from "@fogarr/module-maintenance/domain/types";
import { errorCode, errorStatus } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { ConfirmDialog, TextField } from "@/ui";
import { CompleteTaskDialog } from "./complete-task-dialog";
import { actionLinkClass, ErrorNote, useFormat, useMemberName } from "./shared";

/** Quién y cuándo cerró la ocurrencia que se veía (`data` del 409 `OCCURRENCE_ALREADY_CLOSED`). */
interface ClosedData {
  outcome?: string;
  performedOn?: string | null;
  performedByMemberId?: string | null;
}
export function closedOccurrence(error: unknown): ClosedData | null {
  if (errorCode(error) !== "OCCURRENCE_ALREADY_CLOSED") return null;
  return (error as { data?: ClosedData | null }).data ?? {};
}

/** ¿Tocar «Hecha» abre la hoja? Con pasos o si pide un profesional hay algo que apuntar (F-02). */
export const needsDetails = (task: Pick<TaskSummary, "hasChecklist" | "requiresProfessional">): boolean => task.hasChecklist || task.requiresProfessional;

export interface TaskActions {
  busy: boolean;
  /** Hecha hoy, sin preguntar; o la hoja, si la tarea la necesita. */
  complete(task: TaskSummary): void;
  completeWithDetails(task: TaskSummary): void;
  skip(task: TaskSummary): void;
  /** Resultado (región `status`), error y diálogos: se pinta UNA vez junto a la lista. */
  feedback: ReactNode;
}

/**
 * Completar y saltar tareas. Vive en la lista y no en la fila: al completar una, su fila
 * desaparece antes de anunciar el resultado. No hay «Deshacer»: se ofrece «Añadir detalles», que
 * abre el trabajo recién creado. Si otra persona cerró antes la ocurrencia, dice quién y se
 * vuelve a leer (RF-MAN-20 f).
 */
export function useTaskActions(household: HouseholdView, today: PlainDate): TaskActions {
  const t = useTranslations();
  const { date } = useFormat();
  const memberName = useMemberName(household.id);
  const invalidate = useInvalidateMaintenance();
  const completeTask = useCompleteTask();
  const skipTask = useSkipTask();
  const [dialog, setDialog] = useState<{ kind: "complete" | "skip"; task: TaskSummary } | null>(null);
  const [reason, setReason] = useState("");
  const [result, setResult] = useState<{ text: string; interventionId: string | null } | null>(null);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const status = useRef<HTMLDivElement>(null);

  // La fila (y con ella el botón pulsado) se va: el foco pasa al anuncio.
  useEffect(() => {
    if (result) status.current?.focus({ preventScroll: true });
  }, [result]);

  const busy = completeTask.isPending || skipTask.isPending;

  function start(): void {
    setFailure(null);
    setResult(null);
  }

  function onError(error: unknown, task: TaskSummary): void {
    const closed = closedOccurrence(error);
    if (closed) {
      const outcome = closed.outcome === "SKIPPED" ? "skipped" : "completed";
      const by = closed.performedByMemberId;
      const day = closed.performedOn;
      const key = by && day ? "ByOn" : by ? "By" : "";
      setDialog(null);
      setResult({ text: t(`maintenance.complete.already.${outcome}${key}`, { title: task.title, name: by ? memberName(by) : "", date: day ? date(day) : "" }), interventionId: null });
      void invalidate();
      return;
    }
    setFailure({ error });
    // En pausa, terminada o borrada mientras se miraba: lo que se ve ya no vale.
    if (errorStatus(error) === 404 || errorStatus(error) === 409) void invalidate();
  }

  function completed({ intervention, task, expenseNotCreated }: CompleteTaskOutput): void {
    setDialog(null);
    const next = task.nextDueDate ? t("maintenance.complete.doneNext", { title: task.title, date: date(task.nextDueDate) }) : t("maintenance.complete.done", { title: task.title });
    const warning = expenseNotCreated ? ` ${t("core.costs.notLinked")}.` : "";
    setResult({ text: `${next}.${warning}`, interventionId: intervention.id });
  }

  function send(task: TaskSummary, input: CompleteTaskInput): void {
    start();
    completeTask.mutate({ householdId: household.id, taskId: task.id, ...input }, { onSuccess: completed, onError: (error) => onError(error, task) });
  }

  function open(kind: "complete" | "skip", task: TaskSummary): void {
    start();
    setReason("");
    setDialog({ kind, task });
  }

  function close(): void {
    setDialog(null);
    setFailure(null);
  }

  function confirmSkip(task: TaskSummary): void {
    start();
    skipTask.mutate(
      { householdId: household.id, taskId: task.id, occurrenceSeq: task.occurrenceSeq, ...(reason.trim() ? { reason: reason.trim() } : {}) },
      {
        onSuccess: (saved) => {
          setDialog(null);
          setResult({ text: saved.nextDueDate ? t("maintenance.skip.doneNext", { title: saved.title, date: date(saved.nextDueDate) }) : t("maintenance.skip.done", { title: saved.title }), interventionId: null });
        },
        onError: (error) => onError(error, task),
      },
    );
  }

  const feedback = (
    <>
      <div ref={status} tabIndex={-1} className={result ? "sticky top-2 z-10 flex flex-wrap items-center gap-x-4 rounded-card border border-border bg-surface p-3 text-sm outline-none" : "sr-only"}>
        {/* `<output>` es una región `role="status"`: se anuncia al cambiar. */}
        <output data-testid="task-status">{result?.text}</output>
        {result?.interventionId ? (
          <Link to="/h/$householdId/maintenance/interventions/$interventionId" params={{ householdId: household.id, interventionId: result.interventionId }} search={{ edit: true }} className={actionLinkClass} data-testid="task-add-details">
            {t("maintenance.complete.addDetails")}
          </Link>
        ) : null}
      </div>
      {dialog ? null : <ErrorNote error={failure?.error} />}
      {dialog?.kind === "complete" ? (
        <CompleteTaskDialog key={dialog.task.id} household={household} task={dialog.task} today={today} pending={busy} error={failure?.error} onCancel={close} onConfirm={(input) => send(dialog.task, input)} />
      ) : null}
      <ConfirmDialog
        open={dialog?.kind === "skip"}
        title={t("maintenance.skip.title", { title: dialog?.task.title ?? "" })}
        confirmLabel={t("maintenance.skip.confirm")}
        cancelLabel={t("common.cancel")}
        pending={busy}
        onCancel={close}
        onConfirm={() => {
          if (dialog) confirmSkip(dialog.task);
        }}
      >
        <p>{t(dialog?.task.recurrence ? "maintenance.skip.bodyNext" : "maintenance.skip.bodyLast")}</p>
        <TextField label={t("maintenance.skip.reason")} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
        <ErrorNote error={failure?.error} />
      </ConfirmDialog>
    </>
  );

  return {
    busy,
    complete: (task) => (needsDetails(task) ? open("complete", task) : send(task, { occurrenceSeq: task.occurrenceSeq })),
    completeWithDetails: (task) => open("complete", task),
    skip: (task) => open("skip", task),
    feedback,
  };
}
