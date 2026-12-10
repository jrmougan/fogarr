import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { useCreateList } from "@fogarr/module-lists/client/use-lists";
import { Button, Card, Chip, Screen, Text, useTheme } from "@/ui";
import { errorMessage } from "../components/errors";
import { ListCard } from "../components/list-card";
import { ListFormSheet } from "../components/list-form-sheet";
import { OfflineNotice } from "../components/offline-notice";
import { useListsIndex } from "../data/hooks";
import { canWriteHousehold, typesInUse } from "../data/view";

/**
 * Índice de listas (`/h/{id}/lists`, apartado 6.1): las listas que ve el miembro con su
 * progreso, filtro por tipo, «Nueva lista» y «Ver archivadas». Sin conexión enseña lo último
 * guardado (y las instantáneas precargadas para abrir cualquier lista, RF-LIS-17).
 */
export default function ListsHomeScreen() {
  const t = useTranslations();
  const router = useRouter();
  const { spacing } = useTheme();
  const { householdId } = useLocalSearchParams<{ householdId: string }>();
  const household = useHousehold(householdId);
  const index = useListsIndex(householdId, household.data?.member.id ?? "");
  const create = useCreateList();
  const [type, setType] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const lists = index.items;
  const types = typesInUse(lists);
  const shown = type ? lists.filter((list) => (types.includes(list.type) ? list.type : "GENERIC") === type) : lists;
  const canCreate = household.data ? canWriteHousehold(household.data) && household.data.permissions.includes("lists.list.create") : false;
  const open = (listId: string) => router.push(`/h/${householdId}/lists/${listId}`);

  return (
    <Screen>
      <OfflineNotice online={index.online} updatedAt={index.updatedAt} />
      {index.query.isPending ? <Text variant="muted">{index.online ? t("common.loading") : t("lists.app.offlineNoLists")}</Text> : null}
      {index.query.isError && !index.query.data ? (
        <Card>
          <Text variant="danger">{errorMessage(t, index.query.error)}</Text>
          <Button label={t("common.retry")} variant="secondary" onPress={() => void index.query.refetch()} />
        </Card>
      ) : null}
      {types.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityLabel={t("lists.index.filterLabel")} contentContainerStyle={{ gap: spacing.sm }}>
          <Chip label={t("lists.index.allTypes")} selected={type === null} onPress={() => setType(null)} />
          {types.map((value) => (
            <Chip key={value} label={t(`lists.type.${value}`)} selected={type === value} onPress={() => setType(value)} testID={`lists-filter-${value}`} />
          ))}
        </ScrollView>
      ) : null}
      {index.query.data && lists.length === 0 ? <Text testID="lists-empty">{t("lists.index.empty")}</Text> : null}
      {lists.length > 0 && shown.length === 0 ? <Text variant="muted">{t("lists.index.emptyFiltered")}</Text> : null}
      <View style={{ gap: spacing.md }} testID="lists-index">
        {shown.map((list) => (
          <ListCard key={list.id} list={list} onPress={() => open(list.id)} />
        ))}
      </View>
      {canCreate ? (
        <View style={{ gap: spacing.xs }}>
          <Button
            label={t("lists.index.new")}
            disabled={!index.online}
            onPress={() => {
              create.reset();
              setCreating(true);
            }}
            testID="lists-new"
          />
          {!index.online ? <Text variant="muted">{t("lists.app.needsConnection")}</Text> : null}
        </View>
      ) : null}
      <Button label={t("lists.index.archivedLink")} variant="secondary" onPress={() => router.push(`/h/${householdId}/lists/archived`)} testID="lists-archived" />
      <ListFormSheet
        visible={creating}
        mode="create"
        showVisibility={household.data?.type !== "PERSONAL"}
        pending={create.isPending}
        error={create.isError ? errorMessage(t, create.error) : null}
        onClose={() => setCreating(false)}
        onSubmit={(value) =>
          create.mutate(
            { householdId, name: value.name, type: value.type, description: value.description.trim() || null, visibility: value.visibility },
            {
              onSuccess: (list) => {
                setCreating(false);
                open(list.id);
              },
            },
          )
        }
      />
    </Screen>
  );
}
