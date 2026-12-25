import { useState } from "react";
import { useTranslations } from "use-intl";
import { useSetListMembers } from "@fogarr/module-lists/client/use-organize";
import type { List } from "@fogarr/module-lists/domain/types";
import { failureText } from "@/core/api";
import { ConfirmDialog } from "@/ui";
import { PeopleField, type Person } from "./people";

/**
 * «Quién está en la lista» (RF-LIS-26 CA2). Quien la creó siempre la ve y no sale; si ya no está en el hogar,
 * puede cambiarla cualquiera de la lista, que no puede quitarse a sí mismo: la perdería de vista sin querer.
 */
export function MembersDialog({ householdId, list, people, me, onClose, onSaved }: { householdId: string; list: List; people: readonly Person[]; me: string; onClose(): void; onSaved(): void }) {
  const t = useTranslations();
  const setMembers = useSetListMembers(householdId, list.id);
  const [selected, setSelected] = useState<string[]>(list.sharedWithMemberIds);
  const others = people.filter((person) => person.id !== me && person.id !== list.createdByMemberId);
  const isCreator = list.createdByMemberId === me;
  // Quien salió del hogar entretanto ya no se manda.
  const memberIds = [...others.filter((person) => selected.includes(person.id)).map((person) => person.id), ...(isCreator ? [] : [me])];
  const removes = others.some((person) => list.sharedWithMemberIds.includes(person.id) && !selected.includes(person.id));

  return (
    <ConfirmDialog
      open
      title={t("lists.sharing.manageTitle", { name: list.name })}
      confirmLabel={t("lists.form.save")}
      cancelLabel={t("lists.form.cancel")}
      pending={setMembers.isPending}
      onCancel={onClose}
      onConfirm={() => setMembers.mutate(memberIds, { onSuccess: onSaved })}
    >
      <div className="flex flex-col gap-3 text-text" data-testid="members-dialog">
        {isCreator ? null : <p className="text-sm">{t("lists.sharing.creatorLeft")}</p>}
        <PeopleField people={others} selected={selected} onChange={setSelected} />
        {removes ? <output className="block text-sm">{t("lists.sharing.losesAssignees")}</output> : null}
        {setMembers.isError ? (
          <p role="alert" className="text-danger">
            {failureText(setMembers.error, t)}
          </p>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
