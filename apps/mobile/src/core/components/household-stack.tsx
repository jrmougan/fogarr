import { Stack, useLocalSearchParams } from "expo-router";
import { useTranslations } from "use-intl";
import { HouseholdIdProvider } from "@/core/household";
import { useTheme } from "@/ui";

/**
 * Publica el hogar abierto para todas sus pantallas (`useHouseholdId`, ver `household-id.tsx`).
 *
 * Debajo de las pestañas del hogar (`(tabs)`) siempre hay una pila; encima se abren las
 * pantallas que NO son pestañas, como la bandeja (`/h/{id}/notifications`, RF-NUC-90).
 *
 * Por qué no es una pestaña oculta: desde expo-router 58, una pestaña con `href: null` que
 * recibe el foco se sustituye al instante por la pestaña inicial
 * (`useVisibleTabsWithRedirect`), así que la campana «navegaba» y volvía a «Inicio» sin
 * que se notara.
 */
export default function HouseholdStack() {
  const t = useTranslations();
  const { colors } = useTheme();
  // Esta ruta es la dueña del segmento `[householdId]`: aquí el parámetro llega siempre.
  const { householdId } = useLocalSearchParams<{ householdId: string }>();
  return (
    <HouseholdIdProvider householdId={householdId}>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.surface },
          headerTintColor: colors.text,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        {/* Sin `headerBackTitle`, iOS rotularía «Atrás» con el nombre del grupo: «(tabs)». */}
        <Stack.Screen
          name="notifications"
          options={{ title: t("core.notifications.title"), headerBackTitle: t("common.back") }}
        />
      </Stack>
    </HouseholdIdProvider>
  );
}

/** Al abrir directamente `/h/{id}/notifications` (un aviso tocado), las pestañas quedan debajo. */
export const unstable_settings = { anchor: "(tabs)" };
