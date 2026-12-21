import { useTranslations } from "use-intl";
import type { DueItem } from "@fogarr/module-vehicles/domain/types";
import { InternalLink } from "@/core/components";
import { Badge, useFormat } from "./shared";

/** Estado de un vencimiento, siempre con texto. `count`: cuántos hay así. */
export function DueStatusBadge({ status, count }: { status: string; count?: number }) {
  const t = useTranslations();
  const known = status === "OVERDUE" || status === "DUE_SOON" ? status : "OK";
  return (
    <Badge tone={known === "OVERDUE" ? "danger" : known === "DUE_SOON" ? "primary" : "muted"} data-testid={`due-${known}`}>
      {count && count > 1 ? t(`vehicles.due.statusCount.${known}`, { count }) : t(`vehicles.due.status.${known}`)}
    </Badge>
  );
}

/** «Vence el 1 mar 2027 · faltan 1.200 km (a los 75.000 km)». */
export function useDueText(): (due: Pick<DueItem, "status" | "dueDate" | "isEstimated" | "dueOdometerKm" | "remainingKm">) => string {
  const t = useTranslations();
  const { day, km } = useFormat();
  return ({ status, dueDate, isEstimated, dueOdometerKm, remainingKm }) => {
    const parts: string[] = [];
    if (dueDate) parts.push(t(isEstimated ? "vehicles.due.estimated" : status === "OVERDUE" ? "vehicles.due.since" : "vehicles.due.on", { date: day(dueDate) }));
    if (remainingKm !== null) parts.push(remainingKm >= 0 ? t("vehicles.due.remaining", { km: km(remainingKm) }) : t("vehicles.due.exceeded", { km: km(-remainingKm) }));
    if (dueOdometerKm !== null) parts.push(t("vehicles.due.atKm", { km: km(dueOdometerKm) }));
    return parts.join(" · ");
  };
}

/** Un vencimiento con su enlace; `showVehicle` en las listas que mezclan vehículos. */
export function DueRow({ householdId, due, showVehicle = false }: { householdId: string; due: DueItem; showVehicle?: boolean }) {
  const text = useDueText();
  return (
    <li className="flex items-start gap-3" data-testid="due-row" data-due={due.id} data-status={due.status}>
      <div className="min-w-0 flex-1">
        <InternalLink href={`/h/${householdId}${due.path}`} className="text-sm font-medium break-words hover:underline">
          {showVehicle ? `${due.title} · ${due.vehicleName}` : due.title}
        </InternalLink>
        <p className="text-sm text-muted">{text(due)}</p>
      </div>
      <DueStatusBadge status={due.status} />
    </li>
  );
}
