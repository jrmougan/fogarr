import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { Member } from "@fogarr/core/contract";
import { ANALYTICS_DEFAULT_MONTHS, ANALYTICS_MAX_MONTHS, analyticsRange } from "@fogarr/module-expenses/domain/analytics";
import { addMonths, type Month } from "@fogarr/module-expenses/domain/budgets";
import { Button, SelectField, TextField } from "@/ui";
import { ANALYTICS_PRESETS, type AnalyticsSearch } from "../pages/analytics-search";

const CUSTOM = "custom";

/** Dos meses y «Ver estos meses»: no se pide nada hasta pulsarlo, para no consultar rangos a medio teclear. */
function MonthsForm({ initial, currentMonth, onApply }: { initial: { from: Month; to: Month }; currentMonth: Month; onApply(range: { from: Month; to: Month }): void }) {
  const t = useTranslations();
  const [range, setRange] = useState(initial);
  const [invalid, setInvalid] = useState(false);
  // Si llega otro rango por la URL (atrás, un enlace), los campos lo siguen, sin volver a montarse: no se pierde el foco.
  const [shown, setShown] = useState(initial);
  if (shown.from !== initial.from || shown.to !== initial.to) {
    setShown(initial);
    setRange(initial);
    setInvalid(false);
  }
  const change = (next: Partial<typeof range>) => {
    setInvalid(false);
    setRange((current) => ({ ...current, ...next }));
  };
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const valid = analyticsRange(currentMonth, range.from.trim(), range.to.trim());
    setInvalid(valid === null);
    if (valid) onApply(valid);
  }
  // Donde el navegador no tiene selector de mes, el campo es de texto y se escribe «AAAA-MM».
  const month = { type: "month", required: true, placeholder: t("expenses.analytics.monthPlaceholder"), "aria-invalid": invalid || undefined } as const;
  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="analytics-range">
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={t("expenses.analytics.from")} value={range.from} onChange={(event) => change({ from: event.target.value })} {...month} />
        <TextField label={t("expenses.analytics.to")} value={range.to} onChange={(event) => change({ to: event.target.value })} {...month} />
      </div>
      {invalid ? (
        <p role="alert" className="text-sm text-danger">
          {t("expenses.analytics.rangeInvalid", { max: ANALYTICS_MAX_MONTHS })}
        </p>
      ) : null}
      <Button type="submit" variant="secondary" className="self-start">
        {t("expenses.analytics.apply")}
      </Button>
    </form>
  );
}

/** Periodo y persona de la analítica (RF-GAS-55 CA2). Sin `members` no hay selector de persona (hogar personal). */
export function AnalyticsFilters({ search, currentMonth, members, selfMemberId, onSearch }: { search: AnalyticsSearch; currentMonth: Month; members: readonly Member[] | null; selfMemberId: string; onSearch(search: AnalyticsSearch): void }) {
  const t = useTranslations();
  const fromUrl = search.from && search.to ? { from: search.from, to: search.to } : null;
  const [choosing, setChoosing] = useState(false);
  const custom = choosing || fromUrl !== null;
  const months = search.months ?? ANALYTICS_DEFAULT_MONTHS;
  const person = search.member ? { member: search.member } : {};
  const selected = search.member ?? selfMemberId;

  return (
    <section aria-label={t("expenses.analytics.filters")} className="flex flex-col gap-3" data-testid="analytics-filters">
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label={t("expenses.analytics.period")}
          value={custom ? CUSTOM : String(months)}
          onChange={(event) => {
            const value = event.target.value;
            setChoosing(value === CUSTOM);
            if (value === CUSTOM) return;
            onSearch({ ...(Number(value) === ANALYTICS_DEFAULT_MONTHS ? {} : { months: Number(value) }), ...person });
          }}
          options={[...ANALYTICS_PRESETS.map((count) => ({ value: String(count), label: t("expenses.analytics.periodLast", { count }) })), { value: CUSTOM, label: t("expenses.analytics.periodCustom") }]}
        />
        {members && members.length > 1 ? (
          <SelectField
            label={t("expenses.analytics.member")}
            value={selected}
            onChange={(event) => {
              const { member: _member, ...period } = search;
              onSearch({ ...period, ...(event.target.value === selfMemberId ? {} : { member: event.target.value }) });
            }}
            options={[
              // Un enlace con alguien que no es del hogar: el desplegable no finge que está elegido otro.
              ...(members.some((member) => member.id === selected) ? [] : [{ value: selected, label: t("expenses.detail.unknownMember") }]),
              ...members.map((member) => ({
                value: member.id,
                label: member.id === selfMemberId ? t("expenses.analytics.memberSelf", { name: member.displayName }) : member.status === "ACTIVE" ? member.displayName : t("expenses.form.formerMember", { name: member.displayName }),
              })),
            ]}
          />
        ) : null}
      </div>
      {custom ? (
        <MonthsForm
          initial={fromUrl ?? { from: addMonths(currentMonth, 1 - months), to: currentMonth }}
          currentMonth={currentMonth}
          onApply={(range) => {
            setChoosing(false);
            onSearch({ ...range, ...person });
          }}
        />
      ) : null}
    </section>
  );
}
