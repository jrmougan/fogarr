import { useState } from "react";
import { View } from "react-native";
import { useTranslations } from "use-intl";
import { SYSTEM_AISLES } from "@fogarr/module-lists/domain/aisles";
import type { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { parseQuantity } from "@fogarr/module-lists/domain/quantity";
import { ITEM_NAME_MAX, ITEM_NOTE_MAX, ITEM_UNIT_MAX, type ListItem } from "@fogarr/module-lists/domain/types";
import { Field } from "@/core/components";
import { Button, Chip, Sheet, Text, useTheme } from "@/ui";
import type { ItemChanges } from "../data/hooks";

interface Draft {
  name: string;
  quantity: string;
  unit: string;
  note: string;
  aisleKey: string | null;
  assignedToMemberId: string | null;
}

const draftOf = (item: ListItem): Draft => ({
  name: item.name,
  quantity: item.quantity ?? "",
  unit: item.unit ?? "",
  note: item.note ?? "",
  aisleKey: item.aisleKey,
  assignedToMemberId: item.assignedToMemberId,
});

/** Solo lo que cambió: la edición es campo a campo (RF-LIS-09 CA1, RF-LIS-18 CA3). */
export function changesOf(item: ListItem, draft: Draft, caps: { quantity: boolean; unit: boolean; aisles: boolean }): ItemChanges | "invalid-quantity" {
  const changes: ItemChanges = {};
  const name = draft.name.trim();
  if (name && name !== item.name) changes.name = name.slice(0, ITEM_NAME_MAX);
  if (caps.quantity) {
    const raw = draft.quantity.trim();
    const quantity = raw === "" ? null : parseQuantity(raw);
    if (raw !== "" && quantity === null) return "invalid-quantity";
    if (quantity !== item.quantity) changes.quantity = quantity;
  }
  if (caps.unit) {
    const unit = draft.unit.trim() || null;
    if (unit !== item.unit) changes.unit = unit;
  }
  const note = draft.note.trim() || null;
  if (note !== item.note) changes.note = note;
  if (caps.aisles && draft.aisleKey !== item.aisleKey) changes.aisleKey = draft.aisleKey;
  if (draft.assignedToMemberId !== item.assignedToMemberId) changes.assignedToMemberId = draft.assignedToMemberId;
  return changes;
}

/**
 * Hoja de edición de un elemento (apartado 6.2): nombre, cantidad y unidad (según el tipo),
 * pasillo (en la compra), a quién se asigna y nota. Guardar y borrar van por la cola: también
 * sin conexión.
 */
export interface ItemSheetProps {
  item: ListItem | null;
  caps: ReturnType<typeof capabilitiesOf>;
  assignees: ReadonlyArray<{ id: string; name: string }>;
  canRemove: boolean;
  onSave: (item: ListItem, changes: ItemChanges) => void;
  onDelete: (item: ListItem) => void;
  onClose: () => void;
}

export function ItemSheet(props: ItemSheetProps) {
  const t = useTranslations();
  return (
    <Sheet visible={props.item !== null} title={t("lists.item.title")} closeLabel={t("lists.app.close")} onClose={props.onClose} testID="item-sheet">
      {/* Un formulario por elemento abierto: su borrador nace de él y un refresco no lo pisa. */}
      {props.item ? <ItemForm key={props.item.id} {...props} item={props.item} /> : null}
    </Sheet>
  );
}

function ItemForm({ item, caps, assignees, canRemove, onSave, onDelete, onClose }: ItemSheetProps & { item: ListItem }) {
  const t = useTranslations();
  const { spacing } = useTheme();
  const [draft, setDraft] = useState<Draft>(() => draftOf(item));
  const [invalid, setInvalid] = useState(false);

  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));

  function save(): void {
    const changes = changesOf(item, draft, caps);
    if (changes === "invalid-quantity") {
      setInvalid(true);
      return;
    }
    if (Object.keys(changes).length > 0) onSave(item, changes);
    onClose();
  }

  return (
    <>
      <Field label={t("lists.item.name")} value={draft.name} onChangeText={(name) => set({ name })} maxLength={ITEM_NAME_MAX} autoCapitalize="sentences" autoCorrect testID="item-name" />
      {caps.quantity ? (
        <View style={{ flexDirection: "row", gap: spacing.md }}>
          <View style={{ flex: 1 }}>
            <Field
              label={t("lists.item.quantity")}
              value={draft.quantity}
              onChangeText={(quantity) => {
                set({ quantity });
                setInvalid(false);
              }}
              keyboardType="decimal-pad"
              invalid={invalid}
              testID="item-quantity"
            />
          </View>
          {caps.unit ? (
            <View style={{ flex: 1 }}>
              <Field label={t("lists.item.unit")} value={draft.unit} onChangeText={(unit) => set({ unit })} maxLength={ITEM_UNIT_MAX} testID="item-unit" />
            </View>
          ) : null}
        </View>
      ) : null}
      {invalid ? <Text variant="danger">{t("lists.item.quantityInvalid")}</Text> : null}
      {caps.aisles ? (
        <View style={{ gap: spacing.sm }}>
          <Text variant="muted">{t("lists.item.aisle")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
            {SYSTEM_AISLES.map((aisle) => (
              <Chip key={aisle.key} label={`${aisle.emoji} ${t(`lists.aisle.${aisle.key}`)}`} selected={draft.aisleKey === aisle.key} onPress={() => set({ aisleKey: aisle.key })} />
            ))}
            <Chip label={t("lists.aisle.none")} selected={draft.aisleKey === null} onPress={() => set({ aisleKey: null })} />
          </View>
        </View>
      ) : null}
      {assignees.length > 1 ? (
        <View style={{ gap: spacing.sm }}>
          <Text variant="muted">{t("lists.item.assignee")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
            <Chip label={t("lists.item.nobody")} selected={draft.assignedToMemberId === null} onPress={() => set({ assignedToMemberId: null })} />
            {assignees.map((member) => (
              <Chip key={member.id} label={member.name} selected={draft.assignedToMemberId === member.id} onPress={() => set({ assignedToMemberId: member.id })} />
            ))}
          </View>
        </View>
      ) : null}
      <Field label={t("lists.item.note")} value={draft.note} onChangeText={(note) => set({ note })} maxLength={ITEM_NOTE_MAX} multiline autoCapitalize="sentences" autoCorrect testID="item-note" />
      <Button label={t("lists.item.save")} onPress={save} testID="item-save" />
      {canRemove ? <Button label={t("lists.item.delete")} variant="danger" onPress={() => onDelete(item)} testID="item-delete" /> : null}
    </>
  );
}
