import { useTranslations } from "use-intl";
import type { Member } from "@fogarr/core/contract";
import type { SplitEditor } from "@fogarr/module-expenses/client/use-split-editor";
import { chargesFor, type Guardianship } from "@fogarr/module-expenses/domain/guardians";
import { accountlessHint } from "@fogarr/module-expenses/domain/split-draft";
import type { SplitPart } from "@fogarr/module-expenses/domain/splits";
import type { InputSplitStrategy } from "@fogarr/module-expenses/domain/types";
import { Button, SelectField } from "@/ui";
import { GuardianCharges } from "./guardian-charges";
import { useMoney } from "./use-money";

interface SplitFieldsProps {
  editor: SplitEditor;
  /** Quienes pueden participar, en orden canónico. */
  members: readonly Member[];
  strategies: readonly InputSplitStrategy[];
  /** Quienes participan y sus partes: en un gasto guardado sin tocar, no son las del editor. */
  participantIds: readonly string[];
  parts: readonly SplitPart[] | null;
  /** Código de lo que no cuadra, o `null`. */
  error: string | null;
  /** Decir lo que falta o sobra para cuadrar (no, si aún no se ha tocado el reparto). */
  showRemaining: boolean;
  /** Tutores que valdrían al guardar (RF-GAS-19). */
  guardianship: Guardianship;
  /** Nombre de cualquier miembro: un tutor de entonces pudo salir del hogar. */
  name(memberId: string): string;
  currency: string;
  /** Se llama justo antes de cada cambio del reparto. */
  onTouch(): void;
}

/**
 * Editor de reparto (apartado 6 de la especificación): estrategia, participantes y valores, con la parte de
 * cada uno en vivo y, si tiene tutores, quién la paga. Lo usan el formulario de un gasto y el diálogo de pasarlo a otro hogar.
 */
export function SplitFields({ editor, members, strategies, participantIds, parts, error, showRemaining, guardianship, name, currency, onTouch }: SplitFieldsProps) {
  const t = useTranslations();
  const { money } = useMoney();
  const { draft, preview } = editor;
  const valued = draft.strategy === "CUSTOM" || draft.strategy === "PERCENT" || draft.strategy === "SHARES";
  const partOf = (memberId: string) => parts?.find((part) => part.memberId === memberId)?.amountCents;
  const nameList = (ids: readonly string[]) => ids.map(name).join(", ");
  const charges = chargesFor(parts ?? [], guardianship);
  // Participa alguien sin cuenta ni tutores: se desaconseja y se propone repartir por pesos entre
  // los adultos o quitarlo, sin bloquear el guardado (RF-GAS-18 CA4).
  const hint = accountlessHint(
    participantIds,
    members.map((member) => ({ id: member.id, hasAccount: member.hasAccount, active: member.status === "ACTIVE", hasGuardians: guardianship.has(member.id) })),
    parts,
  );
  const remainingText = () => {
    if (preview.remaining === null || preview.remaining === 0 || !showRemaining) return null;
    if (draft.strategy === "CUSTOM") {
      return preview.remaining > 0 ? t("expenses.form.missing", { amount: money(preview.remaining, currency) }) : t("expenses.form.over", { amount: money(-preview.remaining, currency) });
    }
    const points = Math.abs(preview.remaining) / 100;
    return preview.remaining > 0 ? t("expenses.form.missingPercent", { percent: points }) : t("expenses.form.overPercent", { percent: points });
  };
  const remaining = remainingText();

  return (
    <>
      <SelectField
        label={t("expenses.form.strategy")}
        value={draft.strategy}
        onChange={(event) => {
          onTouch();
          editor.setStrategy(event.target.value as InputSplitStrategy);
        }}
        options={strategies.map((value) => ({ value, label: t(`expenses.strategy.${value}`) }))}
      />
      <ul className="flex flex-col gap-2" data-testid="split-editor">
        {members.map((member) => {
          const included = draft.participants.includes(member.id);
          const part = partOf(member.id);
          const label = member.status === "ACTIVE" ? member.displayName : t("expenses.form.formerMember", { name: member.displayName });
          const own = charges.filter((charge) => charge.dependentMemberId === member.id);
          return (
            <li key={member.id} className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3" data-member={member.displayName}>
              <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
                <input
                  type={draft.strategy === "EXCLUSIVE" ? "radio" : "checkbox"}
                  name="split-participant"
                  className="size-4 accent-primary"
                  checked={included}
                  onChange={(event) => {
                    onTouch();
                    editor.toggle(member.id, draft.strategy === "EXCLUSIVE" ? true : event.target.checked);
                  }}
                />
                <span className="truncate text-sm font-medium">{label}</span>
              </label>
              {valued && included ? (
                <input
                  aria-label={t(`expenses.form.valueOf.${draft.strategy}`, { name: member.displayName })}
                  className="min-h-11 w-24 rounded-card border border-border bg-background px-3 text-right text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  inputMode={draft.strategy === "SHARES" ? "numeric" : "decimal"}
                  value={draft.values[member.id] ?? ""}
                  onChange={(event) => {
                    onTouch();
                    editor.setValue(member.id, event.target.value);
                  }}
                />
              ) : null}
              <span className="w-24 text-right text-sm tabular-nums text-muted" data-testid="split-part">
                {part === undefined ? "—" : money(part, currency)}
              </span>
              <GuardianCharges charges={own.map((charge) => ({ memberId: charge.guardianMemberId, amountCents: charge.amountCents }))} currency={currency} name={name} />
            </li>
          );
        })}
      </ul>
      {hint ? (
        <div role="note" className="flex flex-col gap-2 rounded-card border border-primary p-3" data-testid="split-accountless-hint">
          <p className="text-sm">{t("expenses.form.accountlessHint", { count: hint.accountless.length, names: nameList(hint.accountless) })}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              data-testid="split-accountless-shares"
              onClick={() => {
                onTouch();
                editor.shareAmong(hint.adults);
              }}
            >
              {t("expenses.form.accountlessShares")}
            </Button>
            {hint.canExclude ? (
              <Button
                variant="secondary"
                data-testid="split-accountless-exclude"
                onClick={() => {
                  onTouch();
                  editor.exclude(hint.accountless);
                }}
              >
                {t("expenses.form.accountlessExclude", { names: nameList(hint.accountless) })}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {remaining ? (
        <p aria-live="polite" className="text-sm text-danger" data-testid="split-remaining">
          {remaining}
        </p>
      ) : error ? (
        <p aria-live="polite" className="text-sm text-danger" data-testid="split-error">
          {t(`expenses.errors.${error}`)}
        </p>
      ) : null}
    </>
  );
}
