import { useLocale, useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { sharedWithOthers } from "@fogarr/module-lists/domain/sharing";
import type { ListSummary } from "@fogarr/module-lists/domain/types";
import type { HouseholdView } from "@/core/household";
import { CheckboxField } from "@/ui";

export interface Person {
  id: string;
  name: string;
}

/** Miembros activos del hogar (los invitados temporales no usan Listas), con cuenta o sin ella. */
export function useActivePeople(householdId: string): Person[] {
  const members = useMembers(householdId);
  return (members.data?.items ?? []).filter((member) => member.status === "ACTIVE" && member.role !== "GUEST").map((member) => ({ id: member.id, name: member.displayName }));
}

/** «Compartida con Ana y Luis», o `null` si la lista no es de algunas personas. */
export function useSharedText(household: HouseholdView): (list: ListSummary) => string | null {
  const t = useTranslations();
  const locale = useLocale();
  const people = useActivePeople(household.id);
  return (list) => {
    const others = sharedWithOthers(list, household.member.id);
    if (others === null) return null;
    if (others.length === 0) return t("lists.sharing.alone");
    const names = others.flatMap((id) => people.find((person) => person.id === id)?.name ?? []);
    return names.length > 0 ? t("lists.sharing.with", { names: new Intl.ListFormat(locale, { type: "conjunction" }).format(names) }) : t("lists.sharing.some");
  };
}

/** Casillas para elegir con quién se comparte una lista. */
export function PeopleField({ people, selected, onChange }: { people: readonly Person[]; selected: readonly string[]; onChange(ids: string[]): void }) {
  const t = useTranslations();
  return (
    <fieldset className="flex flex-col gap-2" data-testid="list-people">
      <legend className="mb-1 text-sm font-medium">{t("lists.sharing.people")}</legend>
      <p className="text-sm text-muted">{people.length === 0 ? t("lists.sharing.nobodyElse") : t("lists.sharing.peopleHint")}</p>
      {people.map((person) => (
        <CheckboxField
          key={person.id}
          label={person.name}
          checked={selected.includes(person.id)}
          onChange={(event) => onChange(event.target.checked ? [...selected, person.id] : selected.filter((id) => id !== person.id))}
        />
      ))}
      {people.length > 0 && !people.some((person) => selected.includes(person.id)) ? <p className="text-sm text-muted">{t("lists.sharing.nobodyTicked")}</p> : null}
    </fieldset>
  );
}
