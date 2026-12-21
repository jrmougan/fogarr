import { useState } from "react";
import { useTranslations } from "use-intl";
import { useProperties } from "@fogarr/module-maintenance/client/use-properties";
import type { Property } from "@fogarr/module-maintenance/domain/types";
import type { HouseholdView } from "@/core/household";
import { SelectField } from "@/ui";

const storageKey = (householdId: string) => `fogarr_maintenance_property_${householdId}`;

function storedProperty(householdId: string): string | undefined {
  try {
    return window.localStorage.getItem(storageKey(householdId)) ?? undefined;
  } catch {
    return undefined;
  }
}

function storeProperty(householdId: string, propertyId: string | undefined): void {
  try {
    if (propertyId) window.localStorage.setItem(storageKey(householdId), propertyId);
    else window.localStorage.removeItem(storageKey(householdId));
  } catch {
    // Sin almacenamiento, la elección solo vive en la URL.
  }
}

/** Vivienda que filtra: la de la URL o, sin ella, la última elegida; solo si hay varias y sigue activa. */
export function resolveProperty(active: readonly Pick<Property, "id">[] | undefined, fromUrl: string | undefined, stored: string | undefined): string | undefined {
  if (!active) return fromUrl ?? stored;
  if (active.length < 2) return undefined;
  return [fromUrl, stored].find((id) => id !== undefined && active.some((property) => property.id === id));
}

export interface PropertyScope {
  /** Vivienda elegida; sin ella, todas. */
  propertyId: string | undefined;
  /** Viviendas activas. */
  properties: readonly Property[];
  /** Hay más de una: se enseña el selector y, en las filas, el nombre de la vivienda (RF-MAN-01 c). */
  several: boolean;
  choose(propertyId: string | undefined): void;
}

export function usePropertyScope(household: HouseholdView, fromUrl: string | undefined, onUrl: (propertyId: string | undefined) => void): PropertyScope {
  const list = useProperties(household.id);
  const [stored, setStored] = useState(() => storedProperty(household.id));
  const properties = list.data?.items ?? [];
  return {
    propertyId: resolveProperty(list.data?.items, fromUrl, stored),
    properties,
    several: properties.length > 1,
    choose: (propertyId) => {
      storeProperty(household.id, propertyId);
      setStored(propertyId);
      onUrl(propertyId);
    },
  };
}

export function PropertySelector({ scope }: { scope: PropertyScope }) {
  const t = useTranslations();
  if (!scope.several) return null;
  return (
    <SelectField
      label={t("maintenance.common.property")}
      value={scope.propertyId ?? ""}
      options={[{ value: "", label: t("maintenance.common.allProperties") }, ...scope.properties.map((property) => ({ value: property.id, label: property.name }))]}
      onChange={(event) => scope.choose(event.target.value || undefined)}
      data-testid="maintenance-property"
    />
  );
}
