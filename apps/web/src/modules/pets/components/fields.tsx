import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import type { PetWeightUnit } from "@fogarr/module-pets/domain/settings";
import { parseWeight } from "@fogarr/module-pets/client/number-text";
import { Button, TextField } from "@/ui";
import { useErrorText } from "./shared";

export function DateField({ label, hint, value, onChange, min, max, required = false, disabled = false }: { label: string; hint?: string | undefined; value: string; onChange(date: string): void; min?: string | undefined; max?: string | undefined; required?: boolean; disabled?: boolean }) {
  return <TextField label={label} type="date" value={value} required={required} disabled={disabled} onChange={(event) => onChange(event.target.value)} {...(min ? { min } : {})} {...(max ? { max } : {})} {...(hint ? { hint } : {})} />;
}

/** Peso en la unidad del hogar, con hasta tres decimales. Vacío no es un error aquí: lo dice el formulario. */
export function WeightField({ label, unit, value, onChange, required = false }: { label: string; unit: PetWeightUnit; value: string; onChange(text: string): void; required?: boolean }) {
  const t = useTranslations();
  const invalid = value.trim() !== "" && parseWeight(value, unit) === null;
  return <TextField label={`${label} (${unit})`} value={value} inputMode="decimal" autoComplete="off" required={required} onChange={(event) => onChange(event.target.value)} {...(invalid ? { hint: t("pets.common.invalidWeight"), "aria-invalid": true as const } : {})} />;
}

/** Parte plegada de un formulario o de una ficha. */
export function Section({ title, open = false, children, testId }: { title: string; open?: boolean; children: ReactNode; testId?: string }) {
  return (
    <details open={open} className="rounded-card border border-border bg-surface" data-testid={testId}>
      <summary className="flex min-h-11 cursor-pointer items-center px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-primary">{title}</summary>
      <div className="flex flex-col gap-3 px-4 pt-1 pb-4">{children}</div>
    </details>
  );
}

/** Pie de un formulario: el primer problema (o el error del servidor), guardar y cancelar. */
export function FormActions({ problem, error, pending, label, onCancel }: { problem?: string | null; error?: unknown; pending: boolean; label?: string; onCancel?: () => void }) {
  const t = useTranslations();
  const text = useErrorText();
  const message = problem ?? (error ? text(error) : null);
  return (
    <>
      {message ? (
        <p role="alert" className="text-sm text-danger" data-testid="pets-form-error">
          {message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {label ?? t("common.save")}
        </Button>
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={pending}>
            {t("common.cancel")}
          </Button>
        ) : null}
      </div>
    </>
  );
}
