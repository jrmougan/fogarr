import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { newItemId, useAddItem, useLists, useListSnapshot } from "@fogarr/module-lists/client/use-lists";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { findPendingDuplicate } from "@fogarr/module-lists/domain/normalize";
import { parseQuickAddFor } from "@fogarr/module-lists/domain/quick-add";
import { ITEM_NAME_MAX, type ListSummary } from "@fogarr/module-lists/domain/types";
import { failureText } from "@/core/api";
import { can, useQuickActionRepeat, type HouseholdView } from "@/core/household";
import { Button, Card, Icon, SelectField, TextField } from "@/ui";
import { canWriteHousehold } from "../components/read-only";

/** Confirmaciones que se quedan a la vista. */
const SHOWN_ADDED = 5;

const linkClass = "inline-flex min-h-11 items-center self-start text-sm text-primary hover:underline";

interface Added {
  id: string;
  text: string;
}

interface NewItem {
  id: string;
  name: string;
  quantity: string | null;
  unit: string | null;
}

/** Lo que no se ha podido añadir: sigue a la vista, con su lista, hasta reintentarlo o quitarlo. */
interface Failure {
  item: NewItem;
  list: ListSummary;
  reason: string;
}

function FailedItem({ household, failure, onAdded, onFailed, onDismiss }: { household: HouseholdView; failure: Failure; onAdded(item: NewItem, list: ListSummary): void; onFailed(failure: Failure): void; onDismiss(id: string): void }) {
  const t = useTranslations();
  const { item, list, reason } = failure;
  const add = useAddItem(household.id, list.id, household.member.id);

  async function retry(): Promise<void> {
    if (add.isPending) return;
    try {
      // Con el mismo id: si la primera vez llegó a guardarse, no se duplica.
      await add.mutateAsync(item);
      onAdded(item, list);
    } catch (error) {
      onFailed({ item, list, reason: failureText(error, t) });
    }
  }

  return (
    <li className="flex flex-col gap-1">
      <p role="alert" className="text-sm break-words text-danger">
        {t("lists.add.failed", { name: item.name, list: list.name, reason })}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" aria-disabled={add.isPending} aria-label={t("lists.add.retry", { name: item.name })} onClick={() => void retry()}>
          {t("common.retry")}
        </Button>
        <Button variant="ghost" aria-label={t("lists.add.dismiss", { name: item.name })} onClick={() => onDismiss(item.id)}>
          {t("lists.add.dismissShort")}
        </Button>
      </div>
    </li>
  );
}

/**
 * El campo, para UNA lista: la página lo vuelve a montar al elegir otra. Lo tecleado y lo que pasa
 * con cada alta lo guarda ella, que sigue ahí cuando llega la respuesta.
 */
function AddForm({ household, list, text, onText, onAdded, onFailed }: { household: HouseholdView; list: ListSummary; text: string; onText(text: string): void; onAdded(item: NewItem, list: ListSummary): void; onFailed(failure: Failure): void }) {
  const t = useTranslations();
  const add = useAddItem(household.id, list.id, household.member.id);
  const snapshot = useListSnapshot(household.id, list.id);
  const input = useRef<HTMLInputElement>(null);
  const [duplicate, setDuplicate] = useState<string | null>(null);

  async function submit(force: boolean): Promise<void> {
    const parsed = parseQuickAddFor(capabilitiesOf(list.type), text);
    if (!parsed.name) return;
    const existing = findPendingDuplicate(snapshot.data?.items ?? [], parsed.name);
    if (existing && !force) {
      setDuplicate(existing.name);
      return;
    }
    const item: NewItem = { id: newItemId(), name: parsed.name.slice(0, ITEM_NAME_MAX), quantity: parsed.quantity, unit: parsed.unit };
    // El campo queda libre ya: se pueden encadenar varios sin esperar a cada respuesta.
    onText("");
    setDuplicate(null);
    input.current?.focus();
    try {
      await add.mutateAsync(item);
      onAdded(item, list);
    } catch (error) {
      onFailed({ item, list, reason: failureText(error, t) });
    }
  }

  return (
    <form
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        void submit(duplicate !== null);
      }}
      className="flex flex-col gap-3"
      data-testid="add-to-list-form"
    >
      <TextField
        ref={input}
        label={t("lists.detail.quickAdd")}
        hint={t("lists.detail.quickAddHint")}
        placeholder={t("lists.detail.quickAddPlaceholder")}
        value={text}
        maxLength={ITEM_NAME_MAX + 20}
        autoComplete="off"
        enterKeyHint="enter"
        onChange={(event) => {
          onText(event.target.value);
          setDuplicate(null);
        }}
      />
      {duplicate ? (
        <output className="flex flex-wrap items-center gap-2 text-sm">
          {t("lists.detail.duplicate", { name: duplicate })}
          <button type="button" className="min-h-11 font-semibold text-primary underline" onClick={() => void submit(true)}>
            {t("lists.detail.addAnyway")}
          </button>
        </output>
      ) : null}
      <Button type="submit" className="self-start" disabled={text.trim().length === 0}>
        <Icon name="Plus" />
        {t("lists.detail.add")}
      </Button>
    </form>
  );
}

/**
 * «Añadir a la lista» del botón «+» (RF-NUC-66): se elige la lista, se escribe y se añade, con las
 * mismas reglas que la captura rápida del detalle (RF-LIS-07). No se sale al añadir, para poder
 * apuntar varias cosas seguidas.
 */
export function AddToListPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const lists = useLists(household.id);
  const writable = canWriteHousehold(household);
  const [chosen, setChosen] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [added, setAdded] = useState<Added[]>([]);
  const [failures, setFailures] = useState<Failure[]>([]);
  const page = useRef<HTMLDivElement>(null);
  const items = (lists.data?.items ?? []).filter((list) => list.archivedAt === null);
  const list = items.find((item) => item.id === chosen) ?? items.find((item) => item.type === "SHOPPING") ?? items[0];
  const ready = writable && list !== undefined;

  // Al abrir, el foco en el campo; al cambiar de lista se queda en el desplegable.
  useEffect(() => {
    if (ready) page.current?.querySelector("input")?.focus();
  }, [ready]);

  const dropFailure = (id: string) => setFailures((current) => current.filter((failure) => failure.item.id !== id));
  function noteAdded(item: NewItem, target: ListSummary): void {
    dropFailure(item.id);
    setAdded((current) => [{ id: item.id, text: t("lists.add.added", { name: item.name, list: target.name }) }, ...current].slice(0, SHOWN_ADDED));
  }
  const noteFailed = (failure: Failure) => setFailures((current) => [...current.filter(({ item }) => item.id !== failure.item.id), failure]);
  // El botón pulsado desaparece con su aviso: el foco vuelve al campo, no al principio de la página.
  const focusField = () => page.current?.querySelector("input")?.focus();
  // Otra vez «Añadir a la lista» estando aquí: el foco va al campo cuando la hoja ya se ha cerrado.
  useQuickActionRepeat("lists.addItem", () => setTimeout(focusField));

  return (
    <div ref={page} className="flex max-w-xl flex-col gap-4" data-testid="add-to-list-page">
      <h1 className="text-xl font-bold">{t("lists.add.title")}</h1>
      {!writable ? (
        <Card>
          <p className="text-sm" data-testid="add-to-list-read-only">
            {t("lists.add.readOnly")}
          </p>
        </Card>
      ) : null}
      {writable && lists.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {writable && lists.isError ? (
        <Card>
          <p role="alert" className="text-sm text-danger">
            {failureText(lists.error, t)}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void lists.refetch()}>
            {t("common.retry")}
          </Button>
        </Card>
      ) : null}
      {writable && lists.isSuccess && !list ? (
        <Card>
          <p className="text-sm" data-testid="add-to-list-empty">
            {t("lists.add.noLists")}
          </p>
          {can(household, "lists.list.create") ? (
            <Link to="/h/$householdId/lists" params={{ householdId: household.id }} className={linkClass}>
              {t("lists.add.createList")}
            </Link>
          ) : null}
        </Card>
      ) : null}
      {ready ? (
        <>
          <SelectField label={t("lists.add.list")} value={list.id} onChange={(event) => setChosen(event.target.value)} options={items.map((item) => ({ value: item.id, label: item.name }))} />
          <AddForm
            key={list.id}
            household={household}
            list={list}
            text={text}
            onText={setText}
            onAdded={noteAdded}
            onFailed={noteFailed}
          />
          {failures.length > 0 ? (
            <ul className="flex flex-col gap-3" data-testid="add-to-list-failed">
              {failures.map((failure) => (
                <FailedItem
                  key={failure.item.id}
                  household={household}
                  failure={failure}
                  onAdded={(item, target) => {
                    noteAdded(item, target);
                    focusField();
                  }}
                  onFailed={noteFailed}
                  onDismiss={(id) => {
                    dropFailure(id);
                    focusField();
                  }}
                />
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      {/* Fuera de la espera de los datos: un lector de pantalla anuncia lo que se añade a una región que ya existía. */}
      <ul aria-live="polite" className="flex flex-col gap-1 text-sm" data-testid="add-to-list-added">
        {added.map((entry) => (
          <li key={entry.id} className="flex items-start gap-2">
            <Icon name="Check" size={18} className="shrink-0 text-primary" />
            <span className="min-w-0 break-words">{entry.text}</span>
          </li>
        ))}
      </ul>
      {ready ? (
        <Link to="/h/$householdId/lists/$listId" params={{ householdId: household.id, listId: list.id }} className={linkClass} data-testid="add-to-list-open">
          {t("lists.add.open", { name: list.name })}
        </Link>
      ) : null}
    </div>
  );
}
