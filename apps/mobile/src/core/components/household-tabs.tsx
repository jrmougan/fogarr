import { Tabs, useLocalSearchParams } from "expo-router";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { moduleTabs, useMobileRegistry, visibleModuleTabs } from "@/core/household";
import { Icon, useTheme } from "@/ui";

/**
 * Carcasa del hogar: pestañas GENERADAS desde los descriptores del registro de módulos de la
 * aplicación, y solo las de los módulos ACTIVOS en el hogar para los que el miembro tiene
 * permiso (`households.get`). Mientras no se sabe, solo se ve «Inicio». Los módulos activos
 * que la aplicación no tiene se listan en el panel y se abren en la web.
 * PENDIENTE: «Más» cuando no quepan las pestañas.
 */
export default function HouseholdTabs() {
  const t = useTranslations();
  const { colors } = useTheme();
  const { householdId } = useLocalSearchParams<{ householdId: string }>();
  const { data } = useHousehold(householdId);
  const tabs = moduleTabs(useMobileRegistry());
  const visible = new Set(visibleModuleTabs(tabs, data ?? null).map((tab) => tab.routeName));
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.border },
        headerStyle: { backgroundColor: colors.surface },
        headerTintColor: colors.text,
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
            // `href: null` oculta la pestaña: módulo inactivo, sin permiso o aún sin saberlo.
            ...(visible.has(tab.routeName) ? {} : { href: null }),
            tabBarIcon: ({ color, size }) => <Icon name={tab.icon} color={color} size={size} />,
          }}
        />
      ))}
    </Tabs>
  );
}
