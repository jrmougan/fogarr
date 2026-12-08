import { Tabs } from "expo-router";
import { useTranslations } from "use-intl";
import { moduleTabs, useMobileRegistry } from "@/core/household";
import { Icon, useTheme } from "@/ui";

/**
 * Carcasa del hogar: pestañas GENERADAS desde los descriptores del registro de módulos
 * de la aplicación. Añadir un módulo al registro añade su pestaña; quitarlo la oculta.
 *
 * TODO(mobile): ocultar los módulos inactivos en el hogar o sin permiso (`useHousehold`),
 * pasar a «Más» los que no caben y listar ahí los módulos sin pantallas nativas.
 */
export default function HouseholdTabs() {
  const t = useTranslations();
  const { colors } = useTheme();
  const tabs = moduleTabs(useMobileRegistry());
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
          title: t("core.nav.home"),
          tabBarIcon: ({ color, size }) => <Icon name="House" color={color} size={size} />,
        }}
      />
      {tabs.map((tab) => (
        <Tabs.Screen
          key={tab.routeName}
          name={tab.routeName}
          options={{
            title: t(tab.labelKey),
            tabBarIcon: ({ color, size }) => <Icon name={tab.icon} color={color} size={size} />,
          }}
        />
      ))}
    </Tabs>
  );
}
