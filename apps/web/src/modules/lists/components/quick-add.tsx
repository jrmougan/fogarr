import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { useTranslations } from "use-intl";
import { useHideSuggestion, useSuggestions } from "@fogarr/module-lists/client/use-lists";
import type { ListTypeCapabilities } from "@fogarr/module-lists/domain/list-types";
import { findPendingDuplicate } from "@fogarr/module-lists/domain/normalize";
import { parseQuickAddFor } from "@fogarr/module-lists/domain/quick-add";
import { startsAWord } from "@fogarr/module-lists/domain/suggestions";
import { ITEM_NAME_MAX, SUGGESTIONS_LIMIT, type ListItem, type Suggestion } from "@fogarr/module-lists/domain/types";
import { failureText } from "@/core/api";
import { Button, ConfirmDialog, Icon } from "@/ui";
import { cn } from "@/ui/cn";

/** Freno de las sugerencias: se piden cuando se deja de teclear este tiempo. */
export const SUGGEST_DELAY_MS = 200;

export interface QuickAddValue {
  name: string;
  quantity: string | null;
  unit: string | null;
}

export interface QuickAddProps {
  householdId: string;
  listId: string;
  caps: ListTypeCapabilities;
  items: readonly ListItem[];
  /** `false`: no se ha podido ni intentar (sin red), y lo escrito se queda en el campo. */
  onAdd(value: QuickAddValue): boolean | void;
  /** Puede quitar sugerencias para todo el hogar («No sugerir más»). */
  canHide?: boolean;
  /**
   * Al pie de la pantalla (modo compra): las sugerencias salen encima del campo, sobre el teclado, y no
   * se ofrecen «Frecuentes» ni la ayuda, que taparían la lista.
   */
  compact?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Lo ya tecleado, para quien vuelve a montar el campo (al elegir otra lista) sin perderlo. */
  initialText?: string;
  onTextChange?(text: string): void;
}

function useDebounced(value: string, delay: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/**
 * Captura rápida (RF-LIS-07): Intro añade, el campo se vacía y conserva el foco. Reconoce
 * cantidad y unidad según el tipo de lista (CA2) y avisa, sin bloquear, si ya hay un
 * pendiente con el mismo nombre (CA4). En los tipos que sugieren (RF-LIS-20), al escribir salen
 * los artículos del hogar que casan y, con el campo vacío, el desplegable «Frecuentes».
 */
export function QuickAdd({ householdId, listId, caps, items, onAdd, canHide = false, compact = false, inputRef, initialText = "", onTextChange }: QuickAddProps) {
  const t = useTranslations();
  const [text, setText] = useState(initialText);
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const [frequentOpen, setFrequentOpen] = useState(false);
  const [hiding, setHiding] = useState<Suggestion | null>(null);
  const ownRef = useRef<HTMLInputElement>(null);
  const input = inputRef ?? ownRef;
  const frequentButton = useRef<HTMLButtonElement>(null);

  function change(next: string): void {
    setText(next);
    onTextChange?.(next);
  }

  // «2 lec» busca «lec»: la cantidad escrita se aplica a la sugerencia que se toque.
  const parsed = parseQuickAddFor(caps, text);
  const typing = parsed.name !== "";
  const wanted = useDebounced(parsed.name, SUGGEST_DELAY_MS);
  const matching = useSuggestions(householdId, listId, wanted, { enabled: caps.suggestions && wanted !== "" });
  const frequent = useSuggestions(householdId, listId, "", { enabled: caps.suggestions && !compact });
  const hide = useHideSuggestion(householdId);
  const available = (found: readonly Suggestion[] | undefined) => (found ?? []).filter((entry) => !findPendingDuplicate(items, entry.name));
  const suggested = typing && caps.suggestions ? available(matching.data?.items).filter((entry) => startsAWord(entry.name, parsed.name)).slice(0, SUGGESTIONS_LIMIT) : [];
  const frequents = available(frequent.data?.items);

  function add(force: boolean): void {
    if (!parsed.name) return;
    const existing = findPendingDuplicate(items, parsed.name);
    if (existing && !force) {
      setDuplicate(existing.name);
      return;
    }
    if (onAdd({ name: parsed.name.slice(0, ITEM_NAME_MAX), quantity: parsed.quantity, unit: parsed.unit }) === false) return;
    change("");
    setDuplicate(null);
    input.current?.focus();
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    add(duplicate !== null);
  }

  /** Sin pasillo: el servidor pone el habitual de ese artículo (RF-LIS-20 CA1 y CA3). */
  function addSuggestion(suggestion: Suggestion): void {
    if (onAdd({ name: suggestion.name, quantity: typing ? parsed.quantity : null, unit: caps.unit ? ((typing ? parsed.unit : null) ?? suggestion.unit) : null }) === false) return;
    change("");
    setDuplicate(null);
    // Desde «Frecuentes» el foco no va al campo: abriría el teclado encima de lo que se está tocando.
    (typing ? input : frequentButton).current?.focus({ preventScroll: true });
  }

  const chips = (entries: readonly Suggestion[], label: string) => (
    <ul className={cn("flex flex-wrap gap-2", compact && "max-h-26 overflow-y-auto")} aria-label={label} data-testid="suggestions">
      {entries.map((entry) => (
        <li key={entry.id} className="flex max-w-full items-stretch rounded-full border border-border bg-surface" data-suggestion={entry.name}>
          <button
            type="button"
            // El foco se queda en el campo: el teclado del móvil no se cierra ni mueve la pantalla antes del toque.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => addSuggestion(entry)}
            aria-label={t("lists.suggestions.add", { name: entry.name })}
            className={cn("flex min-h-11 min-w-11 items-center gap-1 pl-4 text-sm", canHide && !compact ? "pr-1" : "pr-4")}
          >
            <span className="truncate">{entry.name}</span>
            {caps.unit && entry.unit ? <span className="shrink-0 text-muted">{entry.unit}</span> : null}
          </button>
          {canHide && !compact ? (
            <button
              type="button"
              onClick={() => {
                hide.reset();
                setHiding(entry);
              }}
              aria-label={t("lists.suggestions.hide", { name: entry.name })}
              className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted hover:text-text"
            >
              <Icon name="X" size={16} />
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );

  return (
    <div className={cn("flex gap-2", compact ? "flex-col-reverse" : "flex-col")}>
      <form onSubmit={submit} className="flex flex-col gap-1" data-testid="quick-add">
        <label htmlFor="quick-add-input" className="sr-only">
          {t("lists.detail.quickAdd")}
        </label>
        <div className="flex gap-2">
          <input
            id="quick-add-input"
            ref={input}
            value={text}
            maxLength={ITEM_NAME_MAX + 20}
            autoComplete="off"
            enterKeyHint="enter"
            placeholder={t("lists.detail.quickAddPlaceholder")}
            aria-describedby={compact ? undefined : "quick-add-hint"}
            onChange={(event) => {
              change(event.target.value);
              setDuplicate(null);
            }}
            className="min-h-11 min-w-0 flex-1 rounded-card border border-border bg-background px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          />
          <Button type="submit" disabled={text.trim().length === 0} aria-label={t("lists.detail.add")}>
            <Icon name="Plus" size={20} />
          </Button>
        </div>
        {duplicate ? (
          <output className="flex flex-wrap items-center gap-2 text-sm">
            {t("lists.detail.duplicate", { name: duplicate })}
            <button type="button" className="min-h-11 font-semibold text-primary underline" onClick={() => add(true)}>
              {t("lists.detail.addAnyway")}
            </button>
          </output>
        ) : compact ? null : (
          <p id="quick-add-hint" className="text-xs text-muted">
            {t("lists.detail.quickAddHint")}
          </p>
        )}
      </form>

      {suggested.length > 0 ? chips(suggested, t("lists.suggestions.title")) : null}
      {caps.suggestions && typing ? <output className="sr-only">{t("lists.suggestions.count", { count: suggested.length })}</output> : null}
      {!compact && !typing && frequents.length > 0 ? (
        <div className="flex flex-col gap-2">
          <button
            ref={frequentButton}
            type="button"
            aria-expanded={frequentOpen}
            onClick={() => setFrequentOpen((open) => !open)}
            className="flex min-h-11 items-center gap-2 self-start rounded-card px-1 text-sm font-medium text-primary"
          >
            <Icon name="History" size={18} />
            {t("lists.suggestions.frequent")}
            <Icon name={frequentOpen ? "ChevronUp" : "ChevronDown"} size={18} />
          </button>
          {frequentOpen ? chips(frequents, t("lists.suggestions.frequent")) : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={hiding !== null}
        title={t("lists.suggestions.hideTitle", { name: hiding?.name ?? "" })}
        confirmLabel={t("lists.suggestions.hideConfirm")}
        cancelLabel={t("lists.form.cancel")}
        pending={hide.isPending}
        onCancel={() => setHiding(null)}
        onConfirm={() => {
          if (hiding) hide.mutate(hiding.id, { onSuccess: () => setHiding(null) });
        }}
      >
        <p>{t("lists.suggestions.hideBody")}</p>
        {hide.isError ? (
          <p role="alert" className="text-danger">
            {failureText(hide.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
