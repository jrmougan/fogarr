import { useState } from "react";
import { useTranslations } from "use-intl";
import { useCarePlan, useRemoveCarePlan, useUpdateCarePlan } from "@fogarr/module-pets/client/use-care-plans";
import type { CarePlan, PetDetail } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { CarePlanForm } from "../components/care-plan-form";
import { RecordPlanLink } from "../components/care-plans-section";
import { useIntervalText } from "../components/interval-text";
import { RemoveRecord } from "../components/cost";
import { DueStatusBadge, RequiredBadge } from "../components/due";
import { ReadOnlyNote } from "../components/page";
import { PetScreen } from "../components/pet-screen";
import { Badge, DataRow, ErrorNote, Loaded, mayWrite, useEnumLabel, useFormat } from "../components/shared";

export interface PetRecordPageProps {
  household: HouseholdView;
  petId: string;
  /** Vuelve a la ficha, a «Salud», con el aviso de guardado. */
  onSaved(): void;
  /** Vuelve sin aviso. */
  onClose(): void;
}

export function CarePlanNewPage({ household, petId, onSaved, onClose }: PetRecordPageProps) {
  const t = useTranslations();
  return (
    <PetScreen household={household} petId={petId} tab="health" title={t("pets.carePlans.new")} testId="care-plan-new-page">
      {(pet) => (mayWrite(household, pet, "pets.health.create") ? <CarePlanForm household={household} pet={pet} onSaved={onSaved} onCancel={onClose} /> : <ReadOnlyNote />)}
    </PetScreen>
  );
}

function Detail({ household, pet, plan, onSaved, onClose }: { household: HouseholdView; pet: PetDetail; plan: CarePlan } & Pick<PetRecordPageProps, "onSaved" | "onClose">) {
  const t = useTranslations();
  const label = useEnumLabel();
  const every = useIntervalText();
  const { date, day } = useFormat(household);
  const [editing, setEditing] = useState(false);
  const update = useUpdateCarePlan();
  const remove = useRemoveCarePlan();
  const target = { householdId: household.id, carePlanId: plan.id };
  if (editing) return <CarePlanForm household={household} pet={pet} plan={plan} onSaved={onSaved} onCancel={() => setEditing(false)} />;
  return (
    <>
      <Card>
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-semibold break-words">{plan.name}</span>
          {plan.isRequired ? <RequiredBadge /> : null}
          {plan.isActive ? plan.status ? <DueStatusBadge status={plan.status} /> : null : <Badge>{t("pets.carePlans.inactive")}</Badge>}
        </p>
        <p className="text-sm font-medium" data-testid="next-due">
          {plan.nextDueDate ? t("pets.carePlans.next", { date: day(plan.nextDueDate) }) : t("pets.carePlans.noNext")}
        </p>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("pets.carePlans.kind")}>{label("carePlanKind", plan.kind)}</DataRow>
          <DataRow label={t("pets.carePlans.interval")}>{every(plan)}</DataRow>
          <DataRow label={t("pets.carePlans.lastDone")}>{plan.lastDoneOn ? date(plan.lastDoneOn) : null}</DataRow>
          <DataRow label={t("pets.carePlans.manualDueDate")}>{plan.isDueDateManual ? t("pets.carePlans.manualOn") : null}</DataRow>
          <DataRow label={t("pets.common.notes")}>{plan.notes}</DataRow>
        </dl>
        <p className="text-sm text-muted">{t("pets.common.checkRules")}</p>
      </Card>
      <div className="flex flex-wrap gap-2">
        {plan.isActive && mayWrite(household, pet, "pets.health.create") ? (
          <Button asChild>
            <RecordPlanLink household={household} plan={plan} className="" />
          </Button>
        ) : null}
        {plan.canUpdate ? (
          <>
            <Button variant="secondary" onClick={() => setEditing(true)} data-testid="record-edit">
              {t("pets.common.edit")}
            </Button>
            <Button variant="secondary" disabled={update.isPending} onClick={() => update.mutate({ ...target, isActive: !plan.isActive })} data-testid="care-plan-toggle">
              {t(plan.isActive ? "pets.carePlans.deactivate" : "pets.carePlans.activate")}
            </Button>
          </>
        ) : null}
      </div>
      <ErrorNote error={update.error} />
      {plan.canDelete ? <RemoveRecord title={t("pets.carePlans.removeTitle", { name: plan.name })} description={t("pets.carePlans.removeHint")} pending={remove.isPending} error={remove.error} onRemove={() => remove.mutate(target, { onSuccess: onClose })} /> : null}
    </>
  );
}

export function CarePlanPage({ carePlanId, ...props }: PetRecordPageProps & { carePlanId: string }) {
  const t = useTranslations();
  const plan = useCarePlan(props.household.id, carePlanId);
  return (
    <PetScreen household={props.household} petId={props.petId} tab="health" title={t("pets.entity.carePlan")} testId="care-plan-page">
      {(pet) => (
        <Loaded query={plan} notFound={t("pets.common.recordMissing")}>
          {(data) => <Detail {...props} pet={pet} plan={data} />}
        </Loaded>
      )}
    </PetScreen>
  );
}
