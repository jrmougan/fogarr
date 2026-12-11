// Datos de Gastos en la aplicación: lecturas de la API (guardadas en la caché persistida, nivel
// `cache`) con las altas de la cola encima (`pending-expenses.ts`), y el alta por la cola
// (`@/core/outbox`), con o sin conexión (RF-GAS-75).
//
// Diferencia con la web: aquí el alta SIEMPRE pasa por la cola, también con conexión: un solo
// camino, el mismo `id` de cliente y el mismo `Idempotency-Key` en cada reintento. Editar,
// borrar y todo lo de los pagos exigen conexión (RF-GAS-75 CA5) y van directos con los hooks
// compartidos de `@fogarr/module-expenses/client`.
import { useMemo } from "react";
import { useHousehold, useMembers, useServerSupports } from "@fogarr/core/client";
import { expensesContract } from "@fogarr/module-expenses/contract";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { useExpenseList } from "@fogarr/module-expenses/client/use-expenses";
import { useExpensesSettings, useMemberProfiles } from "@fogarr/module-expenses/client/use-settings";
import { useOcrStatus } from "@fogarr/module-expenses/client/use-receipt";
import { useExpensesApi } from "@fogarr/module-expenses/client/api";
import { useCreateTag, useTags } from "@fogarr/module-expenses/client/use-tags";
import { expenseFiltersFromSearch, isFilteredSearch } from "@fogarr/module-expenses/domain/expense-search";
import type { ExpenseCreateInput, ExpenseListOutput, ExpenseSearch, Tag } from "@fogarr/module-expenses/domain/types";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { UploadFile } from "@/core/attachments";
import { useOnline } from "@/core/cache";
import { useOutbox, type SentHandler } from "@/core/outbox";
import { confirmedExpense, CREATE_EXPENSE_PROCEDURE, failedExpensesFor, insertConfirmedExpense, isUnfilteredListInput, pendingExpensesFor } from "./pending-expenses";
import { pendingReceiptsFor, RECEIPT_PURPOSE } from "./pending-receipts";

/** Gastos por página de la cronología (pendiente de confirmar). */
export const TIMELINE_LIMIT = 30;

const NO_PENDING: ReturnType<typeof pendingExpensesFor> = [];

/**
 * Cronología del hogar (RF-GAS-07): lo último del servidor, paginado, con las altas de la cola
 * arriba («Pendiente de enviar»). Con `search`, el servidor filtra con los MISMOS parámetros que
 * la web (`expenseFiltersFromSearch`) y cada página trae el resumen del filtro completo; las
 * altas de la cola solo se ven sin filtros, porque el servidor aún no las ha filtrado.
 * Sin conexión enseña lo guardado (de ese filtro, si se pidió antes con conexión).
 */
export function useExpenseTimeline(householdId: string, search: ExpenseSearch = {}) {
  const online = useOnline();
  const filtered = isFilteredSearch(search);
  const query = useExpenseList(householdId, expenseFiltersFromSearch(search), { limit: TIMELINE_LIMIT });
  const { entries } = useOutbox();
  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  const queued = useMemo(() => pendingExpensesFor(entries, householdId, new Set(items.map((item) => item.id))), [entries, householdId, items]);
  const pending = filtered ? NO_PENDING : queued;
  const receipts = useMemo(() => pendingReceiptsFor(entries, householdId), [entries, householdId]);
  const failedCount = useMemo(() => failedExpensesFor(entries, householdId), [entries, householdId]);
  return {
    query,
    items,
    pending,
    /** Tickets aún en la cola, por gasto. */
    receipts,
    failedCount,
    filtered,
    /** Altas de la cola que no se ven porque hay filtros. */
    hiddenPendingCount: filtered ? queued.length : 0,
    /** Número de gastos e importe total del filtro completo, calculados en el servidor. */
    summary: query.data?.pages[0]?.summary ?? null,
    online,
    /** Cuándo llegó lo que se ve del servidor (para «actualizado hace N min»). */
    updatedAt: query.dataUpdatedAt > 0 ? query.dataUpdatedAt : null,
  };
}

/**
 * Lo que necesita el formulario de alta y de edición. Pedirlo al abrir Gastos lo deja en la
 * caché persistida, así que se puede apuntar sin conexión (apartado 6.6); si nunca se cargó, el
 * formulario lo dice en lugar de ofrecer un alta que no sabría repartir.
 */
export function useExpenseFormData(householdId: string) {
  const household = useHousehold(householdId);
  const members = useMembers(householdId, { includeInactive: true });
  const categories = useCategories(householdId);
  const tags = useTags(householdId);
  const profiles = useMemberProfiles(householdId);
  const settings = useExpensesSettings(householdId);
  // El estado del OCR se precarga con lo demás (apartado 6.6), pero no hace falta para apuntar:
  // si no se conoce, el ticket se ofrece como foto sin leer (RF-GAS-31).
  const ocr = useOcrStatus(householdId);
  const queries = [household, members, categories, tags, profiles, settings] as const;
  const data =
    household.data && members.data && categories.data && tags.data && profiles.data && settings.data
      ? {
          household: household.data,
          members: members.data.items,
          categories: categories.data.items,
          tags: tags.data.items,
          profiles: profiles.data.items,
          defaultStrategy: settings.data.defaultSplitStrategy === "SHARES" ? ("SHARES" as const) : ("EQUAL" as const),
          ocrEnabled: ocr.data?.enabled ?? false,
        }
      : null;
  return {
    data,
    isError: data === null && queries.some((query) => query.isError),
    retry: () => queries.forEach((query) => void query.refetch()),
  };
}

export type ExpenseFormData = NonNullable<ReturnType<typeof useExpenseFormData>["data"]>;

/**
 * Crear una etiqueta al vuelo desde el formulario del gasto (RF-GAS-47; apartado 6: «crear una
 * etiqueta al vuelo desde el formulario de gasto sí está en los dos clientes»). Exige conexión:
 * va DIRECTA con `contract.expenses.tags.create`, NUNCA por la cola (no es `offline: true`), y
 * quien llama no la ofrece sin conexión. La etiqueta creada entra ya en la lista guardada del
 * hogar (para el selector y para un alta posterior sin conexión) antes de que llegue la lectura
 * nueva, y `onCreated` la marca en el gasto.
 */
export function useCreateTagNow(householdId: string) {
  const api = useExpensesApi();
  const queryClient = useQueryClient();
  const mutation = useCreateTag();
  return {
    isPending: mutation.isPending,
    error: mutation.error,
    reset: mutation.reset,
    create(name: string, onCreated: (tag: Tag) => void) {
      mutation.mutate(
        { householdId, name },
        {
          onSuccess: (tag) => {
            queryClient.setQueryData(api.tags.list.queryKey({ input: { householdId } }), (current: { items: Tag[]; nextCursor: string | null } | undefined) =>
              current && !current.items.some((item) => item.id === tag.id) ? { ...current, items: [...current.items, tag] } : current,
            );
            onCreated(tag);
          },
        },
      );
    },
  };
}

/**
 * El alta por la cola. La entrada lleva el `id` de cliente (RF-GAS-01 CA6): aunque se reintente,
 * el servidor crea un único gasto. `label` es cómo se ve en «Pendientes». Con `photo` (la foto
 * del ticket aún no subida), su subida se encola DESPUÉS del alta con el destino
 * `expenses.receipt`: llega detrás del gasto y se vincula a él (RF-GAS-75 CA2).
 */
export function useExpenseCreate(householdId: string) {
  const outbox = useOutbox();
  return useMemo(
    () => ({
      available: outbox.active,
      async create(input: ExpenseCreateInput & { id: string }, label: { description: string; amount: string }, photo?: UploadFile | null, options: { backgroundScan?: BackgroundScan } = {}) {
        const entry = await outbox.enqueue({
          householdId,
          procedure: CREATE_EXPENSE_PROCEDURE,
          input: { householdId, ...input },
          display: { key: "expenses.outbox.create", values: label },
        });
        if (photo) {
          await outbox.enqueueUpload({
            householdId,
            file: photo,
            purpose: RECEIPT_PURPOSE,
            target: { expenseId: input.id, replacesAttachmentId: null, ...backgroundScanTarget(options.backgroundScan) },
            display: { key: "expenses.outbox.receipt", values: { description: label.description } },
          });
        }
        return entry;
      },
    }),
    [householdId, outbox],
  );
}

/**
 * Lectura en segundo plano de una foto que no se ha leído (RF-GAS-75 CA2), según cómo se hizo:
 * `"offline"`, sin conexión: se pide siempre; `"ifDelayed"`, con conexión según el sistema: solo
 * si su envío no sale a la primera (el sistema puede decir «conectado» con el servidor
 * inalcanzable); `null`, nunca (servidor sin la revisión 20 o foto ya leída).
 */
export type BackgroundScan = "offline" | "ifDelayed" | null;

/** Elige la lectura en segundo plano de una foto sin leer. */
export function backgroundScanFor(supported: boolean, online: boolean): BackgroundScan {
  if (!supported) return null;
  return online ? "ifDelayed" : "offline";
}

function backgroundScanTarget(mode: BackgroundScan | undefined): { scanInBackground?: true; scanIfDelayed?: true } {
  if (mode === "offline") return { scanInBackground: true };
  if (mode === "ifDelayed") return { scanIfDelayed: true };
  return {};
}

/**
 * La foto del ticket de un gasto que ya existe, por la cola (también sin conexión): se sube y
 * se vincula con `setReceipt`, que compara con el ticket que el gasto tenía al hacer la foto.
 * Con `backgroundScan`, el servidor la lee al llegar (RF-GAS-75 CA2).
 */
export function useReceiptAttach(householdId: string) {
  const outbox = useOutbox();
  return useMemo(
    () => ({
      available: outbox.active,
      attach(expense: { id: string; description: string; receiptAttachmentId?: string | null | undefined }, photo: UploadFile, options: { backgroundScan?: BackgroundScan } = {}) {
        return outbox.enqueueUpload({
          householdId,
          file: photo,
          purpose: RECEIPT_PURPOSE,
          target: { expenseId: expense.id, replacesAttachmentId: expense.receiptAttachmentId ?? null, ...backgroundScanTarget(options.backgroundScan) },
          display: { key: "expenses.outbox.receipt", values: { description: expense.description } },
        });
      },
    }),
    [householdId, outbox],
  );
}

/** Tickets del hogar que siguen en la cola, por gasto. */
export function usePendingReceipts(householdId: string) {
  const { entries } = useOutbox();
  return useMemo(() => pendingReceiptsFor(entries, householdId), [entries, householdId]);
}

/**
 * El servidor confirmó un alta: el gasto entra ya en el detalle y en las cronologías guardadas
 * del hogar (sin parpadeo hasta la lectura siguiente, que la cola pide al terminar).
 */
export const onExpensesSent: SentHandler = ({ entry, result, queryClient, api }) => {
  const expense = confirmedExpense(entry, result);
  if (!expense) return;
  const householdId = entry.householdId;
  queryClient.setQueryData(api.expenses.expenses.get.queryKey({ input: { householdId, expenseId: expense.id } }), expense);
  const lists = queryClient.getQueriesData<ExpenseListOutput | InfiniteData<ExpenseListOutput, unknown>>({ queryKey: api.expenses.expenses.list.key({ input: { householdId } }) });
  for (const [queryKey, data] of lists) {
    const options = queryKey[1] as { input?: unknown } | undefined;
    if (!data || !isUnfilteredListInput(options?.input)) continue;
    const next = insertConfirmedExpense(data, expense);
    if (next) queryClient.setQueryData(queryKey, next);
  }
};

/**
 * ¿Lee el servidor en segundo plano la foto que llega por la cola (revisión 20)? Un servidor
 * anterior no conoce `scanInBackground`: no se le envía.
 */
export function useBackgroundScanSupported(): boolean {
  return useServerSupports(expensesContract.receipts.dismissReview);
}
