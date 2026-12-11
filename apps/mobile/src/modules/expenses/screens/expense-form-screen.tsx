import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { useExpense, useExpenseFormKey } from "@fogarr/module-expenses/client/use-expenses";
import { useStoredReceiptScan } from "@fogarr/module-expenses/client/use-receipt";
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
  const { read } = useLocalSearchParams<{ read?: string }>();
  return <EditExpense autoRead={read === "1"} review={false} />;
}

/**
 * Revisar el ticket que el servidor leyó en segundo plano (`/h/{id}/expenses/{expenseId}/review`,
 * RF-GAS-75 CA2): es adonde lleva el aviso «Ticket listo para revisar». La edición del gasto
 * con esa lectura abierta en «Ticket detectado», sin volver a llamar al proveedor: «Usar estos
 * datos» y guardar (con `expectedUpdatedAt`), o «Descartar». Si ya no hay nada que revisar, lo
 * dice y deja ir al detalle.
 */
export function ReviewReceiptScreen() {
  return <EditExpense autoRead={false} review />;
}

function EditExpense({ autoRead, review }: { autoRead: boolean; review: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const householdId = useHouseholdId();
  const { expenseId } = useLocalSearchParams<{ expenseId: string }>();
  const online = useOnline();
  const form = useExpenseFormData(householdId);
  const expense = useExpense(householdId, expenseId);
  // La clave del formulario solo cambia con «Volver a cargar»: la cola vuelve a leer todas las
  // consultas cada vez que envía algo y eso no debe borrar lo tecleado (RF-GAS-04 CA5).
  const formKey = useExpenseFormKey(expense.refetch);
  const pendingScanId = review ? (expense.data?.pendingReceiptReview?.scanId ?? null) : null;
  const stored = useStoredReceiptScan(householdId, pendingScanId);
  const detail = () => router.replace(`/h/${householdId}/expenses/${expenseId}`);
  const back = () => (router.canGoBack() ? router.back() : detail());
  const notFound = errorInfo(expense.error).status === 404;
  // En la revisión, el formulario espera a la lectura guardada; sin ella, no hay nada que revisar.
  const nothingToReview = review && expense.data !== undefined && expense.isFetchedAfterMount && !expense.isFetching && pendingScanId === null;
  const waitingScan = review && pendingScanId !== null && !stored.data && !stored.isError;
  return (
    <Screen>
      <Stack.Screen options={{ title: t(review ? "expenses.receipt.reviewReady" : "expenses.form.editTitle"), headerBackTitle: t("expenses.detail.back") }} />
      {notFound ? <Text variant="danger">{t("expenses.detail.notFound")}</Text> : null}
      {expense.isError && !notFound && !expense.data ? <Text variant="danger">{errorMessage(t, expense.error)}</Text> : null}
      {expense.data && !editableInApp(expense.data) ? <Text testID="expense-edit-web">{t("expenses.app.editInWeb")}</Text> : null}
      {nothingToReview ? (
        <>
          <Text testID="receipt-review-gone">{t("expenses.receipt.reviewGone")}</Text>
          <Button label={t("expenses.app.back")} variant="secondary" onPress={detail} />
        </>
      ) : null}
      {review && stored.isError ? (
        <>
          <Text variant="danger">{t("expenses.receipt.reviewLoadError")}</Text>
          <Button label={t("common.retry")} variant="secondary" onPress={() => void stored.refetch()} />
        </>
      ) : null}
      {/* Editarlo cambiará un saldo ya liquidado (RF-GAS-04 CA6): lo decide el servidor. */}
      {expense.data?.affectsSettledBalance && editableInApp(expense.data) && !nothingToReview ? <Text testID="expense-settled-warning">{t("expenses.detail.settledEditWarning")}</Text> : null}
      {form.data && expense.data && editableInApp(expense.data) && !nothingToReview && !waitingScan && !(review && stored.isError) ? (
        // Tras «Volver a cargar», el formulario empieza de cero con la versión nueva del gasto.
        <ExpenseForm
          key={formKey.key}
          householdId={householdId}
          data={form.data}
          expense={expense.data}
          online={online}
          onDone={back}
          onReload={formKey.reload}
          autoRead={autoRead}
          storedScan={review ? (stored.data ?? null) : null}
        />
      ) : !form.data || (!expense.data && !expense.isError) || waitingScan ? (
        <Waiting online={online} failed={form.isError} onRetry={form.retry} />
      ) : null}
    </Screen>
  );
}
