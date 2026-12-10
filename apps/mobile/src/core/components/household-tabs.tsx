import { Pressable, View } from "react-native";
import { Tabs, useLocalSearchParams, useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { useHousehold, useUnreadNotificationCount } from "@fogarr/core/client";
import { moduleTabs, useMobileRegistry, visibleModuleTabs } from "@/core/household";
import { badgeText } from "@/core/notifications";
import { Icon, Screen, Text, useTheme } from "@/ui";
import { PendingBadge } from "./pending-badge";

/** Campana de la cabecera: abre la bandeja del hogar y enseña cuántas hay sin leer (RF-NUC-90). */
function NotificationsBell({ householdId }: { householdId: string }) {
  const t = useTranslations();
  const router = useRouter();
  const { colors } = useTheme();
  const { data } = useUnreadNotificationCount(householdId);
  const badge = badgeText(data?.count);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={data?.count ? t("core.notifications.openUnread", { count: data.count }) : t("core.notifications.open")}
      onPress={() => router.push(`/h/${householdId}/notifications`)}
      testID="notifications-bell"
      style={{ minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET, alignItems: "center", justifyContent: "center" }}
    >
      <Icon name="Bell" color={colors.text} size={22} />
      {badge ? (
        <View style={{ position: "absolute", top: 6, right: 4, minWidth: 18, paddingHorizontal: 4, borderRadius: 9, backgroundColor: colors.primary }}>
          <Text style={{ color: colors.onPrimary, fontSize: 11, textAlign: "center" }}>{badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/**
 * Carcasa del hogar: pestañas GENERADAS desde los descriptores del registro de módulos de la
 * aplicación, y solo las de los módulos ACTIVOS en el hogar para los que el miembro tiene
 * permiso (`households.get`). Los módulos activos que la aplicación no tiene se listan en el
 * panel y se abren en la web. La campana de la cabecera abre la bandeja (RF-NUC-90), que es
 * una pantalla de la pila de encima (`household-stack.tsx`), no una pestaña.
 *
 * Las pestañas no se montan hasta conocer el hogar: expo-router 58 sustituye por «Inicio» una
 * pestaña oculta que recibe el foco, así que, si se montaran con todo oculto, abrir
 * `/h/{id}/expenses` (un enlace o un aviso tocado) acabaría en el panel. Si `households.get`
 * falla, solo se ve «Inicio» (que explica el error).
 *
 * A la izquierda de la campana, el contador de cambios pendientes de la cola de escrituras,
 * que abre «Pendientes» (RF-NUC-162).
 * PENDIENTE: «Más» cuando no quepan las pestañas.
 */
export default function HouseholdTabs() {
  const t = useTranslations();
  const { colors } = useTheme();
  const { householdId } = useLocalSearchParams<{ householdId: string }>();
  const { data, isPending } = useHousehold(householdId);
  const tabs = moduleTabs(useMobileRegistry());
  const visible = new Set(visibleModuleTabs(tabs, data ?? null).map((tab) => tab.routeName));
  if (isPending) {
    return (
      <Screen>
        <Text variant="muted">{t("common.loading")}</Text>
      </Screen>
    );
  }
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.border },
        headerStyle: { backgroundColor: colors.surface },
        headerTintColor: colors.text,
        headerRight: () => (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <PendingBadge compact />
            <NotificationsBell householdId={householdId} />
          </View>
        ),
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: data?.name ?? t("core.nav.home"),
          tabBarLabel: t("core.nav.home"),
          tabBarIcon: ({ color, size }) => <Icon name="House" color={color} size={size} />,
        }}
      />
      {tabs.map((tab) => (
        <Tabs.Screen
          key={tab.routeName}
          name={tab.routeName}
          options={{
            title: t(tab.labelKey),
            // `href: null` oculta la pestaña: módulo inactivo, sin permiso o sin datos del hogar.
            ...(visible.has(tab.routeName) ? {} : { href: null }),
            tabBarIcon: ({ color, size }) => <Icon name={tab.icon} color={color} size={size} />,
          }}
        />
      ))}
    </Tabs>
  );
}
