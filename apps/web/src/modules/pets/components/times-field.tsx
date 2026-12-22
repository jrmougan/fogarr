import { useTranslations } from "use-intl";
import { Button, Icon, TextField } from "@/ui";

/** Horas del día de una pauta o de una rutina: una casilla por hora, con añadir y quitar. */
export function TimesField({ legend, hint, form }: { legend: string; hint?: string; form: { draft: { times: string[] }; canAddTime: boolean; setTime(index: number, time: string): void; addTime(): void; removeTime(index: number): void } }) {
  const t = useTranslations();
  const { times } = form.draft;
  return (
    <fieldset className="flex flex-col gap-2" data-testid="times-field">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      {hint ? <p className="text-sm text-muted">{hint}</p> : null}
      {times.map((time, index) => (
        // Las horas no tienen identidad propia: su posición es la clave.
        // oxlint-disable-next-line react/no-array-index-key
        <div key={index} className="flex items-end gap-2">
          <div className="flex-1">
            <TextField label={t("pets.care.timeNumber", { number: index + 1 })} type="time" value={time} required onChange={(event) => form.setTime(index, event.target.value)} />
          </div>
          {times.length > 1 ? (
            <Button variant="ghost" aria-label={t("pets.care.removeTime", { number: index + 1 })} onClick={() => form.removeTime(index)}>
              <Icon name="X" />
            </Button>
          ) : null}
        </div>
      ))}
      {form.canAddTime ? (
        <Button variant="secondary" className="self-start" onClick={form.addTime} data-testid="add-time">
          <Icon name="Plus" />
          {t("pets.care.addTime")}
        </Button>
      ) : null}
    </fieldset>
  );
}
