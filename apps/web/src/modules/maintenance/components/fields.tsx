import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { useAssets } from "@fogarr/module-maintenance/client/use-assets";
import { MAX_RECURRENCE_EVERY } from "@fogarr/module-maintenance/domain/schedule";
import { MAINTENANCE_RECURRENCE_ANCHORS, MAINTENANCE_RECURRENCE_UNITS, type Property } from "@fogarr/module-maintenance/domain/types";
import { toggled } from "@/core/components";
import { Button, CheckboxField, Icon, SelectField, TextField } from "@/ui";
import { newLine, type LineItem, type RecurrenceDraft } from "./task-draft";

/** Vivienda; con una sola activa no se enseña (RF-MAN-01 c), salvo que lo guardado esté en otra. */
export function PropertyField({ properties, value, onChange }: { properties: readonly Property[]; value: string; onChange(propertyId: string): void }) {
  const t = useTranslations();
  if (properties.length < 2 && properties.some((property) => property.id === value)) return null;
  if (properties.length === 0) return null;
  return (
    <SelectField label={t("maintenance.common.property")} value={value} options={properties.map((property) => ({ value: property.id, label: property.name }))} onChange={(event) => onChange(event.target.value)} />
  );
}

/** Estancia de la vivienda elegida, opcional. */
export function RoomField({ properties, propertyId, value, onChange }: { properties: readonly Property[]; propertyId: string; value: string; onChange(roomId: string): void }) {
  const t = useTranslations();
  const rooms = properties.find((property) => property.id === propertyId)?.rooms ?? [];
  if (rooms.length === 0) return null;
  return (
    <SelectField
      label={t("maintenance.common.room")}
      value={value}
      options={[{ value: "", label: t("maintenance.common.noRoom") }, ...rooms.map((room) => ({ value: room.id, label: room.name }))]}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** Elemento de la vivienda, opcional. Carga todas las páginas; `current` puede estar retirado y no salir en ellas. */
export function AssetField({
  householdId,
  propertyId,
  value,
  current,
  emptyLabel,
  onChange,
}: {
  householdId: string;
  propertyId?: string | undefined;
  value: string;
  current?: { id: string; name: string } | undefined;
  emptyLabel?: string;
  onChange(assetId: string): void;
}) {
  const t = useTranslations();
  const { data, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = useAssets(householdId, propertyId ? { propertyId } : {});
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  const assets = (data?.pages ?? []).flatMap((page) => page.items).map((asset) => ({ value: asset.id, label: asset.roomName ? `${asset.name} · ${asset.roomName}` : asset.name }));
  const missing = current && !assets.some((asset) => asset.value === current.id) ? [{ value: current.id, label: current.name }] : [];
  return (
    <SelectField
      label={t("maintenance.common.asset")}
      value={value}
      options={[{ value: "", label: emptyLabel ?? t("maintenance.common.noAsset") }, ...missing, ...assets]}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** «Cada N periodos», contando desde la fecha prevista o desde el día en que se hizo (RF-MAN-18 y 19). */
export function RecurrenceFields({ draft, set }: { draft: RecurrenceDraft; set(patch: Partial<RecurrenceDraft>): void }) {
  const t = useTranslations();
  const { unit, anchor } = draft;
  return (
    <>
      <SelectField
        label={t("core.reminders.form.repeat")}
        value={unit}
        options={[{ value: "", label: t("core.reminders.form.repeatNone") }, ...MAINTENANCE_RECURRENCE_UNITS.map((value) => ({ value, label: t(`core.reminders.form.repeat${value}`) }))]}
        onChange={(event) => set({ unit: MAINTENANCE_RECURRENCE_UNITS.find((value) => value === event.target.value) ?? "" })}
      />
      {unit === "" ? null : (
        <>
          <TextField
            label={t(`core.reminders.form.every${unit}`)}
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_RECURRENCE_EVERY}
            step={1}
            value={draft.every}
            required
            onChange={(event) => set({ every: event.target.value })}
          />
          <SelectField
            label={t("core.reminders.form.anchor")}
            hint={t(`core.reminders.form.anchor${anchor}Hint`)}
            value={anchor}
            options={MAINTENANCE_RECURRENCE_ANCHORS.map((value) => ({ value, label: t(`core.reminders.form.anchor${value}`) }))}
            onChange={(event) => set({ anchor: event.target.value === "COMPLETION" ? "COMPLETION" : "DUE" })}
          />
        </>
      )}
    </>
  );
}

/** Lista de textos cortos (pasos o consumibles): añadir, editar y quitar. Las vacías no se envían. */
export function LinesField({ legend, hint, itemLabel, addLabel, max, maxLength, value, onChange }: {
  legend: string;
  hint?: string;
  /** Etiqueta de cada campo, con su número. */
  itemLabel(position: number): string;
  addLabel: string;
  max: number;
  maxLength: number;
  value: readonly LineItem[];
  onChange(lines: LineItem[]): void;
}) {
  const t = useTranslations();
  const hintId = useId();
  const list = useRef<HTMLUListElement>(null);
  const focusLast = useRef(false);
  useEffect(() => {
    if (!focusLast.current) return;
    focusLast.current = false;
    list.current?.querySelector<HTMLInputElement>("li:last-child input")?.focus();
  });
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" aria-describedby={hint ? hintId : undefined}>
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      {hint ? (
        <p id={hintId} className="text-sm text-muted">
          {hint}
        </p>
      ) : null}
      <ul ref={list} className="flex flex-col gap-2">
        {value.map((line, index) => (
          <li key={line.key} className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <TextField label={itemLabel(index + 1)} value={line.text} maxLength={maxLength} onChange={(event) => onChange(value.map((item) => (item.key === line.key ? { ...item, text: event.target.value } : item)))} />
            </div>
            <Button variant="ghost" onClick={() => onChange(value.filter((item) => item.key !== line.key))} aria-label={t("maintenance.common.removeOf", { name: itemLabel(index + 1) })}>
              <Icon name="X" />
            </Button>
          </li>
        ))}
      </ul>
      {value.length < max ? (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            focusLast.current = true;
            onChange([...value, newLine()]);
          }}
        >
          <Icon name="Plus" />
          {addLabel}
        </Button>
      ) : null}
    </fieldset>
  );
}

/** Valor de «lo hizo un profesional» en el desplegable. */
const PROFESSIONAL = "professional";

/** Quién lo hizo: un miembro o, con `null`, un profesional. */
export function PerformerField({ householdId, value, onChange }: { householdId: string; value: string | null; onChange(memberId: string | null): void }) {
  const t = useTranslations();
  const members = useMembers(householdId, { includeInactive: true }).data?.items ?? [];
  return (
    <SelectField
      label={t("maintenance.work.performedBy")}
      value={value ?? PROFESSIONAL}
      options={[
        ...members.filter((member) => member.status === "ACTIVE" || member.id === value).map((member) => ({ value: member.id, label: member.isSelf ? `${member.displayName} (${t("core.member.you")})` : member.displayName })),
        { value: PROFESSIONAL, label: t("maintenance.work.professional") },
      ]}
      onChange={(event) => onChange(event.target.value === PROFESSIONAL ? null : event.target.value)}
    />
  );
}

/** Miembros activos (y los ya elegidos) como casillas; dice quién no recibirá avisos (RF-MAN-29 b). */
export function MembersField({ householdId, legend, value, onChange }: { householdId: string; legend: string; value: readonly string[]; onChange(memberIds: string[]): void }) {
  const t = useTranslations();
  const [initial] = useState(value);
  const members = useMembers(householdId, { includeInactive: true });
  const people = (members.data?.items ?? []).filter((member) => member.status === "ACTIVE" || initial.includes(member.id));
  return (
    <fieldset className="flex flex-col gap-2" data-testid="maintenance-members">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      {people.map((member) => {
        const note = member.status !== "ACTIVE" ? "notActive" : member.hasAccount ? null : "noAccount";
        return (
          <CheckboxField
            key={member.id}
            label={member.displayName}
            {...(note ? { description: t(`core.reminders.form.${note}`) } : {})}
            checked={value.includes(member.id)}
            onChange={(event) => onChange(toggled(value, member.id, event.target.checked))}
          />
        );
      })}
    </fieldset>
  );
}
