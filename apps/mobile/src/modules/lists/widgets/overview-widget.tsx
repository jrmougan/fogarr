import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { useHousehold } from "@fogarr/core/client";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import type { WidgetProps } from "@/core/household";
import { Button, Card, Icon, Text, useTheme } from "@/ui";
import { useListsIndex } from "../data/hooks";

/** Listas que enseña el widget. */
const OVERVIEW_LISTS = 5;

/**
 * Widget «Listas» del panel (apartado 8.5): las primeras listas que ve el miembro con sus
 * pendientes (también los cambios aún en la cola). Al verse, deja precargadas las listas para
 * abrirlas sin conexión. Las privadas de otros no llegan: el servidor ya las excluye.
 */
export function ListsOverviewWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const router = useRouter();
  const { colors, spacing } = useTheme();
  const household = useHousehold(householdId);
  const index = useListsIndex(householdId, household.data?.member.id ?? "");
  const lists = index.items.slice(0, OVERVIEW_LISTS);

  return (
    <Card title={title}>
      {index.query.isPending ? <Text variant="muted">{index.online ? t("common.loading") : t("lists.app.offlineNoLists")}</Text> : null}
      {index.query.data && lists.length === 0 ? <Text variant="muted">{t("lists.widgets.overview.empty")}</Text> : null}
      <View testID="widget-lists">
        {lists.map((list) => {
          const pending = list.itemCount - list.checkedCount;
          return (
            <Pressable
              key={list.id}
              accessibilityRole="button"
              onPress={() => router.push(`/h/${householdId}/lists/${list.id}`)}
              style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: MIN_TOUCH_TARGET }}
            >
              <Icon name={list.icon ?? capabilitiesOf(list.type).icon} color={colors.textMuted} size={18} />
              <Text style={{ flex: 1 }} numberOfLines={1}>
                {list.name}
              </Text>
              <Text variant="muted">{pending > 0 ? t("lists.widgets.overview.pending", { count: pending }) : t("lists.widgets.overview.done")}</Text>
            </Pressable>
          );
        })}
      </View>
      <Button label={t("lists.widgets.overview.open")} variant="secondary" onPress={() => router.push(`/h/${householdId}/lists`)} />
    </Card>
  );
}
