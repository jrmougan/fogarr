import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { isSingleEmoji } from "@fogarr/core/lib/text";
import { newItemId, useAisles, useDeleteAisle, useReorderAisles, useUpsertAisle } from "@fogarr/module-lists/client/use-lists";
import { AISLE_KEYWORD_MAX, AISLE_LABEL_MAX, customAisleKey, MAX_AISLE_KEYWORDS } from "@fogarr/module-lists/domain/aisles";
import { mergeOrder } from "@fogarr/module-lists/domain/ordering";
import type { Aisle } from "@fogarr/module-lists/domain/types";
import { failureText } from "@/core/api";
import { TextAreaField } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, ConfirmDialog, Icon, Switch, TextField } from "@/ui";
import { cn } from "@/ui/cn";
import { parseKeywords } from "../components/aisle-keywords-text";
import { canWriteHousehold } from "../components/read-only";
import { useAisleVocabulary } from "../components/use-aisle-vocabulary";

/** Pasillos del hogar (RF-LIS-27): orden, visibilidad y pasillos propios. La ruta exige `lists.aisle.manage`. */
export function AislesPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const aisles = useAisles(household.id);
  const names = useAisleVocabulary(household.id);
  const upsert = useUpsertAisle(household.id);
  const reorder = useReorderAisles(household.id);
  const [editing, setEditing] = useState<string | null>(null);
  // La clave del pasillo que se está creando: repetir el envío tras un fallo no crea otro.
  const [creating, setCreating] = useState<string | null>(null);
  const writable = canWriteHousehold(household);

  const saved = aisles.data?.items ?? [];
  // El orden pedido se ve al momento, mientras el servidor lo guarda.
  const items = reorder.isPending ? mergeOrder(saved.map((aisle) => aisle.key), reorder.variables).flatMap((key) => saved.find((aisle) => aisle.key === key) ?? []) : saved;
  const error = reorder.error ?? upsert.error;

  function move(index: number, direction: -1 | 1): void {
    // Con otro cambio de orden en camino no se manda uno más; el botón no se desactiva para no perder el foco.
    if (reorder.isPending) return;
    const order = items.map((aisle) => aisle.key);
    const [key] = order.splice(index, 1);
    if (key === undefined) return;
    order.splice(index + direction, 0, key);
    reorder.mutate(order);
  }

  return (
    <div className="flex flex-col gap-4" data-testid="aisles-page">
      <div className="flex flex-col gap-1">
        <Link to="/h/$householdId/lists" params={{ householdId: household.id }} className="flex min-h-11 items-center self-start text-sm text-primary hover:underline">
          {t("lists.detail.back")}
        </Link>
        <h1 className="text-xl font-bold">{t("lists.aisles.title")}</h1>
        <p className="text-sm text-muted">{t("lists.aisles.intro")}</p>
        {can(household, "lists.item.update") ? (
          <Link to="/h/$householdId/lists/settings/suggestions" params={{ householdId: household.id }} className="flex min-h-11 items-center self-start text-sm text-primary hover:underline">
            {t("lists.index.hiddenLink")}
          </Link>
        ) : null}
      </div>

      {writable ? null : <output className="block rounded-card border border-border bg-surface px-3 py-2 text-sm">{t("lists.detail.readOnlyBanner")}</output>}
      {aisles.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {aisles.isError ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(aisles.error, t)}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(error, t)}
        </p>
      ) : null}

      <ul className="flex flex-col rounded-card border border-border bg-surface" aria-label={t("lists.aisles.list")}>
        {items.map((aisle, index) => {
          const name = names.name(aisle.key);
          return (
            <li key={aisle.key} className="flex flex-col gap-2 border-b border-border px-2 py-1 last:border-b-0" data-testid="aisle" data-aisle={name}>
              <div className="flex items-center gap-1">
                <span aria-hidden="true" className="w-7 shrink-0 text-center">
                  {aisle.emoji}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn("text-sm font-medium break-words", aisle.isHidden && "text-muted")}>{name}</span>
                  {aisle.isHidden ? <span className="text-xs text-muted">{t("lists.aisles.hidden")}</span> : null}
                </span>
                {writable ? (
                  <>
                    <button type="button" disabled={index === 0} onClick={() => move(index, -1)} aria-label={t("lists.aisles.moveUp", { name })} className={iconButton}>
                      <Icon name="ArrowUp" size={18} />
                    </button>
                    <button type="button" disabled={index === items.length - 1} onClick={() => move(index, 1)} aria-label={t("lists.aisles.moveDown", { name })} className={iconButton}>
                      <Icon name="ArrowDown" size={18} />
                    </button>
                    <Switch
                      label={t("lists.aisles.show", { name })}
                      checked={upsert.isPending && upsert.variables.key === aisle.key && upsert.variables.isHidden !== undefined ? !upsert.variables.isHidden : !aisle.isHidden}
                      disabled={upsert.isPending}
                      onChange={(event) => upsert.mutate({ key: aisle.key, isHidden: !event.target.checked })}
                    />
                    <button type="button" aria-expanded={editing === aisle.key} onClick={() => setEditing((current) => (current === aisle.key ? null : aisle.key))} aria-label={t("lists.aisles.edit", { name })} className={iconButton}>
                      <Icon name="Pencil" size={18} />
                    </button>
                  </>
                ) : null}
              </div>
              {editing === aisle.key && writable ? <AisleForm householdId={household.id} aisleKey={aisle.key} aisle={aisle} name={name} onDone={() => setEditing(null)} /> : null}
            </li>
          );
        })}
      </ul>

      {!writable || !aisles.isSuccess ? null : creating === null ? (
        <Button className="self-start" onClick={() => setCreating(customAisleKey(newItemId()))}>
          <Icon name="Plus" size={18} />
          {t("lists.aisles.new")}
        </Button>
      ) : (
        <section className="flex flex-col gap-2" aria-label={t("lists.aisles.newTitle")}>
          <h2 className="font-semibold">{t("lists.aisles.newTitle")}</h2>
          <AisleForm householdId={household.id} aisleKey={creating} aisle={null} name="" onDone={() => setCreating(null)} />
        </section>
      )}
    </div>
  );
}

const iconButton = "flex size-11 shrink-0 items-center justify-center rounded-card text-muted hover:text-text disabled:opacity-30";

/** Alta (`aisle: null`) o edición. De uno de sistema se cambian el emoji y las palabras clave, no el nombre. */
function AisleForm({ householdId, aisleKey, aisle, name, onDone }: { householdId: string; aisleKey: string; aisle: Aisle | null; name: string; onDone(): void }) {
  const t = useTranslations();
  const upsert = useUpsertAisle(householdId);
  const remove = useDeleteAisle(householdId);
  const isSystem = aisle?.isSystem ?? false;
  const [label, setLabel] = useState(aisle?.label ?? "");
  const [emoji, setEmoji] = useState(aisle?.emoji ?? "");
  const [words, setWords] = useState((aisle?.keywords ?? []).join(", "));
  const [deleting, setDeleting] = useState(false);
  const { keywords, problem } = parseKeywords(words);
  const emojiInvalid = emoji.trim() !== "" && !isSingleEmoji(emoji.trim());
  const incomplete = !isSystem && !label.trim();

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (upsert.isPending || incomplete || emojiInvalid || problem) return;
    // Solo lo que ha cambiado: guardar las palabras clave no fija el emoji de sistema como propio.
    const nextEmoji = emoji.trim() || null;
    upsert.mutate(
      { key: aisleKey, ...(isSystem ? {} : { label: label.trim() }), ...(nextEmoji !== (aisle?.emoji ?? null) ? { emoji: nextEmoji } : {}), keywords },
      { onSuccess: onDone },
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-card border border-border bg-background p-3" data-testid="aisle-form">
      {isSystem ? (
        <p className="text-sm text-muted">{t("lists.aisles.systemName")}</p>
      ) : (
        <TextField label={t("lists.aisles.name")} placeholder={t("lists.aisles.namePlaceholder")} value={label} maxLength={AISLE_LABEL_MAX} required onChange={(event) => setLabel(event.target.value)} />
      )}
      <TextField
        label={t("lists.aisles.emoji")}
        value={emoji}
        maxLength={32}
        autoComplete="off"
        {...(isSystem ? { hint: t("lists.aisles.emojiHint") } : {})}
        error={emojiInvalid ? t("lists.aisles.emojiInvalid") : undefined}
        onChange={(event) => setEmoji(event.target.value)}
      />
      <div className="flex flex-col gap-1">
        <TextAreaField label={t("lists.aisles.keywords")} value={words} aria-describedby={`${aisleKey}-keywords`} aria-invalid={problem !== null} onChange={(event) => setWords(event.target.value)} />
        <p id={`${aisleKey}-keywords`} className="text-sm text-muted">
          {t("lists.aisles.keywordsHint")}
        </p>
        {problem ? (
          <p role="alert" className="text-sm text-danger">
            {problem === "tooMany" ? t("lists.aisles.keywordsTooMany", { max: MAX_AISLE_KEYWORDS }) : t("lists.aisles.keywordTooLong", { max: AISLE_KEYWORD_MAX })}
          </p>
        ) : null}
      </div>
      {upsert.isError ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(upsert.error, t)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={upsert.isPending || incomplete || emojiInvalid || problem !== null}>
          {t(aisle ? "lists.aisles.save" : "lists.aisles.create")}
        </Button>
        <Button variant="secondary" onClick={onDone} disabled={upsert.isPending}>
          {t("lists.aisles.cancel")}
        </Button>
        {aisle && !isSystem ? (
          <Button
            variant="danger"
            className="ml-auto"
            onClick={() => {
              remove.reset();
              setDeleting(true);
            }}
          >
            <Icon name="Trash2" size={18} />
            {t("lists.aisles.delete")}
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        open={deleting}
        title={t("lists.aisles.deleteTitle", { name })}
        confirmLabel={t("lists.aisles.delete")}
        cancelLabel={t("lists.aisles.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => setDeleting(false)}
        onConfirm={() => remove.mutate(aisleKey, { onSuccess: onDone })}
      >
        <p>{t("lists.aisles.deleteBody")}</p>
        {remove.isError ? (
          <p role="alert" className="text-danger">
            {failureText(remove.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
    </form>
  );
}
