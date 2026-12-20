import { useId, type ComponentProps } from "react";

/** Texto de varias líneas con su etiqueta (las notas de un contacto o de un documento). */
export function TextAreaField({ label, ...props }: Omit<ComponentProps<"textarea">, "id"> & { label: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <textarea
        id={id}
        rows={3}
        className="w-full rounded-card border border-border bg-background px-3 py-2 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        {...props}
      />
    </div>
  );
}

/** Desplegable nativo con grupos (`<optgroup>`), que `SelectField` no ofrece. */
export function GroupedSelectField({
  label,
  value,
  onChange,
  emptyLabel,
  groups,
  ...props
}: Omit<ComponentProps<"select">, "id" | "onChange" | "value"> & {
  label: string;
  value: string;
  onChange(value: string): void;
  /** Opción vacía («Todos»), arriba y fuera de los grupos. */
  emptyLabel: string;
  groups: ReadonlyArray<{ label: string; options: ReadonlyArray<{ value: string; label: string }> }>;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-11 w-full rounded-card border border-border bg-background px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        {...props}
      >
        <option value="">{emptyLabel}</option>
        {groups.map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </div>
  );
}
