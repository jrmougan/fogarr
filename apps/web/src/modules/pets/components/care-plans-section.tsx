import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useCarePlans } from "@fogarr/module-pets/client/use-care-plans";
import type { CarePlan, PetDetail } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { CopyCarePlans } from "./copy-care-plans";
import { DueStatusBadge, RequiredBadge } from "./due";
import { useIntervalText } from "./interval-text";
import { actionLinkClass, Badge, linkClass, mayWrite, PagedList, useEnumLabel, useFormat, usePetsConfig } from "./shared";

/** Vencidas primero y, entre ellas, las obligatorias (RF-MAS-33 b); después, por fecha; sin fecha, al final. */
export const sortCarePlans = (plans: readonly CarePlan[]): CarePlan[] => {
  const rank = (plan: CarePlan) => (!plan.isActive ? 4 : plan.status === "OVERDUE" ? (plan.isRequired ? 0 : 1) : plan.nextDueDate ? 2 : 3);
  return [...plans].sort((a, b) => rank(a) - rank(b) || (a.nextDueDate ?? "").localeCompare(b.nextDueDate ?? "") || a.name.localeCompare(b.name));
};

/** Lo mismo, como ruta: a donde lleva «Hecho» en el recordatorio de la pauta (RF-NUC-175). */
export function recordPlanPath(plan: Pick<CarePlan, "id" | "kind" | "petId">): string {
  const id = encodeURIComponent(plan.id);
  if (plan.kind === "VACCINATION") return `/pets/${plan.petId}/vaccinations/new?plan=${id}`;
  if (plan.kind === "DEWORMING_INTERNAL" || plan.kind === "DEWORMING_EXTERNAL") return `/pets/${plan.petId}/dewormings/new?plan=${id}`;
  return `/pets/visits/new?pet=${plan.petId}&plan=${id}&done=true`;
}

/** «Registrar»: el formulario del registro que cumple esa pauta, con ella ya elegida. */
export function RecordPlanLink({ household, plan, className, children }: { household: HouseholdView; plan: Pick<CarePlan, "id" | "kind" | "petId" | "name">; className?: string; children?: ReactNode }) {
  const t = useTranslations();
  const params = { householdId: household.id, petId: plan.petId };
  const rest = { className: className ?? actionLinkClass, "data-testid": "care-plan-record", "aria-label": t("pets.carePlans.recordOf", { name: plan.name }) };
  const text = children ?? t("pets.carePlans.record");
  if (plan.kind === "VACCINATION") return <Link to="/h/$householdId/pets/$petId/vaccinations/new" params={params} search={{ plan: plan.id }} {...rest}>{text}</Link>;
  if (plan.kind === "DEWORMING_INTERNAL" || plan.kind === "DEWORMING_EXTERNAL") return <Link to="/h/$householdId/pets/$petId/dewormings/new" params={params} search={{ plan: plan.id }} {...rest}>{text}</Link>;
  return <Link to="/h/$householdId/pets/visits/new" params={{ householdId: household.id }} search={{ pet: plan.petId, plan: plan.id, done: true }} {...rest}>{text}</Link>;
}

function CarePlanRow({ household, pet, plan }: { household: HouseholdView; pet: PetDetail; plan: CarePlan }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const every = useIntervalText();
  const { day } = useFormat(household);
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="care-plan" data-plan={plan.id}>
      <p className="flex flex-wrap items-center gap-2">
        <Link to="/h/$householdId/pets/$petId/care-plans/$carePlanId" params={{ householdId: household.id, petId: pet.id, carePlanId: plan.id }} className={`inline-flex min-h-11 items-center font-medium break-words ${linkClass}`}>
          {plan.name}
        </Link>
        {plan.isRequired ? <RequiredBadge /> : null}
        {plan.isActive ? plan.status ? <DueStatusBadge status={plan.status} /> : null : <Badge data-testid="care-plan-inactive">{t("pets.carePlans.inactive")}</Badge>}
      </p>
      <p className="text-sm text-muted">{[label("carePlanKind", plan.kind), every(plan)].join(" · ")}</p>
      {plan.isActive ? <p className="text-sm">{plan.nextDueDate ? t("pets.carePlans.next", { date: day(plan.nextDueDate) }) : t("pets.carePlans.noNext")}</p> : null}
      {plan.isActive && mayWrite(household, pet, "pets.health.create") ? <RecordPlanLink household={household} plan={plan} /> : null}
    </li>
  );
}

/** Pautas de una mascota, con la nota de zona que haya escrito el hogar y el aviso fijo (RF-MAS-34 c). */
export function CarePlansSection({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const { settings } = usePetsConfig(household.id);
  const plans = useCarePlans(household.id, pet.id);
  const items = sortCarePlans((plans.data?.pages ?? []).flatMap((page) => page.items));
  return (
    <section className="flex flex-col gap-2" data-testid="care-plans">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("pets.carePlans.title")}</h2>
        {mayWrite(household, pet, "pets.health.create") ? (
          <Link to="/h/$householdId/pets/$petId/care-plans/new" params={{ householdId: household.id, petId: pet.id }} className={actionLinkClass} data-testid="care-plan-new">
            {t("pets.carePlans.new")}
          </Link>
        ) : null}
      </header>
      {plans.isSuccess && mayWrite(household, pet, "pets.health.create") ? <CopyCarePlans household={household} pet={pet} existing={items} /> : null}
      {settings.regionNote ? (
        <p className="rounded-card border border-border p-3 text-sm whitespace-pre-line" data-testid="region-note">
          {settings.regionNote}
        </p>
      ) : null}
      <p className="text-sm text-muted">{t("pets.common.checkRules")}</p>
      <PagedList query={plans} isEmpty={items.length === 0} empty={<p className="text-sm text-muted" data-testid="care-plans-empty">{t("pets.carePlans.empty")}</p>}>
        <ul className="flex flex-col gap-2">
          {items.map((plan) => (
            <CarePlanRow key={plan.id} household={household} pet={pet} plan={plan} />
          ))}
        </ul>
      </PagedList>
    </section>
  );
}
