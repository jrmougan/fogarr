import { useState } from "react";
import { useTranslations } from "use-intl";
import { useDiets } from "@fogarr/module-pets/client/use-diets";
import { currentDiet, openDiet } from "@fogarr/module-pets/client/use-diet-form";
import { useSupplies } from "@fogarr/module-pets/client/use-supplies";
import type { Diet, PetDetail } from "@fogarr/module-pets/domain/types";
import { useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { DietForm } from "./diet-form";
import { DataRow, mayWrite, PagedList, useEnumLabel, useFormat } from "./shared";
import { Section } from "./fields";

function DietFacts({ household, diet }: { household: HouseholdView; diet: Diet }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date, locale } = useFormat(household);
  const portions = [
    ...(diet.dailyAmountGrams === null ? [] : [t("pets.supplies.perDay", { amount: `${new Intl.NumberFormat(locale).format(diet.dailyAmountGrams)} g` })]),
    ...(diet.mealsPerDay === null ? [] : [t("pets.diets.mealsCount", { count: diet.mealsPerDay })]),
  ].join(" · ");
  return (
    <>
      <p className="font-medium break-words">{[diet.foodName, diet.brand].filter(Boolean).join(" · ")}</p>
      <dl className="flex flex-col gap-2">
        <DataRow label={t("pets.diets.foodType")}>{label("foodType", diet.foodType)}</DataRow>
        <DataRow label={t("pets.diets.portions")}>{portions}</DataRow>
        <DataRow label={t("pets.diets.times")}>{diet.mealTimes.join(", ")}</DataRow>
        <DataRow label={t("pets.diets.dates")}>{diet.endDate === null ? t("pets.diets.since", { from: date(diet.startDate) }) : t("pets.diets.between", { from: date(diet.startDate), to: date(diet.endDate) })}</DataRow>
        <DataRow label={t("pets.entity.supply")}>{diet.supplyName}</DataRow>
        <DataRow label={t("pets.common.notes")}>{diet.notes}</DataRow>
      </dl>
    </>
  );
}

/** Lo que come (RF-MAS-90): la dieta de hoy, «Cambiar de dieta» y las demás. */
export function DietSection({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const manage = mayWrite(household, pet, "pets.supply.manage");
  const diets = useDiets(household.id, pet.id);
  const supplies = useSupplies(household.id, { petId: pet.id, enabled: manage && can(household, "pets.supply.read") });
  const [form, setForm] = useState<"new" | Diet | null>(null);
  const items = (diets.data?.pages ?? []).flatMap((page) => page.items);
  const current = currentDiet(items, today);
  const others = items.filter((diet) => diet !== current);
  const options = (supplies.data?.pages ?? []).flatMap((page) => page.items);

  const edit = (diet: Diet) =>
    diet.canUpdate ? (
      <Button variant="secondary" className="self-start" onClick={() => setForm(diet)} data-testid="diet-edit">
        {t("pets.common.edit")}
      </Button>
    ) : null;
  return (
    <section className="flex flex-col gap-3" data-testid="diet-section">
      <h2 className="text-base font-semibold">{t("pets.diets.title")}</h2>
      {form ? (
        <DietForm household={household} pet={pet} supplies={options} {...(form === "new" ? {} : { diet: form })} closes={form === "new" ? openDiet(items) : null} onDone={() => setForm(null)} />
      ) : (
        <>
          <PagedList query={diets} isEmpty={items.length === 0} empty={<p className="text-sm text-muted">{t("pets.diets.empty")}</p>}>
            {current ? (
              <div data-testid="diet-current">
                <Card>
                  <DietFacts household={household} diet={current} />
                  {edit(current)}
                </Card>
              </div>
            ) : (
              <p className="text-sm text-muted">{t("pets.diets.noCurrent")}</p>
            )}
            {others.length > 0 ? (
              <Section title={t("pets.diets.others", { count: others.length })} testId="diet-history">
                <ul className="flex flex-col gap-4">
                  {others.map((diet) => (
                    <li key={diet.id} className="flex flex-col gap-2 border-t border-border pt-3 first:border-t-0 first:pt-0" data-testid="diet-row">
                      <DietFacts household={household} diet={diet} />
                      {edit(diet)}
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}
          </PagedList>
          {manage && diets.isSuccess ? (
            <Button variant="secondary" className="self-start" onClick={() => setForm("new")} data-testid="diet-change">
              {t(openDiet(items) ? "pets.diets.change" : "pets.diets.new")}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
