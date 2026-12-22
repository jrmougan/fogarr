import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslations } from "use-intl";
import type { ServicePlan, VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, cn, Icon } from "@/ui";
import { DueStatusBadge, useDueText } from "./due";
import { planProgress, type Progress } from "./plan-draft";
import { actionLinkClass, Badge, linkClass, mayDo, mayWrite, useFormat } from "./shared";

// `accent-color` no llega a la barra en Chromium: se pinta con los seudoelementos de cada navegador.
const BAR = "[&::-moz-progress-bar]:bg-primary [&::-webkit-progress-value]:bg-primary";
const OVERDUE_BAR = "[&::-moz-progress-bar]:bg-danger [&::-webkit-progress-value]:bg-danger";

/** «Cada 15.000 km o 12 meses, lo que llegue antes». */
export function useIntervalText(): (plan: Pick<ServicePlan, "intervalKm" | "intervalMonths">) => string {
  const t = useTranslations();
  const { km } = useFormat();
  return ({ intervalKm, intervalMonths }) => {
    if (intervalKm !== null && intervalMonths !== null) return t("vehicles.plans.everyBoth", { km: km(intervalKm), months: intervalMonths });
    if (intervalKm !== null) return t("vehicles.plans.everyKm", { km: km(intervalKm) });
    return t("vehicles.plans.everyMonths", { months: intervalMonths ?? 0 });
  };
}

function ProgressBar({ label, text, progress, testId }: { label: string; text: string; progress: Progress; testId: string }) {
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <p className="flex flex-wrap justify-between gap-x-2 text-xs text-muted">
        <span>{label}</span>
        <span className="tabular-nums">{text}</span>
      </p>
      <progress aria-label={label} aria-valuetext={text} value={Math.min(progress.used, progress.total)} max={progress.total} className={cn("h-2 w-full appearance-none [&::-webkit-progress-bar]:bg-border", progress.left < 0 ? OVERDUE_BAR : BAR)} />
    </div>
  );
}

/** Un plan: cada cuánto, cuándo toca, lo gastado de cada intervalo y «Hecho» (RF-VEH-14 y flujo C). */
export function PlanRow({ household, vehicle, plan, highlighted = false }: { household: HouseholdView; vehicle: VehicleDetail; plan: ServicePlan; highlighted?: boolean }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { date, km } = useFormat();
  const interval = useIntervalText();
  const dueText = useDueText();
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlighted) row.current?.focus();
  }, [highlighted]);
  const progress = planProgress(plan, today);
  const due = dueText({
    status: plan.status,
    dueDate: plan.effectiveDueDate,
    isEstimated: plan.effectiveDueDate !== null && plan.effectiveDueDate !== plan.nextDueDate,
    dueOdometerKm: plan.nextDueOdometerKm,
    remainingKm: plan.remainingKm,
  });
  const params = { householdId: household.id, vehicleId: vehicle.id };
  return (
    <li
      ref={row}
      tabIndex={-1}
      aria-current={highlighted ? "true" : undefined}
      className={cn("flex flex-col gap-2 rounded-card border bg-surface p-3 focus-visible:outline-2 focus-visible:outline-primary", highlighted ? "border-primary" : "border-border")}
      data-testid="plan-item"
      data-plan={plan.title}
      data-status={plan.isActive ? plan.status : "PAUSED"}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 font-medium break-words">{plan.title}</h3>
        {plan.isActive ? <DueStatusBadge status={plan.status} /> : <Badge>{t("vehicles.plans.paused")}</Badge>}
      </div>
      <p className="text-sm text-muted">{interval(plan)}</p>
      {plan.isActive ? (
        <>
          {due ? <p className="text-sm">{due}</p> : null}
          {progress.km ? (
            <ProgressBar
              label={t("vehicles.plans.kmBar")}
              text={progress.km.left < 0 ? t("vehicles.plans.kmBarOver", { km: km(-progress.km.left) }) : t("vehicles.plans.kmBarValue", { used: km(progress.km.used), total: km(progress.km.total) })}
              progress={progress.km}
              testId="plan-bar-km"
            />
          ) : null}
          {progress.time ? (
            <ProgressBar label={t("vehicles.plans.timeBar")} text={progress.time.left < 0 ? t("vehicles.plans.timeBarOver", { days: -progress.time.left }) : t("vehicles.plans.timeBarLeft", { days: progress.time.left })} progress={progress.time} testId="plan-bar-time" />
          ) : null}
        </>
      ) : null}
      {plan.isBaselineEstimated ? (
        <p className="text-sm text-muted" data-testid="plan-estimated">
          {t("vehicles.plans.estimatedBaseline")}
        </p>
      ) : (
        <p className="text-sm text-muted">
          {plan.lastDoneOdometerKm === null ? t("vehicles.plans.lastDone", { date: date(plan.lastDoneDate) }) : t("vehicles.plans.lastDoneKm", { date: date(plan.lastDoneDate), km: km(plan.lastDoneOdometerKm) })}
          {plan.lastServiceRecordId ? (
            <>
              {" · "}
              <Link to="/h/$householdId/vehicles/$vehicleId/service-records/$serviceRecordId" params={{ ...params, serviceRecordId: plan.lastServiceRecordId }} className={linkClass}>
                {t("vehicles.plans.seeRecord")}
              </Link>
            </>
          ) : null}
        </p>
      )}
      {plan.needsReadings ? (
        <p className="text-sm" data-testid="plan-needs-readings">
          {t("vehicles.plans.needsReadings")}{" "}
          {mayWrite(household, vehicle, "vehicles.log.create") ? (
            <Link to="/h/$householdId/vehicles/$vehicleId/odometer" params={params} search={{ new: true }} className={linkClass}>
              {t("vehicles.plans.addReading")}
            </Link>
          ) : null}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {mayWrite(household, vehicle, "vehicles.record.create") ? (
          <Button asChild variant="secondary">
            <Link to="/h/$householdId/vehicles/$vehicleId/service-records/new" params={params} search={{ plan: plan.id }} aria-label={t("vehicles.plans.doneOf", { title: plan.title })} data-testid="plan-done">
              <Icon name="Check" />
              {t("vehicles.plans.done")}
            </Link>
          </Button>
        ) : null}
        {plan.canUpdate && vehicle.archivedAt === null && mayDo(household, "vehicles.record.update") ? (
          <Link to="/h/$householdId/vehicles/$vehicleId/service-plans/$servicePlanId" params={{ ...params, servicePlanId: plan.id }} className={actionLinkClass} aria-label={t("vehicles.plans.editOf", { title: plan.title })} data-testid="plan-edit">
            {t("vehicles.common.edit")}
          </Link>
        ) : null}
      </div>
    </li>
  );
}
