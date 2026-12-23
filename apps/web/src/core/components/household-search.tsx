/* oxlint-disable jsx-a11y/prefer-tag-over-role -- el patrón combobox (lista con grupos y enlaces) no tiene etiquetas propias: `<select>` y `<datalist>` no admiten iconos, subtítulos ni enlaces. */
import { defaultStringifySearch, useLocation, useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useHouseholdSearch } from "@fogarr/core/client";
import type { SearchQueryOutput } from "@fogarr/core/contract";
import { SEARCH_MAX_LENGTH, SEARCH_MIN_LENGTH, type ModuleDescriptor } from "@fogarr/core/kernel";
import { errorStatus, errorText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, cn, Icon } from "@/ui";

type Group = SearchQueryOutput["groups"][number];

/** Lo que se puede elegir en la lista: un resultado o el «Ver más» de su grupo. */
interface Option {
  key: string;
  href: string;
  icon: string;
  title: string;
  subtitle: string | null;
  more: boolean;
}

/**
 * La ruta de un resultado como la escribiría el enrutador: sin esto leería `?q=1.50` como el número
 * 1.5, y `?q=2026` como un número.
 */
export function routerHref(href: string): string {
  const url = new URL(href, window.location.origin);
  return `${url.pathname}${defaultStringifySearch(Object.fromEntries(url.searchParams))}${url.hash}`;
}

/** Nombres de las fuentes que no han respondido (RF-NUC-121). */
function useSourceName(descriptors: readonly ModuleDescriptor[]): (source: { id: string; moduleId: string }) => string {
  const t = useTranslations();
  return ({ id, moduleId }) => {
    const descriptor = descriptors.find((candidate) => candidate.id === moduleId);
    if (descriptor) return t(descriptor.nameKey);
    const key = `core.search.group.${id.slice(id.indexOf(".") + 1)}`;
    return t.has(key) ? t(key) : t("core.search.otherSource");
  };
}

function SearchPanel({
  household,
  descriptors,
  titleId,
  inputRef,
  onClose,
  onOpen,
}: {
  household: HouseholdView;
  descriptors: readonly ModuleDescriptor[];
  titleId: string;
  inputRef: RefObject<HTMLInputElement | null>;
  onClose(): void;
  onOpen(href: string): void;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const sourceName = useSourceName(descriptors);
  const listId = useId();
  const [text, setText] = useState("");
  const search = useHouseholdSearch(household.id, text);
  // La opción activa es de UNA búsqueda: con otra, vuelve a la primera.
  const [choice, setChoice] = useState({ query: "", index: 0 });

  const tooShort = text.trim().length < SEARCH_MIN_LENGTH;
  const output = tooShort || search.isError || search.isOffline ? undefined : search.data;
  const groups = (output?.groups ?? []).map((group) => ({ group, options: optionsOf(group) }));
  const options = groups.flatMap((entry) => entry.options);
  const results = options.filter((option) => !option.more).length;
  const active = Math.min(choice.query === search.query ? choice.index : 0, options.length - 1);
  const optionId = (index: number) => `${listId}-${index}`;
  const activeId = active >= 0 ? optionId(active) : undefined;
  const failed = output?.errors ?? [];

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  function optionsOf(group: Group): Option[] {
    return [
      // La posición va en la clave: varios ficheros de una entidad comparten su referencia.
      ...group.items.map((item, index) => ({ key: `${index}:${item.ref.moduleId}:${item.ref.entityType}:${item.ref.entityId}`, href: item.href, icon: item.icon, title: item.title, subtitle: item.subtitle, more: false })),
      ...(group.moreHref ? [{ key: "more", href: group.moreHref, icon: "Search", title: t("core.search.more", { label: group.label }), subtitle: null, more: true }] : []),
    ];
  }

  function status(): string {
    if (tooShort) return t("core.search.tooShort", { min: SEARCH_MIN_LENGTH });
    if (search.isOffline) return t("core.search.offline");
    if (search.isWaiting) return t("core.search.waiting");
    // Un 400 es algo que se puede corregir (solo signos, por ejemplo): lo explica el servidor.
    if (search.isError) return (errorStatus(search.error) === 400 ? errorText(search.error) : null) ?? t("core.search.error");
    if (results > 0) return t("core.search.count", { count: results });
    return t(failed.length > 0 ? "core.search.emptyPartial" : "core.search.empty");
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (options.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setChoice({ query: search.query, index: (active + step + options.length) % options.length });
    } else if (event.key === "Enter") {
      event.preventDefault();
      // Lo que se ve mientras se busca es de lo escrito antes: no se abre.
      const option = search.isWaiting ? undefined : options[active];
      if (option) onOpen(option.href);
    }
  }

  function onOptionClick(event: MouseEvent<HTMLAnchorElement>, href: string): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onOpen(href);
  }

  return (
    <div className="flex h-full flex-col gap-3 p-4 pt-[max(1rem,env(safe-area-inset-top))] sm:max-h-[70dvh]">
      <h2 id={titleId} className="sr-only">
        {t("core.search.title")}
      </h2>
      <div className="flex items-center gap-2">
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label={t("core.search.input")}
          placeholder={t("core.search.title")}
          aria-autocomplete="list"
          aria-expanded={options.length > 0}
          aria-controls={options.length > 0 ? listId : undefined}
          aria-activedescendant={activeId}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          inputMode="search"
          enterKeyHint="go"
          maxLength={SEARCH_MAX_LENGTH}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          className="min-h-11 min-w-0 flex-1 rounded-card border border-border bg-background px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          data-testid="search-input"
        />
        <Button variant="ghost" className="shrink-0" onClick={onClose}>
          {t("core.search.close")}
        </Button>
      </div>
      {/* Región viva: siempre montada, para que se anuncie cada cambio. */}
      <output className="text-sm text-muted" data-testid="search-status">
        {status()}
      </output>
      {!tooShort && search.isError && !search.isWaiting && errorStatus(search.error) !== 400 ? (
        <Button variant="secondary" className="self-start" onClick={() => void search.refetch()}>
          {t("common.retry")}
        </Button>
      ) : null}
      {failed.length > 0 ? (
        <p className="text-sm text-muted" data-testid="search-partial">
          {t("core.search.partial", { names: format.list([...new Set(failed.map(sourceName))]) })}
        </p>
      ) : null}
      {options.length > 0 ? (
        <div id={listId} role="listbox" aria-label={t("core.search.results")} className="-mx-2 min-h-0 flex-1 overflow-y-auto" data-testid="search-results">
          {groups.map(({ group, options: own }) => (
            <div key={group.id} role="group" aria-labelledby={`${listId}-${group.id}`} className="pb-2" data-testid="search-group" data-group={group.id}>
              <p id={`${listId}-${group.id}`} className="px-2 py-1 text-xs font-semibold text-muted">
                {group.hasMore && !group.moreHref ? t("core.search.first", { label: group.label, count: group.items.length }) : group.label}
              </p>
              {own.map((option) => {
                const position = options.indexOf(option);
                return (
                  // El teclado lo lleva el campo (`aria-activedescendant`); el enlace permite abrirlo en otra pestaña.
                  <a
                    key={option.key}
                    id={optionId(position)}
                    role="option"
                    aria-selected={position === active}
                    tabIndex={-1}
                    href={routerHref(option.href)}
                    onClick={(event) => onOptionClick(event, option.href)}
                    className={cn("flex min-h-11 items-center gap-3 rounded-card px-2 py-1 text-sm hover:bg-background", position === active && "bg-background outline-2 -outline-offset-2 outline-primary", option.more && "text-primary")}
                    data-testid={option.more ? "search-more" : "search-result"}
                  >
                    <Icon name={option.icon} className="shrink-0 text-muted" />
                    <span className="flex min-w-0 flex-col">
                      <span className="break-words">{option.title}</span>
                      {option.subtitle ? <span className="text-xs break-words text-muted">{option.subtitle}</span> : null}
                    </span>
                  </a>
                );
              })}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Buscador del hogar (RF-NUC-63, RF-NUC-120, RF-NUC-121): botón de la cabecera y `Ctrl/⌘+K`. Es el
 * `<dialog>` del navegador, a pantalla completa en móvil. Lo buscado solo vive mientras está
 * abierto: no va a la URL ni se guarda.
 */
export function HouseholdSearch({ household, descriptors }: { household: HouseholdView; descriptors: readonly ModuleDescriptor[] }) {
  const t = useTranslations();
  const router = useRouter();
  const location = useLocation({ select: (value) => value.pathname });
  // Recuerda en qué ruta se abrió: al navegar (también con «atrás») deja de estar abierto.
  const [openAt, setOpenAt] = useState<string | null>(null);
  // Al volver a ella no se reabre solo.
  if (openAt !== null && openAt !== location) setOpenAt(null);
  const open = openAt === location;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const allowed = can(household, "core.search.use");
  const close = () => setOpenAt(null);

  useEffect(() => {
    if (!allowed) return;
    function onKey(event: globalThis.KeyboardEvent): void {
      if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      const modal = document.querySelector("dialog[open]");
      if (modal && modal !== dialogRef.current) return;
      event.preventDefault();
      setOpenAt(location);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allowed, location]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (returnTo.current) return;
      const focused = document.activeElement;
      returnTo.current = focused instanceof HTMLElement && focused !== document.body ? focused : buttonRef.current;
      if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
      inputRef.current?.focus();
    } else if (returnTo.current) {
      if (dialog.open) dialog.close();
      returnTo.current.focus();
      returnTo.current = null;
    }
  }, [open]);

  if (!allowed) return null;
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-keyshortcuts="Control+K Meta+K"
        title={t("core.search.title")}
        onClick={() => setOpenAt(location)}
        className="flex min-h-11 shrink-0 items-center gap-2 rounded-card px-3 text-sm text-muted hover:bg-surface hover:text-text"
        data-testid="nav-search"
      >
        <Icon name="Search" />
        <span className="sr-only">{t("core.search.title")}</span>
        {/* Por debajo de 1024 px, solo el icono: el texto le quitaría el sitio al nombre del hogar. */}
        <span aria-hidden="true" className="hidden lg:inline">
          {t("core.search.open")}
        </span>
      </button>
      {/* El teclado ya tiene Escape y el botón «Cerrar»: pulsar el fondo es un atajo de puntero. */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions */}
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
        className="m-0 h-dvh max-h-none w-full max-w-none bg-surface p-0 text-text backdrop:bg-black/50 sm:mx-auto sm:mt-[10vh] sm:h-fit sm:max-w-xl sm:rounded-card sm:border sm:border-border"
        data-testid="search-dialog"
      >
        {open ? (
          <SearchPanel
            household={household}
            descriptors={descriptors}
            titleId={titleId}
            inputRef={inputRef}
            onClose={close}
            onOpen={(href) => {
              close();
              router.history.push(routerHref(href));
            }}
          />
        ) : null}
      </dialog>
    </>
  );
}
