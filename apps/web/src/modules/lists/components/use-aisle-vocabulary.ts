import { useTranslations } from "use-intl";
import { useAisles } from "@fogarr/module-lists/client/use-lists";
import { effectiveAisles, isSystemAisle } from "@fogarr/module-lists/domain/aisles";
import type { Aisle } from "@fogarr/module-lists/domain/types";

export interface AisleVocabulary {
  /** En el orden del hogar, con los ocultos; `undefined` mientras no se conoce (vale el de sistema). */
  aisles: readonly Aisle[] | undefined;
  /** Nombre de un pasillo: el que le puso el hogar o el de sistema traducido; sin él, «Sin pasillo». */
  name(key: string | null): string;
  emoji(key: string | null): string | null;
  /** Opciones para elegir pasillo. Uno oculto o borrado solo sale si es el actual: no se pierde al guardar. */
  options(current: string | null): Array<{ value: string; label: string }>;
}

/** Pasillos del hogar (RF-LIS-27) con sus nombres en el idioma de la interfaz. */
export function useAisleVocabulary(householdId: string): AisleVocabulary {
  const t = useTranslations();
  const aisles = useAisles(householdId).data?.items;
  const all = aisles ?? effectiveAisles([]);
  const find = (key: string | null) => all.find((aisle) => aisle.key === key);
  const name = (key: string | null) => find(key)?.label ?? (key !== null && isSystemAisle(key) ? t(`lists.aisle.${key}`) : t("lists.aisle.none"));
  const label = (key: string) => [find(key)?.emoji, name(key)].filter(Boolean).join(" ");
  return {
    aisles,
    name,
    emoji: (key) => find(key)?.emoji ?? null,
    options(current) {
      const known = all.flatMap((aisle) => {
        if (!aisle.isHidden) return [{ value: aisle.key, label: label(aisle.key) }];
        return aisle.key === current ? [{ value: aisle.key, label: t("lists.item.aisleHidden", { name: label(aisle.key) }) }] : [];
      });
      const gone = current !== null && !find(current) ? [{ value: current, label: t("lists.item.aisleDeleted") }] : [];
      return [{ value: "", label: t("lists.aisle.none") }, ...known, ...gone];
    },
  };
}
