import { View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { useRestoreList } from "@fogarr/module-lists/client/use-lists";
import { Button, Screen, Text, useTheme } from "@/ui";
import { errorMessage } from "../components/errors";
import { ListCard } from "../components/list-card";
import { OfflineNotice } from "../components/offline-notice";
import { useListsIndex } from "../data/hooks";
import { canWriteHousehold } from "../data/view";

/** Listas archivadas (`/h/{id}/lists/archived`, RF-LIS-03 CA2): de solo lectura, se restauran con conexión. */
export default function ArchivedListsScreen() {
  const t = useTranslations();
  const router = useRouter();
  const { spacing } = useTheme();
  const { householdId } = useLocalSearchParams<{ householdId: string }>();
  const household = useHousehold(householdId);
  const index = useListsIndex(householdId, household.data?.member.id ?? "", { archived: true });
  const restore = useRestoreList();
  const canRestore = household.data ? canWriteHousehold(household.data) && household.data.permissions.includes("lists.list.update") : false;

  return (
    <Screen>
      <Stack.Screen options={{ title: t("lists.archived.title"), headerBackTitle: t("lists.detail.back") }} />
      <OfflineNotice online={index.online} updatedAt={index.updatedAt} />
      {index.query.isPending ? <Text variant="muted">{index.online ? t("common.loading") : t("lists.app.offlineNoLists")}</Text> : null}
      {index.query.data && index.items.length === 0 ? <Text>{t("lists.archived.empty")}</Text> : null}
      {restore.isError ? <Text variant="danger">{errorMessage(t, restore.error)}</Text> : null}
      <View style={{ gap: spacing.md }}>
        {index.items.map((list) => (
          <ListCard key={list.id} list={list} onPress={() => router.push(`/h/${householdId}/lists/${list.id}`)}>
            {canRestore ? (
              <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.lg }}>
                <Button
                  label={index.online ? t("lists.archived.restore") : `${t("lists.archived.restore")} · ${t("lists.app.needsConnection")}`}
                  variant="secondary"
                  disabled={!index.online || restore.isPending}
                  onPress={() => restore.mutate({ householdId, listId: list.id })}
                  testID={`list-restore-${list.id}`}
                />
              </View>
            ) : null}
          </ListCard>
        ))}
      </View>
    </Screen>
  );
}
