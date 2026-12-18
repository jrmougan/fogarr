import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createId } from "@fogarr/core/lib/ids";
import { assignLines, blankLine, keepAssignees, lineDraftOf, summarizeDraft, toggleAssignee, withLineField, type LineDraft, type ReceiptDraftSummary } from "../domain/receipt-draft";
import type { ReceiptScan } from "../domain/types";
import { useExpensesApi } from "./api";

// Hooks sin interfaz del ticket (docs/spec/02-gastos.md, apartados 3.3 y 5.7): los usan igual
// la página web y la pantalla de la aplicación, que solo pintan lo que devuelven. La captura
// de la imagen y su subida las aporta cada cliente.

/** Si la instancia lee tickets y con qué proveedores, sin secretos (`contract.expenses.receipts.ocrStatus`). */
export function useOcrStatus(householdId: string) {
  const api = useExpensesApi();
  return useQuery(api.receipts.ocrStatus.queryOptions({ input: { householdId }, staleTime: 5 * 60_000 }));
}

/** Desglose del ticket de un gasto (`contract.expenses.expenses.receiptLines`). */
export function useReceiptLines(householdId: string, expenseId: string) {
  const api = useExpensesApi();
  return useQuery(api.expenses.receiptLines.queryOptions({ input: { householdId, expenseId } }));
}

/**
 * Una lectura ya guardada (`contract.expenses.receipts.getScan`): la que el servidor hizo en
 * segundo plano y espera revisión (RF-GAS-75 CA2). No vuelve a llamar al proveedor. Sin
 * `scanId`, no pide nada.
 */
export function useStoredReceiptScan(householdId: string, scanId: string | null) {
  const api = useExpensesApi();
  return useQuery({ ...api.receipts.getScan.queryOptions({ input: { householdId, scanId: scanId ?? "" } }), enabled: scanId !== null });
}

/**
 * «Descartar» la lectura hecha en segundo plano (`contract.expenses.receipts.dismissReview`):
 * el gasto deja de enseñar «Ticket leído: revisar». Caduca lo leído de Gastos.
 */
export function useDismissReceiptReview() {
  const api = useExpensesApi();
  const queryClient = useQueryClient();
  return useMutation(api.receipts.dismissReview.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: api.key() }) }));
}

/** Por qué no hay resultado (RF-GAS-28: los mensajes distinguen la causa). */
export type ScanFailureCause =
  /** La imagen no es válida o es demasiado grande (la subida o el servidor la rechazan). */
  | "image"
  /** Límite de uso alcanzado; `retryAfterSeconds` dice cuánto esperar. */
  | "rateLimit"
  /** Los proveedores de IA no han respondido bien (la lectura volvió `FAILED`). */
  | "provider"
  /** El servidor no tiene OCR configurado. */
  | "notConfigured"
  /** No se ha podido hablar con el servidor. */
  | "offline"
  | "unknown";

export interface ScanFailure {
  cause: ScanFailureCause;
  /** `true` si lo que falló fue la subida de la imagen: no hay adjunto con el que reintentar. */
  upload: boolean;
  retryAfterSeconds: number | null;
}

export type ScanPhase = "idle" | "uploading" | "reading" | "done" | "failed";

export interface ReceiptScanState {
  phase: ScanPhase;
  /** El adjunto ya subido (se conserva al fallar la lectura: «Reintentar» no vuelve a subirlo). */
  attachmentId: string | null;
  /** Resultado de la última lectura correcta, a la espera de que el usuario la acepte o la descarte. */
  scan: ReceiptScan | null;
  failure: ScanFailure | null;
}

export interface ReceiptScanner extends ReceiptScanState {
  busy: boolean;
  /** Sube la imagen (con la función del cliente) y la lee. */
  start(upload: () => Promise<{ id: string }>): Promise<void>;
  /** Sube la imagen sin leerla (OCR desactivado, «Adjuntar foto del ticket»). */
  attach(upload: () => Promise<{ id: string }>): Promise<string | null>;
  /** Lee otra vez el MISMO adjunto (RF-GAS-28 CA1). */
  retry(): Promise<void>;
  /** Cancela la petición en curso (RF-GAS-28 CA3). */
  cancel(): void;
  /** Olvida el resultado y el fallo (tras «Usar estos datos» o «Descartar»). */
  reset(): void;
  /**
   * Enseña una lectura YA hecha como si acabara de terminar («Ticket detectado»), sin llamar al
   * proveedor: la que el servidor leyó en segundo plano (RF-GAS-75 CA2).
   */
  show(scan: ReceiptScan): void;
}

/**
 * `AbortController` existe en el navegador y en React Native, pero este paquete no carga los
 * tipos de ninguna plataforma: se toma de `globalThis` con el tipo mínimo que se usa.
 */
interface Cancellation {
  readonly signal: never;
  abort(): void;
}
const newCancellation = (): Cancellation => new (globalThis as unknown as { AbortController: new () => Cancellation }).AbortController();

const IDLE: ReceiptScanState = { phase: "idle", attachmentId: null, scan: null, failure: null };

function failureOf(error: unknown, upload: boolean): ScanFailure {
  const failure = error as { status?: unknown; code?: unknown; data?: { retryAfterSeconds?: unknown } | null } | null;
  const status = typeof failure?.status === "number" ? failure.status : null;
  const code = typeof failure?.code === "string" ? failure.code : null;
  const retryAfter = typeof failure?.data?.retryAfterSeconds === "number" ? failure.data.retryAfterSeconds : null;
  if (status === null) return { cause: "offline", upload, retryAfterSeconds: null };
  if (status === 429) return { cause: "rateLimit", upload, retryAfterSeconds: retryAfter };
  if (code === "OCR_NOT_CONFIGURED") return { cause: "notConfigured", upload, retryAfterSeconds: null };
  if (status === 413 || status === 422 || status === 404) return { cause: "image", upload, retryAfterSeconds: null };
  return { cause: "unknown", upload, retryAfterSeconds: null };
}

/**
 * Orquesta subir el adjunto → `receipts.scan` → estados (subiendo, leyendo, resultado, fallo
 * con su causa), con cancelación y «Reintentar» sobre el mismo adjunto. La lectura es
 * síncrona en el servidor (hasta 60 s): no se corta salvo que el usuario cancele.
 */
export function useReceiptScan(householdId: string): ReceiptScanner {
  const api = useExpensesApi();
  const [state, setState] = useState<ReceiptScanState>(IDLE);
  const controller = useRef<Cancellation | null>(null);
  /** Cada operación tiene un número: el resultado de una cancelada o sustituida se ignora. */
  const run = useRef(0);

  // Al desmontar la pantalla, la petición en curso se cancela.
  useEffect(
    () => () => {
      run.current += 1;
      controller.current?.abort();
    },
    [],
  );

  const read = useCallback(
    async (attachmentId: string, token: number): Promise<void> => {
      const abort = newCancellation();
      controller.current = abort;
      setState({ phase: "reading", attachmentId, scan: null, failure: null });
      try {
        // `id` de cliente: un reenvío de ESTA lectura no llama dos veces al proveedor.
        const scan = await api.receipts.scan.call({ householdId, id: createId(), attachmentId }, { signal: abort.signal });
        if (run.current !== token) return;
        if (scan.status === "FAILED") setState({ phase: "failed", attachmentId, scan: null, failure: { cause: "provider", upload: false, retryAfterSeconds: null } });
        else setState({ phase: "done", attachmentId, scan, failure: null });
      } catch (error) {
        if (run.current !== token) return;
        setState({ phase: "failed", attachmentId, scan: null, failure: failureOf(error, false) });
      }
    },
    [api, householdId],
  );

  const upload = useCallback(async (send: () => Promise<{ id: string }>, token: number): Promise<string | null> => {
    setState({ phase: "uploading", attachmentId: null, scan: null, failure: null });
    try {
      const attachment = await send();
      return run.current === token ? attachment.id : null;
    } catch (error) {
      if (run.current === token) setState({ phase: "failed", attachmentId: null, scan: null, failure: failureOf(error, true) });
      return null;
    }
  }, []);

  return {
    ...state,
    busy: state.phase === "uploading" || state.phase === "reading",
    async start(send) {
      const token = (run.current += 1);
      const attachmentId = await upload(send, token);
      if (attachmentId !== null) await read(attachmentId, token);
    },
    async attach(send) {
      const token = (run.current += 1);
      const attachmentId = await upload(send, token);
      if (attachmentId !== null) setState({ phase: "idle", attachmentId, scan: null, failure: null });
      return attachmentId;
    },
    async retry() {
      if (state.attachmentId === null) return;
      await read(state.attachmentId, (run.current += 1));
    },
    cancel() {
      run.current += 1;
      controller.current?.abort();
      controller.current = null;
      setState((current) => ({ phase: "idle", attachmentId: current.attachmentId, scan: null, failure: null }));
    },
    reset() {
      setState((current) => ({ phase: "idle", attachmentId: current.attachmentId, scan: null, failure: null }));
    },
    show(scan) {
      run.current += 1;
      controller.current?.abort();
      controller.current = null;
      setState({ phase: "done", attachmentId: scan.attachmentId, scan, failure: null });
    },
  };
}

type StoredLine = Parameters<typeof lineDraftOf>[0];

export interface ReceiptReview {
  lines: LineDraft[];
  /** Entradas para la API, suma de líneas y filas con errores. */
  summary: ReceiptDraftSummary;
  /** `true` si el desglose ya no es el que se cargó: hay que enviarlo al guardar. */
  dirty: boolean;
  /** Claves de las filas elegidas para asignarlas de una vez. */
  selected: string[];
  setField(key: string, field: "description" | "quantity" | "unitPrice" | "total", text: string): void;
  addLine(): void;
  /** Línea de descuento: nace con el signo menos puesto (RF-GAS-25). */
  addDiscount(description: string): void;
  remove(key: string): void;
  clear(): void;
  /** Sustituye el desglose por lo leído de un ticket («Usar estos datos»). */
  replace(lines: readonly StoredLine[]): void;
  toggleAssignee(key: string, memberId: string): void;
  toggleSelected(key: string): void;
  selectAll(selected: boolean): void;
  /** Asigna las filas elegidas a esos miembros (`[]` = «Todos») y vacía la selección. */
  assignSelected(memberIds: readonly string[]): void;
  /** Quita de las líneas a quien ya no participa en el gasto (RF-GAS-26 CA4). */
  keepParticipants(participants: readonly string[]): void;
}

export interface ReceiptReviewOptions {
  /**
   * Se llama después de que la persona asigne líneas a mano (tocar a alguien en una línea,
   * «Solo yo», «Todos» o «Asignar a…»), con el desglose que resulta. El formulario lo usa para
   * pasar el reparto a «Por líneas» (RF-GAS-26 CA7, `itemizesAfterAssigning`).
   */
  onAssigned?: (lines: LineDraft[]) => void;
}

/**
 * Del resultado del escaneo (o de las líneas guardadas) al desglose: edición de líneas,
 * asignación a personas, selección múltiple y suma de líneas (RF-GAS-24 a RF-GAS-27,
 * RF-GAS-32). Las reglas son las funciones puras de `domain/receipt-draft`.
 */
export function useReceiptReview(initial: readonly StoredLine[], decimalSeparator = ",", options: ReceiptReviewOptions = {}): ReceiptReview {
  const counter = useRef(0);
  const nextKey = useCallback(() => `l${(counter.current += 1)}`, []);
  // Las claves iniciales salen del índice; las de las filas nuevas, del contador (solo en manejadores).
  const [lines, setLines] = useState<LineDraft[]>(() => initial.map((line, index) => lineDraftOf(line, `i${index}`, decimalSeparator)));
  const [dirty, setDirty] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const summary = useMemo(() => summarizeDraft(lines), [lines]);

  const change = (update: (current: LineDraft[]) => LineDraft[]) => {
    setDirty(true);
    setLines(update);
  };

  return {
    lines,
    summary,
    dirty,
    selected,
    setField: (key, field, text) => change((current) => current.map((line) => (line.key === key ? withLineField(line, field, text, decimalSeparator) : line))),
    addLine: () => change((current) => [...current, blankLine(nextKey())]),
    addDiscount: (description) => change((current) => [...current, blankLine(nextKey(), { discount: true, description })]),
    remove: (key) => {
      setSelected((current) => current.filter((item) => item !== key));
      change((current) => current.filter((line) => line.key !== key));
    },
    clear: () => {
      setSelected([]);
      change(() => []);
    },
    replace: (stored) => {
      setSelected([]);
      change(() => stored.map((line) => lineDraftOf(line, nextKey(), decimalSeparator)));
    },
    toggleAssignee: (key, memberId) => {
      change((current) => toggleAssignee(current, key, memberId));
      options.onAssigned?.(toggleAssignee(lines, key, memberId));
    },
    toggleSelected: (key) => setSelected((current) => (current.includes(key) ? current.filter((item) => item !== key) : [...current, key])),
    selectAll: (all) => setSelected(all ? lines.map((line) => line.key) : []),
    assignSelected: (memberIds) => {
      const keys = selected;
      setSelected([]);
      change((current) => assignLines(current, keys, memberIds));
      options.onAssigned?.(assignLines(lines, keys, memberIds));
    },
    keepParticipants: (participants) =>
      setLines((current) => {
        const kept = keepAssignees(current, participants);
        if (kept.some((line, index) => line !== current[index])) setDirty(true);
        return kept;
      }),
  };
}
