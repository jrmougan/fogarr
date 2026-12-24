import { Link } from "@tanstack/react-router";
import { useRef, useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useHouseholds, useMembers } from "@fogarr/core/client";
import type { Member } from "@fogarr/core/contract";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { alreadyShared, useShareExpense, useShareTargets, type ShareTarget } from "@fogarr/module-expenses/client/use-expenses";
import { useRecurringSeries } from "@fogarr/module-expenses/client/use-recurring";
import { useExpensesSettings, useMemberProfiles } from "@fogarr/module-expenses/client/use-settings";
import { useSplitEditor } from "@fogarr/module-expenses/client/use-split-editor";
import { guardianshipForDraft } from "@fogarr/module-expenses/domain/guardian-draft";
import { defaultDraft } from "@fogarr/module-expenses/domain/split-draft";
import { SUPPORTED_SPLIT_STRATEGIES, type Category, type Expense, type MemberProfile } from "@fogarr/module-expenses/domain/types";
import { errorCode, failureText } from "@/core/api";
import { Button, Card, ConfirmDialog, SelectField } from "@/ui";
import { useOriginTitle } from "./origin-value";
import { SplitFields } from "./split-fields";

/** Dónde ha acabado el gasto: recién pasado o, si `already`, pasado antes (RF-GAS-08 CA4). */
export interface SharedExpense {
  householdId: string;
  expenseId: string;
  discardedTags: readonly string[];
  already: boolean;
}

interface ShareExpenseProps {
  householdId: string;
  expense: Expense;
  /** Vuelve a leer el gasto tras un 409 `EXPENSE_CONFLICT`. */
  refetch(): Promise<{ data?: Expense | undefined }>;
  onShared(shared: SharedExpense): void;
}

/**
 * «Pasar a un hogar compartido» (RF-GAS-08): solo para un gasto del hogar personal. Se elige el hogar, quién pagó,
 * el reparto y, si allí no existe la suya, la categoría. No se puede deshacer y se dice antes de enviar.
 */
export function ShareExpense({ householdId, expense, refetch, onShared }: ShareExpenseProps) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const share = useShareExpense();
  const close = () => {
    setOpen(false);
    share.reset();
  };
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} data-testid="expense-share">
        {t("expenses.share.action")}
      </Button>
      <ConfirmDialog open={open} title={t("expenses.share.title")} cancelLabel={t("common.cancel")} pending={share.isPending} onCancel={close}>
        <ShareBody householdId={householdId} expense={expense} refetch={refetch} share={share} onShared={onShared} />
      </ConfirmDialog>
    </>
  );
}

type ShareMutation = ReturnType<typeof useShareExpense>;

function ShareBody({ householdId, expense: current, refetch, share, onShared }: ShareExpenseProps & { share: ShareMutation }) {
  const t = useTranslations();
  const { targets, isPending, isError, refetch: reloadTargets } = useShareTargets(current.currency);
  const [chosen, setChosen] = useState("");
  // Tras un 409 se vuelve a leer el gasto y el formulario empieza con lo leído, no con lo que hubiera pintado.
  const [reloaded, setReloaded] = useState<{ count: number; expense: Expense | null }>({ count: 0, expense: null });
  const expense = reloaded.expense ?? current;
  const reload = () => void refetch().then((result) => setReloaded(({ count }) => ({ count: count + 1, expense: result.data ?? null })));
  const allocatedTo = useOriginTitle(householdId, expense.allocation);
  const target = targets.find((item) => item.id === chosen) ?? (targets.length === 1 ? targets[0] : undefined);
  const documents = (expense.documentCount ?? 0) > 0;

  return (
    <div className="flex flex-col gap-3 text-text" data-testid="share-dialog">
      <p>{t("expenses.share.intro", { description: expense.description })}</p>
      {expense.origin ? <p data-testid="share-origin-note">{t("expenses.share.origin")}</p> : null}
      {expense.allocation ? <p data-testid="share-allocation-note">{t("expenses.share.allocation", { title: allocatedTo })}</p> : null}
      {documents ? (
        // El servidor lo rechazaría (409): se dice antes de rellenar nada.
        <p role="alert" className="text-danger" data-testid="share-documents">
          {t("expenses.errors.EXPENSE_HAS_DOCUMENTS")}
        </p>
      ) : isPending ? (
        <p className="text-muted">{t("common.loading")}</p>
      ) : isError ? (
        <LoadError onRetry={reloadTargets} />
      ) : targets.length === 0 ? (
        <p data-testid="share-no-targets">{t("expenses.share.noTargets")}</p>
      ) : (
        <>
          <SelectField
            label={t("expenses.share.target")}
            value={target?.id ?? ""}
            disabled={share.isPending}
            onChange={(event) => {
              share.reset();
              setChosen(event.target.value);
            }}
            options={[...(target ? [] : [{ value: "", label: t("expenses.share.choose") }]), ...targets.map((item) => ({ value: item.id, label: item.name }))]}
          />
          {target ? <TargetLoader key={`${target.id}:${reloaded.count}`} householdId={householdId} expense={expense} target={target} share={share} onReload={reload} onShared={onShared} /> : null}
        </>
      )}
    </div>
  );
}

function LoadError({ onRetry }: { onRetry(): void }) {
  const t = useTranslations();
  return (
    <>
      <p role="alert" className="text-danger">
        {t("expenses.share.loadError")}
      </p>
      <Button variant="secondary" className="self-start" onClick={onRetry}>
        {t("common.retry")}
      </Button>
    </>
  );
}

interface TargetProps {
  householdId: string;
  expense: Expense;
  target: ShareTarget;
  share: ShareMutation;
  onReload(): void;
  onShared(shared: SharedExpense): void;
}

/** Lee lo que hace falta del hogar de DESTINO (miembros, perfiles, ajustes y categorías) y monta el formulario. */
function TargetLoader(props: TargetProps) {
  const t = useTranslations();
  const { expense, target } = props;
  const live = expense.recurrence?.status === "ACTIVE" || expense.recurrence?.status === "PAUSED";
  const members = useMembers(target.id);
  const profiles = useMemberProfiles(target.id);
  const settings = useExpensesSettings(target.id);
  const categories = useCategories(target.id);
  const ownCategories = useCategories(props.householdId);
  // Solo para saber si es el primero de su serie; si no llega, no se dice nada de ella.
  const series = useRecurringSeries(props.householdId, { enabled: live });
  const queries = [members, profiles, settings, categories, ownCategories];

  if (queries.some((query) => query.isError)) return <LoadError onRetry={() => queries.forEach((query) => query.isError && void query.refetch())} />;
  if (!members.data || !profiles.data || !settings.data || !categories.data || !ownCategories.data || (live && series.isPending)) return <p className="text-muted">{t("common.loading")}</p>;
  const own = series.data?.items.find((item) => item.id === expense.recurrence?.seriesId);
  const key = ownCategories.data.items.find((category) => category.id === expense.categoryId)?.key;
  return (
    <TargetForm
      {...props}
      members={members.data.items.filter((member) => member.status === "ACTIVE")}
      profiles={profiles.data.items}
      strategy={settings.data.defaultSplitStrategy === "SHARES" ? "SHARES" : "EQUAL"}
      categories={categories.data.items}
      categoryExists={categories.data.items.some((category) => category.key === key)}
      series={!live || !own ? null : own.status === "ACTIVE" && !own.awaitsImport && (own.firstDate ?? own.startDate) === expense.occurrenceDate ? "moves" : "stays"}
    />
  );
}

interface TargetFormProps extends TargetProps {
  members: readonly Member[];
  profiles: readonly MemberProfile[];
  strategy: "EQUAL" | "SHARES";
  categories: readonly Category[];
  /** La categoría del gasto existe en el destino, con la misma clave (CA3). */
  categoryExists: boolean;
  /** Qué pasa con su serie (CA5): se va con él, se queda, o no hay. */
  series: "moves" | "stays" | null;
}

function TargetForm({ householdId, expense: current, target, share, onReload, onShared, members, profiles, strategy, categories, categoryExists, series }: TargetFormProps) {
  const t = useTranslations();
  // Fijado al abrir: se envía la versión que se ha visto, aunque el gasto se vuelva a leer.
  const [expense] = useState(current);
  const [paidBy, setPaidBy] = useState(() => members.find((member) => member.isSelf)?.id ?? "");
  const [categoryId, setCategoryId] = useState("");
  const sending = useRef(false);
  const [touched, setTouched] = useState(false);
  const [initial] = useState(() => defaultDraft(strategy, profiles));
  const [allowed] = useState(() => members.map((member) => member.id));
  const editor = useSplitEditor(initial, expense.amountCents, allowed, profiles);
  const guardianship = guardianshipForDraft(
    members.map((member) => ({ id: member.id, hasAccount: member.hasAccount, active: true })),
    profiles,
  );
  const code = share.isError ? errorCode(share.error) : null;
  // Tras `CATEGORY_REQUIRED` se sigue pidiendo aunque un nuevo envío borre el error.
  const [asked, setAsked] = useState(false);
  const needsCategory = asked || !categoryExists;
  const ready = paidBy !== "" && editor.preview.parts !== null && (!needsCategory || categoryId !== "") && !share.isPending;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    // `isPending` llega al volver a pintar: dos pulsaciones seguidas enviarían dos veces.
    if (!ready || !editor.preview.input || sending.current) return;
    sending.current = true;
    // El reparto sin tocar de un gasto que se lleva su serie va sin lista: así cada ocurrencia se
    // reparte entre quienes toque ese día (RF-GAS-51 CA6). En los demás se envía el que se ha visto.
    const split = touched || series !== "moves" ? { split: { strategy: editor.preview.input.strategy, participants: [...editor.preview.input.participants] } } : {};
    share.mutate(
      { householdId, expenseId: expense.id, targetHouseholdId: target.id, paidByMemberId: paidBy, expectedUpdatedAt: expense.updatedAt, ...split, ...(needsCategory ? { categoryId } : {}) },
      {
        onSettled: () => {
          sending.current = false;
        },
        onSuccess: (result) => onShared({ householdId: result.householdId, expenseId: result.expense.id, discardedTags: result.discardedTags, already: false }),
        onError: (error) => {
          const where = alreadyShared(error);
          if (where) onShared({ ...where, discardedTags: [], already: true });
          else if (errorCode(error) === "CATEGORY_REQUIRED") setAsked(true);
        },
      },
    );
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="share-form">
      <p data-testid="share-visible">{t("expenses.share.visible", { name: target.name })}</p>
      {series ? <p data-testid="share-series-note">{t(series === "moves" ? "expenses.share.seriesMoves" : "expenses.share.seriesStays")}</p> : null}
      <SelectField
        label={t("expenses.form.paidBy")}
        value={paidBy}
        onChange={(event) => setPaidBy(event.target.value)}
        options={members.map((member) => ({ value: member.id, label: member.isSelf ? `${member.displayName} (${t("core.member.you")})` : member.displayName }))}
      />
      {needsCategory ? (
        <SelectField
          label={t("expenses.form.category")}
          hint={t("expenses.share.categoryNeeded", { name: target.name })}
          value={categoryId}
          onChange={(event) => setCategoryId(event.target.value)}
          options={[{ value: "", label: t("expenses.share.chooseCategory") }, ...categories.map((category) => ({ value: category.id, label: `${category.emoji} ${category.name}` }))]}
        />
      ) : null}
      <SplitFields
        editor={editor}
        members={members}
        strategies={SUPPORTED_SPLIT_STRATEGIES}
        participantIds={editor.draft.participants}
        parts={editor.preview.parts}
        error={editor.preview.error}
        showRemaining
        guardianship={guardianship}
        name={(memberId) => members.find((member) => member.id === memberId)?.displayName ?? t("expenses.detail.unknownMember")}
        currency={expense.currency}
        onTouch={() => setTouched(true)}
      />
      {share.isError ? (
        <p role="alert" className="text-danger" data-testid="share-error">
          {failureText(share.error, t)}
        </p>
      ) : null}
      {code === "EXPENSE_CONFLICT" ? (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            share.reset();
            onReload();
          }}
          data-testid="share-reload"
        >
          {t("expenses.form.reload")}
        </Button>
      ) : null}
      <Button type="submit" disabled={!ready}>
        {t("expenses.share.submit")}
      </Button>
    </form>
  );
}

/** Sustituye al detalle de un gasto que ya no está en este hogar: dónde está y qué no se ha llevado. */
export function SharedNotice({ shared }: { shared: SharedExpense }) {
  const t = useTranslations();
  const format = useFormatter();
  const households = useHouseholds();
  const name = households.data?.items.find((item) => item.id === shared.householdId)?.name ?? t("expenses.share.otherHousehold");
  return (
    <Card>
      <output className="flex flex-col gap-2 text-sm" data-testid="expense-shared">
        <span className="font-medium">{t(shared.already ? "expenses.share.alreadyTitle" : "expenses.share.doneTitle", { name })}</span>
        {shared.discardedTags.length > 0 ? (
          <span data-testid="share-discarded-tags">{t("expenses.share.discardedTags", { count: shared.discardedTags.length, names: format.list(shared.discardedTags.map((tag) => `«${tag}»`)) })}</span>
        ) : null}
      </output>
      <Link to="/h/$householdId/expenses/$expenseId" params={{ householdId: shared.householdId, expenseId: shared.expenseId }} className="flex min-h-11 items-center self-start text-sm font-medium text-primary hover:underline" data-testid="expense-shared-open">
        {t("expenses.share.open")}
      </Link>
    </Card>
  );
}
