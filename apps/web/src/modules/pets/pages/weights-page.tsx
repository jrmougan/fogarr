import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useWeightForm } from "@fogarr/module-pets/client/use-weight-form";
import { useCreateWeight, useRemoveWeight, useWeights } from "@fogarr/module-pets/client/use-weights";
import type { PetDetail, WeightEntry } from "@fogarr/module-pets/domain/types";
import { TextAreaField, useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, Icon } from "@/ui";
import { DateField, FormActions, WeightField } from "../components/fields";
import { LineChart } from "../components/line-chart";
import { PetScreen } from "../components/pet-screen";
import { EmptyState, ErrorNote, mayWrite, PagedList, useFormat } from "../components/shared";

function WeightForm({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const { weightUnit: unit } = useFormat(household);
  const form = useWeightForm({ petId: pet.id, unit, today });
  const create = useCreateWeight();
  const [tried, setTried] = useState(false);
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (create.isPending) return;
    const input = form.input();
    setTried(true);
    if (form.problem || !input) return;
    create.mutate(
      { householdId: household.id, ...input },
      {
        onSuccess: () => {
          form.reset();
          setTried(false);
        },
      },
    );
  }
  return (
    <form onSubmit={submit} noValidate data-testid="weight-form">
      <Card title={t("pets.weights.new")}>
        <WeightField label={t("pets.weights.weight")} unit={unit} value={form.draft.weight} required onChange={(weight) => form.set({ weight })} />
        <DateField label={t("pets.common.date")} value={form.draft.measuredOn} max={today} required onChange={(measuredOn) => form.set({ measuredOn })} />
        <TextAreaField label={t("pets.common.notes")} value={form.draft.notes} maxLength={2_000} onChange={(event) => form.set({ notes: event.target.value })} />
        <FormActions problem={tried && form.problem ? t(`pets.weights.error.${form.problem}`) : null} error={create.error} pending={create.isPending} />
        <output className="text-sm" data-testid="weight-saved">
          {create.isSuccess && !tried ? t("pets.common.saved") : null}
        </output>
      </Card>
    </form>
  );
}

function WeightTable({ household, pet, items }: { household: HouseholdView; pet: PetDetail; items: readonly WeightEntry[] }) {
  const t = useTranslations();
  const { date, weight } = useFormat(household);
  const remove = useRemoveWeight();
  const [target, setTarget] = useState<WeightEntry | null>(null);
  const close = () => {
    setTarget(null);
    remove.reset();
  };
  const removable = items.some((item) => item.canDelete);
  return (
    <>
      <table className="w-full text-left text-sm" data-testid="weights-table">
        <caption className="sr-only">{t("pets.weights.tableOf", { name: pet.name })}</caption>
        <thead>
          <tr className="border-b border-border text-muted">
            <th scope="col" className="py-2 font-medium">
              {t("pets.common.date")}
            </th>
            <th scope="col" className="py-2 text-right font-medium">
              {t("pets.weights.weight")}
            </th>
            <th scope="col" className="py-2 text-right font-medium">
              {t("pets.weights.change")}
            </th>
            {removable ? (
              <th scope="col">
                <span className="sr-only">{t("pets.common.remove")}</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} className="border-b border-border" data-testid="weight-row">
              <td className="py-2">
                <time dateTime={item.measuredOn}>{date(item.measuredOn)}</time>
                {item.notes ? <span className="block break-words text-muted">{item.notes}</span> : null}
              </td>
              <td className="py-2 text-right tabular-nums">{weight(item.weightGrams)}</td>
              <td className="py-2 text-right text-muted tabular-nums">{item.changeGrams === null ? "—" : weight(item.changeGrams, { signed: true })}</td>
              {removable ? (
                <td className="text-right">
                  {item.canDelete ? (
                    <Button variant="ghost" onClick={() => setTarget(item)} aria-label={t("pets.weights.removeOf", { date: date(item.measuredOn) })} data-testid="weight-remove">
                      <Icon name="X" />
                    </Button>
                  ) : null}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
      <ConfirmDialog
        open={target !== null}
        title={target ? t("pets.weights.removeOf", { date: date(target.measuredOn) }) : ""}
        confirmLabel={t("pets.common.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={close}
        onConfirm={() => target && remove.mutate({ householdId: household.id, weightId: target.id }, { onSuccess: close })}
      >
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </>
  );
}

function Weights({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const { date, weight } = useFormat(household);
  const weights = useWeights(household.id, pet.id);
  const items = (weights.data?.pages ?? []).flatMap((page) => page.items);
  const points = items.map((item) => ({ id: item.id, date: item.measuredOn, value: item.weightGrams })).reverse();
  return (
    <>
      {mayWrite(household, pet, "pets.weight.create") ? <WeightForm household={household} pet={pet} /> : null}
      <PagedList query={weights} isEmpty={items.length === 0} empty={<EmptyState text={t("pets.weights.empty")} testId="weights-empty" />}>
        <LineChart points={points} alt={t("pets.weights.chartOf", { name: pet.name })} formatAxis={(value) => weight(Math.round(value))} formatPoint={(point) => `${date(point.date)}: ${weight(point.value)}`} formatDate={date} testId="weights-chart" />
        <WeightTable household={household} pet={pet} items={items} />
      </PagedList>
    </>
  );
}

/** Peso (RF-MAS-06): alta rápida, gráfica y la misma serie en una tabla. */
export function WeightsPage({ household, petId }: { household: HouseholdView; petId: string }) {
  const t = useTranslations();
  return (
    <PetScreen household={household} petId={petId} title={t("pets.weights.title")} testId="weights-page">
      {(pet) => <Weights household={household} pet={pet} />}
    </PetScreen>
  );
}
