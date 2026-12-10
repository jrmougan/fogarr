import { Pressable, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useFormatter, useTranslations } from "use-intl";
import type { Notification } from "@fogarr/core/contract";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { useMarkNotificationsRead, useNotifications, useUnreadNotificationCount } from "@fogarr/core/client";
import { inboxItems, inboxTarget } from "@/core/notifications";
import { Button, Card, Screen, Text, useTheme } from "@/ui";

function NotificationRow({ item, onPress }: { item: Notification; onPress: () => void }) {
  const t = useTranslations();
  const format = useFormatter();
  const { colors, radii, spacing } = useTheme();
  const unread = item.readAt === null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={unread ? t("core.notifications.unread") : undefined}
      onPress={onPress}
      testID={`notification-${item.id}`}
      style={({ pressed }) => ({
        minHeight: MIN_TOUCH_TARGET,
        flexDirection: "row",
        gap: spacing.md,
        padding: spacing.md,
        borderRadius: radii.md,
        borderWidth: 1,
        borderColor: unread ? colors.primary : colors.border,
        backgroundColor: colors.surface,
        opacity: pressed ? 0.8 : 1,
      })}
    >
      <View style={{ width: 8, paddingTop: 6 }}>
        {unread ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary }} /> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontWeight: unread ? "700" : "400" }}>{item.title}</Text>
        {item.body ? <Text variant="muted">{item.body}</Text> : null}
        <Text variant="muted">{format.dateTime(new Date(item.createdAt), { dateStyle: "short", timeStyle: "short" })}</Text>
      </View>
    </Pressable>
  );
}

/**
 * Bandeja del hogar en la aplicación (`/h/{id}/notifications`, RF-NUC-90): las mías, de la
 * más reciente a la más antigua, con «Marcar todo como leído». Tocar una la marca leída y
 * abre su destino (una ruta que la aplicación no tiene cae en «Abrir en la web»). Usa los
 * mismos hooks que la web.
 */
export default function NotificationsScreen() {
  const t = useTranslations();
  const router = useRouter();
  const { householdId } = useLocalSearchParams<{ householdId: string }>();
  const inbox = useNotifications(householdId);
  const { data: unread } = useUnreadNotificationCount(householdId);
  const mark = useMarkNotificationsRead();
  const items = inboxItems(inbox.data?.pages);

  function open(item: Notification) {
    if (item.readAt === null) mark.mutate({ householdId, ids: [item.id] });
    const target = inboxTarget(item, householdId);
    if (target) router.push(target as never);
  }

  return (
    <Screen>
      {(unread?.count ?? 0) > 0 ? (
        <Button
          label={t("core.notifications.markAllRead")}
          variant="secondary"
          disabled={mark.isPending}
          onPress={() => mark.mutate({ householdId })}
          testID="mark-all-read"
        />
      ) : null}
      {inbox.isPending ? <Text variant="muted">{t("common.loading")}</Text> : null}
      {inbox.isError ? (
        <Card>
          <Text variant="danger">{t("core.server.unreachable")}</Text>
          <Button label={t("common.retry")} variant="secondary" onPress={() => void inbox.refetch()} />
        </Card>
      ) : null}
      {inbox.data && items.length === 0 ? (
        <Card title={t("core.notifications.empty")}>
          <Text variant="muted">{t("core.notifications.emptyHint")}</Text>
        </Card>
      ) : null}
      {items.map((item) => (
        <NotificationRow key={item.id} item={item} onPress={() => open(item)} />
      ))}
      {inbox.hasNextPage ? (
        <Button label={t("core.notifications.loadMore")} variant="secondary" disabled={inbox.isFetchingNextPage} onPress={() => void inbox.fetchNextPage()} />
      ) : null}
      {items.length > 0 ? <Text variant="muted">{t("core.notifications.retention")}</Text> : null}
    </Screen>
  );
}
