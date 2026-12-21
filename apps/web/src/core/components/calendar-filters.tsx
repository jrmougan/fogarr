import { useTranslations } from "use-intl";
import { toggleCalendarSource, type CalendarSource } from "@fogarr/core/kernel";
import { Button, CheckboxField, Icon } from "@/ui";
import type { CalendarSourceInfo } from "./calendar-sources";

/**
 * Filtros de la agenda (RF-NUC-102): fuentes (núcleo y módulos activos; ninguna marcada es
 * «Todo») y «Solo lo mío». No guardan estado: lo que cambian va a la URL.
 */
export function CalendarFilters({
  sources,
  selected,
  mine,
  onSources,
  onMine,
}: {
  sources: readonly CalendarSourceInfo[];
  selected: readonly CalendarSource[];
  mine: boolean;
  onSources(next: string | undefined): void;
  onMine(next: boolean): void;
}) {
  const t = useTranslations();
  const available = sources.map((source) => source.id);
  return (
    <div className="flex flex-col gap-3" data-testid="calendar-filters">
      {sources.length > 1 ? (
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">{t("core.calendar.filter.sources")}</legend>
          <Button variant={selected.length === 0 ? "primary" : "secondary"} aria-pressed={selected.length === 0} onClick={() => onSources(undefined)} data-testid="calendar-source-all">
            {t("core.calendar.filter.all")}
          </Button>
          {sources.map((source) => {
            const on = selected.includes(source.id);
            return (
              <Button
                key={source.id}
                variant={on ? "primary" : "secondary"}
                aria-pressed={on}
                onClick={() => onSources(toggleCalendarSource(selected, source.id, available))}
                data-testid="calendar-source"
                data-source={source.id}
              >
                <Icon name={source.icon} />
                {t(source.nameKey)}
              </Button>
            );
          })}
        </fieldset>
      ) : null}
      <CheckboxField
        label={t("core.calendar.filter.mine")}
        description={t("core.calendar.filter.mineHint")}
        checked={mine}
        onChange={(event) => onMine(event.target.checked)}
        className="self-start"
        data-testid="calendar-mine"
      />
    </div>
  );
}
