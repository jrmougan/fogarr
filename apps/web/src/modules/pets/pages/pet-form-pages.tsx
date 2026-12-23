import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateCarePlan } from "@fogarr/module-pets/client/use-care-plans";
import { carePlanCreateInput, useCarePlanForm, type CarePlanDraft } from "@fogarr/module-pets/client/use-care-plan-form";
import { petCreateInput, petUpdateInput, usePetForm, type PetProblem } from "@fogarr/module-pets/client/use-pet-form";
import { useCreatePet, useUpdatePet } from "@fogarr/module-pets/client/use-pets";
import type { PetDetail, PetStatus } from "@fogarr/module-pets/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { CarePlanBasics, NextDue } from "../components/care-plan-form";
import { FormActions, Section } from "../components/fields";
import { useIntervalText } from "../components/interval-text";
import { PetsPage, ReadOnlyNote } from "../components/page";
import { AboutFields, BasicFields, HealthFields, IdentificationFields, PeopleFields, PhotoField } from "../components/pet-fields";
import { PetScreen } from "../components/pet-screen";
import { mayDo, useEnumLabel, usePetsConfig } from "../components/shared";
import { RemovePetSection } from "../components/remove-pet-section";
import { StatusSection } from "../components/status-section";

const STEPS = [1, 2, 3] as const;
type Step = (typeof STEPS)[number];
/** Los campos del segundo paso: sus problemas no dejan salir de él. */
const STEP_2: readonly PetProblem[] = ["microchipNumber", "microchipDate"];

/** Una pauta propia en el alta. Nace vacía: ni nombres ni periodicidades sugeridos (RF-MAS-32 e). */
function NewPlan({ household, onAdd, onCancel }: { household: HouseholdView; onAdd(draft: CarePlanDraft): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { settings } = usePetsConfig(household.id);
  const form = useCarePlanForm({ today, leadTimeDays: settings.defaultLeadTimeDays });
  const [tried, setTried] = useState(false);
  return (
    <Card title={t("pets.carePlans.new")}>
      <CarePlanBasics form={form} today={today} />
      <NextDue household={household} date={form.nextDueDate} />
      {tried && form.problem ? (
        <p role="alert" className="text-sm text-danger">
          {t(`pets.carePlans.error.${form.problem}`)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => (form.problem ? setTried(true) : onAdd(form.draft))} data-testid="pet-plan-add">
          {t("pets.form.keepPlan")}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      </div>
    </Card>
  );
}

/** Alta en tres pasos (flujo A): solo el nombre y la especie son obligatorios; se puede guardar en cualquiera. */
export function PetNewPage({ household, onSaved, onCancel }: { household: HouseholdView; onSaved(petId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const every = useIntervalText();
  const today = useToday(household.timezone);
  const form = usePetForm({ today });
  const [step, setStep] = useState<Step>(1);
  const [plans, setPlans] = useState<readonly CarePlanDraft[]>([]);
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState<PetProblem | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  // Si falla una pauta, la mascota ya existe: reintentar no puede crear otra.
  const [createdId, setCreatedId] = useState<string | null>(null);
  const createPet = useCreatePet();
  const createPlan = useCreateCarePlan();
  const canPlan = mayDo(household, "pets.health.create");
  const last = canPlan ? 3 : 2;

  /** ¿Se puede salir de este paso hacia delante? */
  function check(): boolean {
    const found = form.problem;
    const blocks = found !== null && (step === 1 ? !STEP_2.includes(found) : true);
    setProblem(blocks ? found : null);
    if (blocks) setStep(STEP_2.includes(found) ? 2 : 1);
    return !blocks;
  }

  async function save(): Promise<void> {
    if (saving || !check()) return;
    setSaving(true);
    setError(null);
    try {
      const petId = createdId ?? (await createPet.mutateAsync({ householdId: household.id, ...petCreateInput(form.draft) })).id;
      setCreatedId(petId);
      for (const plan of plans) {
        await createPlan.mutateAsync({ householdId: household.id, ...carePlanCreateInput(plan, petId) });
        setPlans((current) => current.filter((item) => item !== plan));
      }
      onSaved(petId);
    } catch (failure) {
      setError(failure);
    } finally {
      setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (step < last) {
      if (check()) setStep(step === 1 ? 2 : 3);
    } else void save();
  }

  const exists = createdId !== null;
  return (
    <PetsPage household={household} title={t("pets.form.newTitle")} back="home" testId="pet-new-page">
      <p className="text-sm text-muted" aria-live="polite" data-testid="pet-step">
        {t("pets.form.step", { step, total: last, title: t(`pets.form.stepTitle.${step}`) })}
      </p>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {step === 1 ? (
          <Card>
            <PhotoField form={form} household={household} />
            <BasicFields form={form} today={today} />
          </Card>
        ) : null}
        {step === 2 ? (
          <Card title={t("pets.form.identification")}>
            <p className="text-sm text-muted">{t("pets.form.optionalStep")}</p>
            <IdentificationFields form={form} today={today} />
          </Card>
        ) : null}
        {step === 3 ? (
          <>
            <Card title={t("pets.carePlans.title")}>
              <p className="text-sm text-muted">{t("pets.form.plansHint")}</p>
              <p className="text-sm text-muted">{t("pets.common.checkRules")}</p>
              {plans.length > 0 ? (
                <ul className="flex flex-col gap-2" data-testid="pet-plans">
                  {plans.map((plan, index) => (
                    <li key={`${index}:${plan.name}`} className="flex items-center gap-2 text-sm">
                      <span className="min-w-0 flex-1 break-words">
                        {plan.name} · {label("carePlanKind", plan.kind)} · {every({ intervalValue: Number(plan.interval), intervalUnit: plan.unit })}
                      </span>
                      <Button variant="ghost" onClick={() => setPlans((current) => current.filter((item) => item !== plan))} aria-label={t("pets.files.removeOf", { name: plan.name })}>
                        <Icon name="X" />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {adding ? null : (
                <Button variant="secondary" className="self-start" onClick={() => setAdding(true)} data-testid="pet-plan-new">
                  {t("pets.carePlans.new")}
                </Button>
              )}
            </Card>
            {adding ? (
              <NewPlan
                household={household}
                onAdd={(plan) => {
                  setPlans((current) => [...current, plan]);
                  setAdding(false);
                }}
                onCancel={() => setAdding(false)}
              />
            ) : null}
          </>
        ) : null}
        {exists && error ? <p className="text-sm">{t("pets.form.createdButPlans")}</p> : null}
        <FormActions problem={problem ? t(`pets.form.error.${problem}`) : null} error={error} pending={saving || adding} label={t(step < last ? "pets.form.next" : "common.save")} onCancel={() => (createdId ? onSaved(createdId) : onCancel())} />
        <div className="flex flex-wrap gap-2">
          {step > 1 && !exists ? (
            <Button variant="ghost" onClick={() => setStep(step === 3 ? 2 : 1)} disabled={saving} data-testid="pet-step-back">
              {t("pets.form.back")}
            </Button>
          ) : null}
          {step < last ? (
            <Button variant="ghost" onClick={() => void save()} disabled={saving} data-testid="pet-save-now">
              {t("pets.form.saveNow")}
            </Button>
          ) : null}
        </div>
      </form>
    </PetsPage>
  );
}

function EditForm({ household, pet, onSaved, onCancel }: { household: HouseholdView; pet: PetDetail; onSaved(): void; onCancel(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const form = usePetForm({ today, pet });
  const update = useUpdatePet();
  const [tried, setTried] = useState(false);
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (update.isPending) return;
    setTried(true);
    if (form.problem) return;
    const changes = petUpdateInput(form.draft, pet);
    if (Object.keys(changes).length === 0) onCancel();
    else update.mutate({ householdId: household.id, petId: pet.id, ...changes }, { onSuccess: onSaved });
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="pet-edit-form">
      <Card>
        <PhotoField form={form} household={household} />
        <BasicFields form={form} today={today} />
        <AboutFields form={form} today={today} />
      </Card>
      <Section title={t("pets.form.identification")} open testId="pet-edit-identification">
        <IdentificationFields form={form} today={today} />
      </Section>
      <Section title={t("pets.form.health")} open>
        <HealthFields form={form} />
      </Section>
      <Section title={t("pets.form.people")} open>
        <PeopleFields form={form} household={household} />
      </Section>
      <FormActions problem={tried && form.problem ? t(`pets.form.error.${form.problem}`) : null} error={update.error} pending={update.isPending} onCancel={onCancel} />
    </form>
  );
}

/** Edición de la ficha y, aparte, el cambio de estado y el borrado definitivo. */
export function PetEditPage({ household, petId, onSaved, onCancel, onStatus, onRemoved }: { household: HouseholdView; petId: string; onSaved(): void; onCancel(): void; onStatus(status: PetStatus): void; onRemoved?(): void }) {
  const t = useTranslations();
  return (
    <PetScreen household={household} petId={petId} title={t("pets.form.editTitle")} testId="pet-edit-page">
      {(pet) =>
        mayDo(household, "pets.pet.update") ? (
          <>
            <EditForm key={pet.id} household={household} pet={pet} onSaved={onSaved} onCancel={onCancel} />
            <StatusSection household={household} pet={pet} onChanged={onStatus} />
            <RemovePetSection household={household} pet={pet} onRemoved={() => onRemoved?.()} />
          </>
        ) : (
          <ReadOnlyNote />
        )
      }
    </PetScreen>
  );
}
