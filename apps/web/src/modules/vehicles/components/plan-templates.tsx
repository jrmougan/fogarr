import { useTranslations } from "use-intl";
import { useServicePlans } from "@fogarr/module-vehicles/client/use-service-plans";
import type { VehicleFormState } from "@fogarr/module-vehicles/client/use-vehicle-form";
import { serviceTemplatesFor, type ServiceTemplate } from "@fogarr/module-vehicles/domain/service-templates";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { Card, CheckboxField, SelectField, TextField } from "@/ui";
import { Section } from "./fields";
import { useIntervalText } from "./plan-row";

/** Los mantenimientos sugeridos del alta: se eligen y se cambian sus intervalos antes de guardar (RF-VEH-15 b). */
export function TemplatePlansSection({ form }: { form: VehicleFormState }) {
  const t = useTranslations();
  const interval = useIntervalText();
  if (form.plans.length === 0) return null;
  return (
    <Section title={t("vehicles.templates.title")} testId="vehicle-templates">
      <p className="text-sm text-muted">{t("vehicles.templates.hint")}</p>
      <ul className="flex flex-col gap-3">
        {form.plans.map(({ template, selected, intervalKm, intervalMonths }) => {
          const { key } = template;
          const name = t(`vehicles.serviceTemplate.${key}`);
          return (
            <li key={key} className="flex flex-col gap-2" data-testid="template-choice" data-template={key}>
              <CheckboxField label={name} description={interval(template)} checked={selected} onChange={(event) => form.togglePlan(key, name, event.target.checked)} />
              {selected ? (
                <fieldset className="grid gap-2 pl-3 sm:grid-cols-2">
                  <legend className="sr-only">{name}</legend>
                  {form.sections.tracksOdometer ? <TextField label={t("vehicles.plans.field.intervalKm")} inputMode="numeric" autoComplete="off" value={intervalKm} onChange={(event) => form.setPlanInterval(key, { intervalKm: event.target.value })} /> : null}
                  <TextField label={t("vehicles.plans.field.intervalMonths")} inputMode="numeric" autoComplete="off" value={intervalMonths} onChange={(event) => form.setPlanInterval(key, { intervalMonths: event.target.value })} />
                </fieldset>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/** Al crear un plan: elegir uno habitual rellena el formulario, que se puede cambiar o dejar en blanco (RF-VEH-15 b y c). */
export function TemplatePicker({ householdId, vehicle, value, onPick }: { householdId: string; vehicle: VehicleDetail; value: string; onPick(template: (ServiceTemplate & { name: string }) | null): void }) {
  const t = useTranslations();
  const plans = useServicePlans(householdId, vehicle.id);
  const taken = new Set(plans.data?.items.map((plan) => plan.title.toLowerCase()));
  const templates = serviceTemplatesFor(vehicle)
    .map((template) => ({ ...template, name: t(`vehicles.serviceTemplate.${template.key}`) }))
    // Los que ya están en su plan no se vuelven a ofrecer.
    .filter((template) => template.key === value || !taken.has(template.name.toLowerCase()));
  if (templates.length === 0) return null;
  return (
    <Card>
      <SelectField
        label={t("vehicles.templates.pick")}
        hint={t("vehicles.templates.pickHint")}
        value={value}
        options={[{ value: "", label: t("vehicles.templates.custom") }, ...templates.map(({ key, name }) => ({ value: key, label: name }))]}
        onChange={(event) => onPick(templates.find((template) => template.key === event.target.value) ?? null)}
      />
    </Card>
  );
}
