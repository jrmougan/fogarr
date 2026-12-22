import { useTranslations } from "use-intl";
import type { UpcomingItem } from "@fogarr/module-pets/domain/types";
import { InternalLink } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Badge, useFormat } from "./shared";

/** Estado de un vencimiento, siempre con texto. `count`: cuántos hay así. */
export function DueStatusBadge({ status, count }: { status: string; count?: number }) {
  const t = useTranslations();
  const known = status === "OVERDUE" || status === "DUE_SOON" ? status : "OK";
  return (
    <Badge tone={known === "OVERDUE" ? "danger" : known === "DUE_SOON" ? "primary" : "muted"} data-testid={`due-${known}`}>
      {count && count > 1 && known === "OVERDUE" ? t("pets.due.overdueCount", { count }) : t(`pets.dueStatus.${known}`)}
    </Badge>
  );
}

/** «Obligatoria en tu zona»: lo ha decidido el hogar, no fogarr (RF-MAS-33). */
export function RequiredBadge() {
  const t = useTranslations();
  return <Badge data-testid="required-badge">{t("pets.due.required")}</Badge>;
}

type DueFacts = Pick<UpcomingItem, "status" | "dueDate" | "dueAt" | "kind">;

/** «Vence el mié, 3 mar 2027»; una cita, con su hora. */
export function useDueText(household: Pick<HouseholdView, "id" | "timezone">): (due: DueFacts) => string {
  const t = useTranslations();
  const { day, dateTime } = useFormat(household);
  return ({ status, dueDate, dueAt, kind }) => {
    if (kind === "VISIT") return dueAt ? dateTime(dueAt) : day(dueDate);
    return t(status === "OVERDUE" ? "pets.due.since" : "pets.due.on", { date: day(dueDate) });
  };
}

/** Un próximo cuidado con su enlace; `showPet` en las listas que mezclan mascotas. */
export function DueRow({ household, due, showPet = false }: { household: Pick<HouseholdView, "id" | "timezone">; due: UpcomingItem; showPet?: boolean }) {
  const text = useDueText(household);
  return (
    <li className="flex flex-wrap items-start gap-x-3" data-testid="due-row" data-due={due.id} data-status={due.status}>
      <div className="min-w-48 flex-1">
        <InternalLink href={`/h/${household.id}${due.path}`} className="inline-flex min-h-11 items-center text-sm font-medium break-words hover:underline">
          {showPet && due.petName ? `${due.title} · ${due.petName}` : due.title}
        </InternalLink>
        <p className="text-sm text-muted">{text(due)}</p>
      </div>
      <span className="flex flex-wrap gap-1 py-1">
        {due.isRequired ? <RequiredBadge /> : null}
        <DueStatusBadge status={due.status} />
      </span>
    </li>
  );
}
