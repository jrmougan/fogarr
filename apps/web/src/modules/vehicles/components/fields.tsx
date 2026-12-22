import { useEffect, useRef, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import type { Vehicle } from "@fogarr/module-vehicles/domain/types";
import { Button, TextField } from "@/ui";
import { parseCents, parseKm } from "./numbers";
import { useCurrency, useErrorText, useFormat } from "./shared";

/** Lo que se ha escrito no vale: el motivo, en el sitio de la ayuda. */
const invalid = (message: string | null | undefined) => (message ? { hint: message, "aria-invalid": true as const } : {});

/** Importe en la moneda del hogar. Vacío no es un error: si hace falta, lo dice el formulario al guardar. */
export function AmountField({ householdId, label, hint, value, onChange, required = false, disabled = false }: { householdId: string; label?: string; hint?: string | undefined; value: string; onChange(text: string): void; required?: boolean; disabled?: boolean }) {
  const t = useTranslations();
  const currency = useCurrency(householdId);
  return (
    <TextField
      label={`${label ?? t("vehicles.common.amount")}${currency ? ` (${currency})` : ""}`}
      value={value}
      inputMode="decimal"
      autoComplete="off"
      required={required}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      {...(hint ? { hint } : {})}
      {...invalid(value.trim() !== "" && parseCents(value) === null ? t("core.costs.problem.INVALID_AMOUNT") : null)}
    />
  );
}

export function DateField({ label, hint, value, onChange, min, max, required = false, disabled = false }: { label: string; hint?: string | undefined; value: string; onChange(date: string): void; min?: string; max?: string; required?: boolean; disabled?: boolean }) {
  return <TextField label={label} type="date" value={value} required={required} disabled={disabled} onChange={(event) => onChange(event.target.value)} {...(min ? { min } : {})} {...(max ? { max } : {})} {...(hint ? { hint } : {})} />;
}

/** Kilómetros del cuentakilómetros, con la última lectura como referencia (flujo A). */
export function OdometerField({ vehicle, label, hint, value, onChange, required = false, focusOnOpen = false }: { vehicle?: Pick<Vehicle, "currentOdometerKm" | "currentOdometerDate"> | undefined; label?: string; hint?: string; value: string; onChange(text: string): void; required?: boolean; focusOnOpen?: boolean }) {
  const t = useTranslations();
  const { km, date } = useFormat();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Quien reposta escribe primero los kilómetros (RF-VEH-08 d).
    if (focusOnOpen) input.current?.focus();
  }, [focusOnOpen]);
  const last =
    vehicle && vehicle.currentOdometerKm !== null
      ? vehicle.currentOdometerDate
        ? t("vehicles.odometer.lastOn", { km: km(vehicle.currentOdometerKm), date: date(vehicle.currentOdometerDate) })
        : t("vehicles.odometer.last", { km: km(vehicle.currentOdometerKm) })
      : undefined;
  const help = hint ?? last;
  return (
    <TextField
      label={label ?? t("vehicles.common.km")}
      value={value}
      inputMode="numeric"
      autoComplete="off"
      required={required}
      ref={input}
      onChange={(event) => onChange(event.target.value)}
      {...(help ? { hint: help } : {})}
      {...invalid(value.trim() !== "" && parseKm(value) === null ? t("vehicles.common.invalidKm") : null)}
    />
  );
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
        <p role="alert" className="text-sm text-danger" data-testid="vehicles-form-error">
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
