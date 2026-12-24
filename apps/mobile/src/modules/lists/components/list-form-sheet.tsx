import { useState } from "react";
import { View } from "react-native";
import { useTranslations } from "use-intl";
import { DEFAULT_LIST_TYPE } from "@fogarr/module-lists/domain/list-types";
import { LIST_DESCRIPTION_MAX, LIST_NAME_MAX, LIST_TYPES, type ListType } from "@fogarr/module-lists/domain/types";
import type { SelectableVisibility } from "@fogarr/module-lists/domain/visibility";
import { Field } from "@/core/components";
import { Button, Chip, Sheet, Text, useTheme } from "@/ui";

/** Compartirla con algunas personas se elige en la web (RF-LIS-26); aquí se conserva si ya lo está. */
const VISIBILITIES: readonly SelectableVisibility[] = ["HOUSEHOLD", "PRIVATE"];

export interface ListFormValue {
  name: string;
  type: ListType;
  description: string;
  visibility: SelectableVisibility;
}

/**
 * Hoja «Nueva lista» / «Editar lista» (apartado 6.1): nombre, tipo (solo al crear: no se puede
 * cambiar, RF-LIS-01 CA4), descripción y quién la ve («Todo el hogar» / «Solo yo»; no en el
 * hogar personal, RF-LIS-02 CA4). Exige conexión (RF-LIS-18 CA5).
 */
export interface ListFormSheetProps {
  visible: boolean;
  mode: "create" | "edit";
  initial?: ListFormValue;
  showVisibility: boolean;
  pending: boolean;
  error: string | null;
  onSubmit: (value: ListFormValue) => void;
  onClose: () => void;
}

export function ListFormSheet(props: ListFormSheetProps) {
  const t = useTranslations();
  return (
    <Sheet visible={props.visible} title={t(props.mode === "create" ? "lists.form.createTitle" : "lists.form.editTitle")} closeLabel={t("lists.app.close")} onClose={props.onClose} testID="list-form">
      {/* Se monta al abrir: el borrador nace de `initial` y un refresco no lo pisa (RF-LIS-16 CA5). */}
      {props.visible ? <ListForm {...props} /> : null}
    </Sheet>
  );
}

function ListForm({ mode, initial, showVisibility, pending, error, onSubmit }: ListFormSheetProps) {
  const t = useTranslations();
  const { spacing } = useTheme();
  const [value, setValue] = useState<ListFormValue>(() => initial ?? { name: "", type: DEFAULT_LIST_TYPE, description: "", visibility: "HOUSEHOLD" });
  const name = value.name.trim();
  return (
    <>
      <Field
        label={t("lists.form.name")}
        value={value.name}
        onChangeText={(text) => setValue((current) => ({ ...current, name: text }))}
        placeholder={t("lists.form.namePlaceholder")}
        maxLength={LIST_NAME_MAX}
        autoCapitalize="sentences"
        autoCorrect
        testID="list-form-name"
      />
      {mode === "create" ? (
        <View style={{ gap: spacing.sm }}>
          <Text variant="muted">{t("lists.form.type")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
            {LIST_TYPES.map((type) => (
              <Chip key={type} label={t(`lists.type.${type}`)} selected={value.type === type} onPress={() => setValue((current) => ({ ...current, type }))} testID={`list-form-type-${type}`} />
            ))}
          </View>
          <Text variant="muted">{t("lists.form.typeFixed")}</Text>
        </View>
      ) : null}
      <Field
        label={t("lists.form.description")}
        value={value.description}
        onChangeText={(text) => setValue((current) => ({ ...current, description: text }))}
        maxLength={LIST_DESCRIPTION_MAX}
        autoCapitalize="sentences"
        autoCorrect
        multiline
      />
      {showVisibility ? (
        <View style={{ gap: spacing.sm }}>
          <Text variant="muted">{t("lists.form.visibility")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
            {VISIBILITIES.map((visibility) => (
              <Chip
                key={visibility}
                label={t(`lists.visibility.${visibility}`)}
                selected={value.visibility === visibility}
                onPress={() => setValue((current) => ({ ...current, visibility }))}
                testID={`list-form-visibility-${visibility}`}
              />
            ))}
          </View>
          {value.visibility === "PRIVATE" ? <Text variant="muted">{t("lists.form.privateHint")}</Text> : null}
        </View>
      ) : null}
      {error ? <Text variant="danger">{error}</Text> : null}
      <Button label={t(mode === "create" ? "lists.form.create" : "lists.form.save")} disabled={pending || name.length === 0} onPress={() => onSubmit({ ...value, name })} testID="list-form-submit" />
    </>
  );
}
