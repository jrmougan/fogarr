import { useTranslations } from "use-intl";
import { toPlainDate } from "@fogarr/core/lib/dates";
import { itemKey, pendingItems } from "@fogarr/module-pets/client/care-marks";
import { useToday, type TodayBoard } from "@fogarr/module-pets/client/use-today";
import type { TodayItem } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { MarkRow } from "./mark-row";
import { Loaded, mayDo, useFormat, useMemberName } from "./shared";
import { UnconfirmedDoses } from "./unconfirmed-doses";

/** Rutinas y tomas de hoy, por hora (RF-MAS-102). `careTaskId`: la rutina que se destaca. */
export function TodayList({ household, board, items = board.view.items, showPet = true, careTaskId }: { household: HouseholdView; board: TodayBoard; items?: readonly TodayItem[]; showPet?: boolean; careTaskId?: string | undefined }) {
  const t = useTranslations();
  const memberName = useMemberName(household.id);
  const { dateTime } = useFormat(household);
  // La primera hora de la rutina que sigue sin marcar; si no queda ninguna, la primera.
  const own = careTaskId === undefined ? [] : items.filter((item) => item.careTaskId === careTaskId);
  const highlighted = (own.find((item) => item.log === null) ?? own[0])?.id;
  return (
    <ul className="flex flex-col gap-2" data-testid="today-list">
      {items.map((item) => {
        const isDose = item.kind === "DOSE";
        const key = itemKey(item);
        // Una toma de otro día que sigue sin marcar lleva también su día.
        const isOtherDay = item.scheduledAt !== null && toPlainDate(new Date(item.scheduledAt), household.timezone) !== board.view.date;
        const time = isOtherDay ? dateTime(item.scheduledAt as string) : item.time;
        const pet = item.petName ?? t("pets.care.allPets");
        const who = item.assigneeMemberIds.length > 0 ? t("pets.today.assigned", { names: item.assigneeMemberIds.map(memberName).join(", ") }) : item.kind === "ROUTINE" ? t("pets.today.anyone") : null;
        return (
          <MarkRow
            key={item.id}
            household={household}
            isDose={isDose}
            title={item.title}
            name={t("pets.today.rowName", { title: item.title, pet, time })}
            time={time}
            facts={[showPet ? pet : null, item.detail, who].filter(Boolean).join(" · ")}
            status={item.status}
            log={item.log}
            sending={board.isSending(key)}
            outcome={board.outcome(key)}
            canMark={mayDo(household, isDose ? "pets.medication.logDose" : "pets.care.log")}
            highlighted={item.id === highlighted}
            onMark={(done) => void board.markItem(item, done)}
            onUndo={() => void board.undoItem(item)}
          />
        );
      })}
    </ul>
  );
}

/**
 * «Hoy» entero: lo que falta por confirmar, siempre arriba, y lo que toca. Con `petId`, lo de una mascota;
 * con `max`, solo lo pendiente (y lo recién marcado, para poder deshacerlo): el panel.
 */
export function TodayPanel({ household, petId, careTaskId, max }: { household: HouseholdView; petId?: string; careTaskId?: string | undefined; max?: number }) {
  const t = useTranslations();
  const { query, board } = useToday(household.id, { memberId: household.member.id, timeZone: household.timezone, ...(petId ? { petId } : {}) });
  return (
    <Loaded query={query}>
      {() => {
        if (board === null) return null;
        const { items, unconfirmed, settled } = board.view;
        const left = pendingItems(board.view).length;
        const relevant = max === undefined ? items : items.filter((item) => item.log === null || board.isTouched(itemKey(item)));
        const shown = relevant.slice(0, max);
        const text = items.length === 0 ? (unconfirmed.length + settled.length === 0 ? t("pets.today.empty") : null) : left === 0 ? t("pets.today.allDone") : t("pets.today.left", { count: left });
        return (
          <div className="flex flex-col gap-4" data-testid="pets-today">
            {query.isError ? (
              <output className="block text-sm text-danger">
                {t("pets.today.stale")}
              </output>
            ) : null}
            <UnconfirmedDoses household={household} board={board} />
            {text ? (
              <p className="text-sm text-muted" data-testid="today-summary">
                {text}
              </p>
            ) : null}
            {shown.length > 0 ? <TodayList household={household} board={board} items={shown} showPet={petId === undefined} careTaskId={careTaskId} /> : null}
            {relevant.length > shown.length ? <p className="text-sm text-muted">{t("pets.today.hidden", { count: relevant.length - shown.length })}</p> : null}
            {careTaskId !== undefined && !items.some((item) => item.careTaskId === careTaskId) ? (
              <p className="text-sm" data-testid="care-task-not-today">
                {t("pets.today.notToday")}
              </p>
            ) : null}
          </div>
        );
      }}
    </Loaded>
  );
}
