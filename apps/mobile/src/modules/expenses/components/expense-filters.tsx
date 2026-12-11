import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useTranslations } from "use-intl";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { isFilteredSearch, searchDateInput } from "@fogarr/module-expenses/domain/expense-search";
import { EXPENSE_PERIODS, periodOf, periodRange } from "@fogarr/module-expenses/domain/periods";
import type { ExpenseSearch } from "@fogarr/module-expenses/domain/types";
import { Field } from "@/core/components";
import { Button, Chip, Text, useTheme } from "@/ui";

interface Option {
  id: string;
  label: string;
}

interface ExpenseFiltersProps {
  search: ExpenseSearch;
  onChange(search: ExpenseSearch): void;
  categories: readonly { id: string; name: string; emoji: string }[];
  tags: readonly { id: string; name: string }[];
  /** Quién pudo pagar; con uno solo (hogar personal) no se ofrece. */
  members: readonly { id: string; displayName: string }[];
  /** «Hoy» en la zona del hogar, para los periodos rápidos; sin él no se ofrecen. */
  today: PlainDate | null;
}

/** Una fila de fichas de selección única con «Todas» al principio; desplazable en horizontal. */
function ChoiceRow({ label, options, value, onChange, testID }: { label: string; options: Option[]; value: string | undefined; onChange(value: string | undefined): void; testID: string }) {
  const t = useTranslations();
  const { spacing } = useTheme();
  return (
    <View style={{ gap: spacing.xs }}>
      <Text variant="muted">{label}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }} testID={testID}>
        <Chip label={t("expenses.home.all")} selected={value === undefined} onPress={() => onChange(undefined)} testID={`${testID}-all`} />
        {options.map((option) => (
          <Chip key={option.id} label={option.label} selected={value === option.id} onPress={() => onChange(value === option.id ? undefined : option.id)} testID={`${testID}-${option.id}`} />
        ))}
      </ScrollView>
    </View>
  );
}

/**
 * «Desde» o «Hasta» tecleados como `AAAA-MM-DD` (sin selector de fecha nativo, como el alta).
 * Solo se aplica una fecha completa y válida, o el campo vacío; si un periodo rápido cambia la
 * fecha desde fuera, el campo pasa a enseñarla.
 */
function DateFilter({ label, value, onChange, testID }: { label: string; value: string | undefined; onChange(value: string | undefined): void; testID: string }) {
  const t = useTranslations();
  const [text, setText] = useState(value ?? "");
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    if (searchDateInput(text).value !== value) setText(value ?? "");
  }
  const parsed = searchDateInput(text);
  return (
    <View style={{ flex: 1 }}>
      <Field
        label={label}
        value={text}
        placeholder={t("expenses.app.datePlaceholder")}
        keyboardType="numbers-and-punctuation"
        maxLength={10}
        invalid={parsed.invalid}
        onChangeText={(next) => {
          setText(next);
          const result = searchDateInput(next);
          if (!result.invalid && result.value !== value) onChange(result.value);
        }}
        testID={testID}
      />
      {parsed.invalid ? (
        <Text variant="danger" testID={`${testID}-invalid`}>
          {t("expenses.app.dateInvalid")}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Filtros de la cronología de Gastos en la aplicación (RF-GAS-07): texto, categoría, etiqueta,
 * quién pagó, periodo o fechas y «Con ticket». Son los mismos filtros que la web, en el estado
 * de la pantalla en lugar de la URL; los aplica el servidor con los mismos parámetros
 * (`expenseFiltersFromSearch`). Plegados por defecto para no tapar la cronología.
 */
export function ExpenseFilters({ search, onChange, categories, tags, members, today }: ExpenseFiltersProps) {
  const t = useTranslations();
  const { spacing } = useTheme();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(search.q ?? "");
  const [shownQ, setShownQ] = useState(search.q);
  // Si el texto cambia desde fuera («Quitar filtros»), la caja parte del valor nuevo.
  if (shownQ !== search.q) {
    setShownQ(search.q);
    setText(search.q ?? "");
  }
  const filtered = isFilteredSearch(search);
  // «Desde» y «Hasta» son un solo filtro (el periodo): «Este mes» cuenta como uno.
  const active = Object.entries(search).filter(([key, value]) => value !== undefined && key !== "to").length + (search.from === undefined && search.to !== undefined ? 1 : 0);
  const set = (patch: Partial<ExpenseSearch>) => onChange({ ...search, ...patch });
  const submitText = () => set({ q: text.trim().slice(0, 200) || undefined });
  const period = today ? periodOf(search, today) : null;
  const custom = period === null && (search.from !== undefined || search.to !== undefined);

  return (
    <View style={{ gap: spacing.sm }} testID="expense-filters">
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, alignItems: "center" }}>
        <Button label={t(open ? "expenses.app.filtersHide" : "expenses.app.filters")} variant="secondary" onPress={() => setOpen(!open)} testID="expense-filters-toggle" />
        {filtered ? (
          <>
            <Text variant="muted" testID="expense-filters-count">
              {t("expenses.app.filtersActive", { count: active })}
            </Text>
            <Button label={t("expenses.home.clear")} variant="secondary" onPress={() => onChange({})} testID="expense-filters-clear" />
          </>
        ) : null}
      </View>
      {open ? (
        <View style={{ gap: spacing.md }}>
          <View style={{ gap: spacing.xs }}>
            <Field label={t("expenses.home.search")} value={text} onChangeText={setText} onSubmitEditing={submitText} returnKeyType="search" maxLength={200} testID="expense-filter-q" />
            <Button label={t("expenses.home.searchAction")} variant="secondary" onPress={submitText} testID="expense-filter-q-submit" />
          </View>
          <ChoiceRow
            label={t("expenses.home.category")}
            options={categories.map((category) => ({ id: category.id, label: `${category.emoji} ${category.name}` }))}
            value={search.category}
            onChange={(category) => set({ category })}
            testID="expense-filter-category"
          />
          {tags.length > 0 ? (
            <ChoiceRow label={t("expenses.home.tag")} options={tags.map((tag) => ({ id: tag.id, label: tag.name }))} value={search.tag} onChange={(tag) => set({ tag })} testID="expense-filter-tag" />
          ) : null}
          {members.length > 1 ? (
            <ChoiceRow
              label={t("expenses.home.payer")}
              options={members.map((member) => ({ id: member.id, label: member.displayName }))}
              value={search.payer}
              onChange={(payer) => set({ payer })}
              testID="expense-filter-payer"
            />
          ) : null}
          {today ? (
            <View style={{ gap: spacing.xs }}>
              <Text variant="muted">{t("expenses.home.period")}</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }} testID="expense-filter-period">
                <Chip label={t("expenses.home.all")} selected={search.from === undefined && search.to === undefined} onPress={() => set({ from: undefined, to: undefined })} testID="expense-filter-period-all" />
                {EXPENSE_PERIODS.map((value) => (
                  <Chip key={value} label={t(`expenses.home.periods.${value}`)} selected={period === value} onPress={() => set(periodRange(value, today))} testID={`expense-filter-period-${value}`} />
                ))}
                {custom ? <Chip label={t("expenses.home.periods.range")} selected onPress={() => undefined} testID="expense-filter-period-range" /> : null}
              </ScrollView>
            </View>
          ) : null}
          <View style={{ flexDirection: "row", gap: spacing.sm }}>
            <DateFilter label={t("expenses.home.from")} value={search.from} onChange={(from) => set({ from })} testID="expense-filter-from" />
            <DateFilter label={t("expenses.home.to")} value={search.to} onChange={(to) => set({ to })} testID="expense-filter-to" />
          </View>
          <View style={{ flexDirection: "row" }}>
            <Chip label={t("expenses.home.withReceipt")} selected={search.receipt === "yes"} onPress={() => set({ receipt: search.receipt === "yes" ? undefined : "yes" })} testID="expense-filter-receipt" />
          </View>
        </View>
      ) : null}
    </View>
  );
}
