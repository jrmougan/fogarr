import { useTranslations } from "use-intl";
import { Icon } from "@/ui";
import { cn } from "@/ui/cn";
import type { Person } from "./people";

/** Primera letra del primer y del último nombre: «Ana» → «A», «Ana María Souto» → «AS». */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/);
  const letters = words.length > 1 ? [words[0], words.at(-1)] : words;
  return letters.map((word) => [...(word ?? "")][0] ?? "").join("").toUpperCase();
}

/** Las iniciales son un adorno: quien las use dice al lado, o en su nombre accesible, el nombre completo. */
export function Initials({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-background text-xs font-semibold text-text">
      {initialsOf(name)}
    </span>
  );
}

/** Contenido de la hoja «¿Quién se encarga?» (RF-LIS-15 CA4): elegir a alguien, o a nadie, ya guarda. */
export function AssigneeOptions({ people, current, onChoose }: { people: readonly Person[]; current: string | null; onChoose(memberId: string | null): void }) {
  const t = useTranslations();
  const options = [...people, { id: null, name: t("lists.item.nobody") }];
  return (
    <ul className="flex flex-col gap-1">
      {options.map((option) => {
        const selected = option.id === current;
        return (
          <li key={option.id ?? "nobody"}>
            <button
              type="button"
              aria-pressed={selected}
              onClick={() => onChoose(option.id)}
              className={cn("flex min-h-12 w-full items-center gap-3 rounded-card border px-3 py-1 text-left", selected ? "border-primary font-semibold" : "border-transparent hover:border-border")}
            >
              {option.id === null ? (
                <span className="flex size-8 shrink-0 items-center justify-center text-muted">
                  <Icon name="X" size={18} />
                </span>
              ) : (
                <Initials name={option.name} />
              )}
              <span className="min-w-0 flex-1 break-words">{option.name}</span>
              {selected ? <Icon name="Check" size={18} className="shrink-0 text-primary" /> : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
