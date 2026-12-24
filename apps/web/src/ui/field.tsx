import { useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "./cn";

const controlClass =
  "min-h-11 w-full rounded-card border border-border bg-background px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50";

function FieldFrame({ id, label, hint, error, children }: { id: string; label: string; hint?: string | undefined; error?: string | undefined; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-sm text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface TextFieldProps extends Omit<ComponentProps<"input">, "id"> {
  label: string;
  hint?: string;
  /** Error de este campo: se pinta debajo, sin quitar la ayuda, y lo marca como no válido. */
  error?: string | undefined;
}

/** Campo de texto con su etiqueta. La validación es la nativa del navegador (`required`, `minLength`…). */
export function TextField({ label, hint, error, className, ...props }: TextFieldProps) {
  const id = useId();
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ");
  return (
    <FieldFrame id={id} label={label} hint={hint} error={error}>
      <input id={id} aria-describedby={describedBy || undefined} aria-invalid={error ? true : undefined} className={cn(controlClass, className)} {...props} />
    </FieldFrame>
  );
}

export interface SelectFieldProps extends Omit<ComponentProps<"select">, "id"> {
  label: string;
  hint?: string;
  options: ReadonlyArray<{ value: string; label: string }>;
}

/** Desplegable nativo con su etiqueta. */
export function SelectField({ label, hint, options, className, ...props }: SelectFieldProps) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label} hint={hint}>
      <select id={id} aria-describedby={hint ? `${id}-hint` : undefined} className={cn(controlClass, className)} {...props}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </FieldFrame>
  );
}

export interface CheckboxFieldProps extends Omit<ComponentProps<"input">, "id" | "type"> {
  label: string;
  description?: string;
}

/** Casilla con etiqueta y descripción; toda la fila es pulsable (objetivo táctil de 44 px). */
export function CheckboxField({ label, description, className, ...props }: CheckboxFieldProps) {
  const id = useId();
  return (
    <label htmlFor={id} className={cn("flex min-h-11 cursor-pointer items-start gap-3 rounded-card border border-border p-3", className)}>
      <input id={id} type="checkbox" className="mt-1 size-4 accent-primary" {...props} />
      <span className="flex flex-col">
        <span className="text-sm font-medium">{label}</span>
        {description ? <span className="text-sm text-muted">{description}</span> : null}
      </span>
    </label>
  );
}

export interface RadioGroupFieldProps<Value extends string> {
  legend: string;
  name: string;
  value: Value;
  options: ReadonlyArray<{ value: Value; label: string; description?: string }>;
  disabled?: boolean;
  onChange(value: Value): void;
}

/** Elección entre pocas opciones, cada una con su explicación a la vista. */
export function RadioGroupField<Value extends string>({ legend, name, value, options, disabled, onChange }: RadioGroupFieldProps<Value>) {
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-card border border-border p-3 has-checked:border-primary">
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
            className="mt-1 size-4 accent-primary"
            aria-labelledby={`${id}-${option.value}`}
            aria-describedby={option.description ? `${id}-${option.value}-hint` : undefined}
          />
          <span className="flex flex-col">
            <span id={`${id}-${option.value}`} className="text-sm font-medium">
              {option.label}
            </span>
            {option.description ? (
              <span id={`${id}-${option.value}-hint`} className="text-sm text-muted">
                {option.description}
              </span>
            ) : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export interface SwitchProps extends Omit<ComponentProps<"input">, "type" | "role" | "aria-label"> {
  /** Nombre completo para un lector de pantalla: a la vista solo está el interruptor. */
  label: string;
}

/** Interruptor suelto, para una celda de tabla cuyo sentido dan su fila y su columna (objetivo táctil de 44 px). */
export function Switch({ label, checked, ...props }: SwitchProps) {
  return (
    <label className="inline-flex size-11 cursor-pointer items-center justify-center has-disabled:cursor-default">
      <input type="checkbox" role="switch" aria-label={label} aria-checked={Boolean(checked)} checked={Boolean(checked)} className="size-5 accent-primary disabled:opacity-50" {...props} />
    </label>
  );
}

export interface SwitchFieldProps extends Omit<ComponentProps<"input">, "id" | "type" | "role"> {
  label: string;
  description?: string;
  /** Lo que precede al texto (p. ej. el icono de un módulo). */
  leading?: ReactNode;
}

/**
 * Interruptor con etiqueta y descripción (una casilla nativa con `role="switch"`: teclado y
 * lectores de pantalla sin más). Toda la fila es pulsable (objetivo táctil de 44 px).
 */
export function SwitchField({ label, description, leading, className, checked, ...props }: SwitchFieldProps) {
  const id = useId();
  return (
    <label htmlFor={id} className={cn("flex min-h-11 cursor-pointer items-center gap-3 rounded-card border border-border p-3", className)}>
      {leading}
      <span className="flex flex-1 flex-col">
        <span className="text-sm font-medium">{label}</span>
        {description ? <span className="text-sm text-muted">{description}</span> : null}
      </span>
      <input id={id} type="checkbox" role="switch" aria-checked={Boolean(checked)} checked={Boolean(checked)} className="size-5 accent-primary" {...props} />
    </label>
  );
}
