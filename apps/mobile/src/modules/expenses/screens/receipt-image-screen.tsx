import { ScrollView, useWindowDimensions } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { useTranslations } from "use-intl";
import { useExpense } from "@fogarr/module-expenses/client/use-expenses";
import { AuthorizedImage } from "@/core/components";
import { useHouseholdId } from "@/core/household";
import { Screen, Text } from "@/ui";

/**
 * El ticket de un gasto a pantalla completa (`/h/{id}/expenses/{expenseId}/receipt`): la imagen
 * original, pedida con la credencial del dispositivo y guardada para verla sin conexión. Se
 * puede ampliar con los dedos.
 */
export default function ReceiptImageScreen() {
  const t = useTranslations();
  const householdId = useHouseholdId();
  const { expenseId } = useLocalSearchParams<{ expenseId: string }>();
  const expense = useExpense(householdId, expenseId);
  const { width, height } = useWindowDimensions();
  const attachmentId = expense.data?.receiptAttachmentId ?? null;
  return (
    <Screen>
      <Stack.Screen options={{ title: t("expenses.receipt.title"), headerBackTitle: t("expenses.detail.back") }} />
      {attachmentId ? (
        <ScrollView maximumZoomScale={4} minimumZoomScale={1} centerContent contentContainerStyle={{ alignItems: "center" }}>
          <AuthorizedImage
            householdId={householdId}
            attachmentId={attachmentId}
            variant="original"
            style={{ width: width - 32, height: height * 0.75 }}
            accessibilityLabel={t("expenses.receipt.imageAlt")}
            testID="receipt-full"
          />
        </ScrollView>
      ) : (
        <Text variant="muted">{expense.data ? t("expenses.app.receiptNone") : t("common.loading")}</Text>
      )}
    </Screen>
  );
}
