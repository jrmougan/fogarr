import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { useExpense } from "@fogarr/module-expenses/client/use-expenses";
import { useOnline } from "@/core/cache";
import { useHouseholdId } from "@/core/household";
import { Button, Screen, Text } from "@/ui";
import { errorInfo, errorMessage } from "../components/errors";
import { ExpenseForm } from "../components/expense-form";
import { useExpenseFormData } from "../data/hooks";
import { editableInApp } from "../data/view";

/** Lo que enseña el formulario mientras faltan sus datos: cargando, sin datos guardados sin conexión, o el error. */
function Waiting({ online, failed, onRetry }: { online: boolean; failed: boolean; onRetry(): void }) {
  const t = useTranslations();
  if (!online) return <Text testID="expense-form-offline">{t("expenses.app.formNeedsData")}</Text>;
  if (failed) {
    return (
      <>
        <Text variant="danger">{t("expenses.form.loadError")}</Text>
        <Button label={t("common.retry")} variant="secondary" onPress={onRetry} />
      </>
    );
  }
  return <Text variant="muted">{t("common.loading")}</Text>;
}

/**
 * Nuevo gasto (`/h/{id}/expenses/new`, apartado 6.1). Funciona sin conexión si los datos del
 * formulario ya están en la caché: el alta entra en la cola y la cronología la enseña al
 * momento como «Pendiente de enviar» (RF-GAS-75 CA1).
 */
export function NewExpenseScreen() {
  const t = useTranslations();
  const router = useRouter();
  const householdId = useHouseholdId();
  const online = useOnline();
  const form = useExpenseFormData(householdId);
  const back = () => (router.canGoBack() ? router.back() : router.replace(`/h/${householdId}/expenses`));
  return (
    <Screen>
      <Stack.Screen options={{ title: t("expenses.form.newTitle"), headerBackTitle: t("expenses.detail.back") }} />
      {form.data ? (
        <ExpenseForm householdId={householdId} data={form.data} online={online} onDone={back} />
      ) : (
        <Waiting online={online} failed={form.isError} onRetry={form.retry} />
      )}
    </Screen>
  );
}

/**
 * Editar un gasto (`/h/{id}/expenses/{expenseId}/edit`). Exige conexión (RF-GAS-75 CA5). Si
 * otra persona lo cambió mientras tanto, el servidor responde `EXPENSE_CONFLICT` y «Volver a
 * cargar» reabre el formulario con lo que hay ahora (RF-GAS-04 CA5). Con `?read=1` («Leer
 * ticket» desde el detalle) lee el ticket guardado nada más abrir.
 */
export function EditExpenseScreen() {
  const t = useTranslations();
  const router = useRouter();
  const householdId = useHouseholdId();
  const { expenseId, read } = useLocalSearchParams<{ expenseId: string; read?: string }>();
  const online = useOnline();
  const form = useExpenseFormData(householdId);
  const expense = useExpense(householdId, expenseId);
  const back = () => (router.canGoBack() ? router.back() : router.replace(`/h/${householdId}/expenses/${expenseId}`));
  const notFound = errorInfo(expense.error).status === 404;
  return (
    <Screen>
      <Stack.Screen options={{ title: t("expenses.form.editTitle"), headerBackTitle: t("expenses.detail.back") }} />
      {notFound ? <Text variant="danger">{t("expenses.detail.notFound")}</Text> : null}
      {expense.isError && !notFound && !expense.data ? <Text variant="danger">{errorMessage(t, expense.error)}</Text> : null}
      {expense.data && !editableInApp(expense.data) ? <Text testID="expense-edit-web">{t("expenses.app.editInWeb")}</Text> : null}
      {form.data && expense.data && editableInApp(expense.data) ? (
        // Con otra versión del gasto (tras «Volver a cargar»), el formulario empieza de cero.
        <ExpenseForm
          key={expense.data.updatedAt}
          householdId={householdId}
          data={form.data}
          expense={expense.data}
          online={online}
          onDone={back}
          onReload={() => void expense.refetch()}
          autoRead={read === "1"}
        />
      ) : !form.data || (!expense.data && !expense.isError) ? (
        <Waiting online={online} failed={form.isError} onRetry={form.retry} />
      ) : null}
    </Screen>
  );
}
