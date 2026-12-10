import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import type { HouseholdSummary } from "@fogarr/core/contract";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { useHouseholds } from "@fogarr/core/client";
import { useConnection } from "@/core/auth";
import { Button, Card, Icon, Screen, Text, useTheme } from "@/ui";
import { PendingBadge } from "./pending-badge";

function HouseholdRow({ household, onPress }: { household: HouseholdSummary; onPress: () => void }) {
  const t = useTranslations();
  const { colors, radii, spacing } = useTheme();
  // Enumerados abiertos: un tipo o un rol que esta versión no conoce no rompe la lista.
  const typeKey = ["PERSONAL", "HOME", "GROUP", "EPHEMERAL"].includes(household.type) ? `core.household.type.${household.type}` : null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      testID={`household-${household.id}`}
      style={({ pressed }) => ({
        minHeight: MIN_TOUCH_TARGET,
        flexDirection: "row",
        alignItems: "center",
        gap: spacing.md,
        padding: spacing.md,
        borderRadius: radii.md,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface,
        opacity: pressed ? 0.8 : 1,
      })}
    >
      {household.icon && !/^[A-Z]/.test(household.icon) ? <Text>{household.icon}</Text> : <Icon name="House" color={colors.primary} />}
      <View style={{ flex: 1 }}>
        <Text>{household.name}</Text>
        <Text variant="muted">
          {[typeKey ? t(typeKey) : null, t("core.household.memberCount", { count: household.memberCount })].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {household.hasUnreadNotifications ? (
        <View
          accessibilityLabel={t("core.notifications.householdUnread")}
          testID={`household-unread-${household.id}`}
          style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary }}
        />
      ) : null}
      <Icon name="ChevronRight" color={colors.textMuted} />
    </Pressable>
  );
}

/** Selector de hogar (`/households`): los hogares del usuario por `households.list`. */
export default function HouseholdsScreen() {
  const t = useTranslations();
  const router = useRouter();
  const { server, user } = useConnection();
  const { data, isPending, isError, refetch } = useHouseholds();
  const households = data?.items ?? [];
  const active = households.filter((household) => household.status !== "ARCHIVED");
  const archived = households.filter((household) => household.status === "ARCHIVED");
  const open = (household: HouseholdSummary) => router.push(`/h/${household.id}`);

  return (
    <Screen edges={["top", "bottom"]}>
      <Text variant="title">{t("core.household.selectorTitle")}</Text>
      <PendingBadge />
      <Text variant="muted">
        {server?.instanceName}
        {user ? ` · ${t("core.app.signedInAs", { name: user.name })}` : ""}
      </Text>
      {isPending ? <Text variant="muted">{t("common.loading")}</Text> : null}
      {isError ? (
        <Card>
          <Text variant="danger">{t("core.server.unreachable")}</Text>
          <Button label={t("common.retry")} variant="secondary" onPress={() => void refetch()} />
        </Card>
      ) : null}
      {data && households.length === 0 ? <Text>{t("core.app.householdsEmpty")}</Text> : null}
      {active.length > 0 ? <Text variant="heading">{t("core.household.activeSection")}</Text> : null}
      {active.map((household) => (
        <HouseholdRow key={household.id} household={household} onPress={() => open(household)} />
      ))}
      {archived.length > 0 ? <Text variant="heading">{t("core.household.archivedSection")}</Text> : null}
      {archived.map((household) => (
        <HouseholdRow key={household.id} household={household} onPress={() => open(household)} />
      ))}
      <Button label={t("core.app.accountTitle")} variant="secondary" onPress={() => router.push("/account")} testID="open-account" />
    </Screen>
  );
}
