import { act, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useReceiptReview, useReceiptScan } from "@fogarr/module-expenses/client/use-receipt";
import type { ReceiptScan } from "@fogarr/module-expenses/domain/types";
import { renderHookWithApp } from "@/testing/render";

// Hooks compartidos del ticket (docs/spec/02-gastos.md, §10.2 punto 4): `useReceiptScan` y
// `useReceiptReview` son los mismos en la web y en la aplicación. Aquí se ejecutan con los
// proveedores reales de la web y un `fetch` de prueba que hace de servidor: sin red.

const HOUSEHOLD = "h1";
const SCAN_PATH = `/api/v1/households/${HOUSEHOLD}/expenses/receipt-scans`;

function scanOf(attachmentId: string, overrides: Partial<ReceiptScan> = {}): ReceiptScan {
  return {
    id: "scan-1",
    attachmentId,
    status: "SUCCEEDED",
    failureCode: null,
    provider: "openai-compatible",
    model: "falso",
    store: "ULTRAMARINOS PACA",
    date: "2026-12-07",
    suggestedCategoryId: null,
    lines: [
      { description: "ANCHOAS", quantity: "2", unitPriceCents: 425, totalCents: 850 },
      { description: "VERMUT", quantity: "1", unitPriceCents: 695, totalCents: 695 },
    ],
    totalCents: 1545,
    linesTotalCents: 1545,
    mismatchCents: 0,
    createdAt: "2026-12-10T10:00:00.000Z",
    ...overrides,
  } as ReceiptScan;
}

/** Respuesta de error con la forma de oRPC (la que da el servidor de verdad). */
const orpcError = (status: number, code: string, data?: Record<string, unknown>) => Response.json({ defined: true, code, status, message: code, ...(data ? { data } : {}) }, { status });

/** Servidor falso: cada lectura toma la siguiente respuesta de la lista y se anota su cuerpo. */
function scanServer(responses: Array<(body: Record<string, unknown>, request: Request) => Response | Promise<Response>>) {
  const bodies: Array<Record<string, unknown>> = [];
  const signals: AbortSignal[] = [];
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== SCAN_PATH) return new Response(null, { status: 404 });
    const body = (await request.json()) as Record<string, unknown>;
    bodies.push(body);
    signals.push(request.signal);
    const next = responses.shift();
    if (!next) throw new Error(`lectura no esperada: ${JSON.stringify(body)}`);
    return next(body, request);
  };
  return { fetch, bodies, signals };
}

/** Una respuesta que no llega hasta que se suelta (o hasta que se cancela la petición). */
function deferred() {
  let release: (response: Response) => void = () => undefined;
  const response = (_body: Record<string, unknown>, request: Request) =>
    new Promise<Response>((resolve, reject) => {
      release = resolve;
      request.signal.addEventListener("abort", () => reject(new DOMException("cancelada", "AbortError")));
    });
  return { response, release: (value: Response) => release(value) };
}

describe("useReceiptScan con un cliente de API simulado", () => {
  it("RF-GAS-21, RF-GAS-24: sube una vez, lee el adjunto con un id de cliente y deja la propuesta a la espera, pasando por «subiendo» y «leyendo»", async () => {
    const server = scanServer([(body) => Response.json(scanOf(body["attachmentId"] as string), { status: 201 })]);
    const { result } = await renderHookWithApp(() => useReceiptScan(HOUSEHOLD), { fetch: server.fetch });
    expect(result.current).toMatchObject({ phase: "idle", busy: false, attachmentId: null, scan: null, failure: null });

    let finishUpload: (value: { id: string }) => void = () => undefined;
    let uploads = 0;
    let started: Promise<void> = Promise.resolve();
    act(() => {
      started = result.current.start(() => {
        uploads += 1;
        return new Promise((resolve) => (finishUpload = resolve));
      });
    });
    await waitFor(() => expect(result.current.phase).toBe("uploading"));
    expect(result.current.busy).toBe(true);
    await act(async () => {
      finishUpload({ id: "att-1" });
      await started;
    });

    expect(uploads).toBe(1);
    expect(server.bodies).toHaveLength(1);
    expect(server.bodies[0]).toMatchObject({ attachmentId: "att-1" });
    expect(typeof server.bodies[0]?.["id"]).toBe("string");
    expect(result.current).toMatchObject({ phase: "done", busy: false, attachmentId: "att-1", failure: null });
    expect(result.current.scan?.store).toBe("ULTRAMARINOS PACA");

    // «Descartar» olvida la propuesta pero conserva el adjunto ya subido.
    act(() => result.current.reset());
    expect(result.current).toMatchObject({ phase: "idle", attachmentId: "att-1", scan: null });
  });

  it("RF-GAS-28 CA1: si los proveedores fallan, «Reintentar» lee OTRA vez el mismo adjunto (lectura nueva, sin volver a subir)", async () => {
    const server = scanServer([
      (body) => Response.json(scanOf(body["attachmentId"] as string, { id: "scan-failed", status: "FAILED", failureCode: "PROVIDER_ERROR", lines: [], totalCents: 0, linesTotalCents: 0 }), { status: 201 }),
      (body) => Response.json(scanOf(body["attachmentId"] as string, { id: "scan-2" }), { status: 201 }),
    ]);
    const { result } = await renderHookWithApp(() => useReceiptScan(HOUSEHOLD), { fetch: server.fetch });
    let uploads = 0;
    await act(() =>
      result.current.start(async () => {
        uploads += 1;
        return { id: "att-1" };
      }),
    );
    expect(result.current).toMatchObject({ phase: "failed", attachmentId: "att-1", scan: null, failure: { cause: "provider", upload: false, retryAfterSeconds: null } });

    await act(() => result.current.retry());
    expect(uploads).toBe(1);
    expect(server.bodies.map((body) => body["attachmentId"])).toEqual(["att-1", "att-1"]);
    // Cada lectura es nueva: su id de cliente no se reutiliza.
    expect(server.bodies[0]?.["id"]).not.toBe(server.bodies[1]?.["id"]);
    expect(result.current).toMatchObject({ phase: "done", attachmentId: "att-1", failure: null });
    expect(result.current.scan?.id).toBe("scan-2");
  });

  it("RF-GAS-28, RF-GAS-29 CA1: cada fallo dice su causa (límite con su espera, OCR sin configurar, imagen, sin conexión)", async () => {
    const cases: Array<{ respond: () => Response | Promise<Response>; failure: Record<string, unknown> }> = [
      { respond: () => orpcError(429, "RATE_LIMITED", { retryAfterSeconds: 120, scope: "user" }), failure: { cause: "rateLimit", retryAfterSeconds: 120 } },
      { respond: () => orpcError(503, "OCR_NOT_CONFIGURED"), failure: { cause: "notConfigured", retryAfterSeconds: null } },
      { respond: () => orpcError(422, "INVALID_IMAGE"), failure: { cause: "image" } },
      { respond: () => orpcError(413, "PAYLOAD_TOO_LARGE"), failure: { cause: "image" } },
      { respond: () => orpcError(500, "INTERNAL_SERVER_ERROR"), failure: { cause: "unknown" } },
      {
        respond: () => {
          throw new TypeError("Failed to fetch");
        },
        failure: { cause: "offline", retryAfterSeconds: null },
      },
    ];
    for (const { respond, failure } of cases) {
      const server = scanServer([respond]);
      const { result, unmount } = await renderHookWithApp(() => useReceiptScan(HOUSEHOLD), { fetch: server.fetch });
      await act(() => result.current.start(async () => ({ id: "att-1" })));
      expect(result.current.phase, JSON.stringify(failure)).toBe("failed");
      // La imagen sí se subió: se puede reintentar sobre ella.
      expect(result.current.failure).toMatchObject({ ...failure, upload: false });
      expect(result.current.attachmentId).toBe("att-1");
      unmount();
    }
  });

  it("RF-GAS-28: si falla la SUBIDA no hay adjunto, se dice que fue la subida y «Reintentar» no lee nada", async () => {
    const server = scanServer([]);
    const { result } = await renderHookWithApp(() => useReceiptScan(HOUSEHOLD), { fetch: server.fetch });
    await act(() =>
      result.current.start(async () => {
        throw Object.assign(new Error("demasiado grande"), { status: 413, code: "PAYLOAD_TOO_LARGE" });
      }),
    );
    expect(result.current).toMatchObject({ phase: "failed", attachmentId: null, failure: { cause: "image", upload: true } });
    await act(() => result.current.retry());
    expect(server.bodies).toEqual([]);
  });

  it("RF-GAS-28 CA3: cancelar corta la petición en curso, conserva el adjunto y una respuesta tardía ya no cambia nada", async () => {
    const slow = deferred();
    const server = scanServer([slow.response]);
    const { result } = await renderHookWithApp(() => useReceiptScan(HOUSEHOLD), { fetch: server.fetch });
    let started: Promise<void> = Promise.resolve();
    act(() => {
      started = result.current.start(async () => ({ id: "att-1" }));
    });
    await waitFor(() => expect(server.signals).toHaveLength(1));
    expect(result.current).toMatchObject({ phase: "reading", busy: true });

    act(() => result.current.cancel());
    expect(server.signals[0]?.aborted).toBe(true);
    await act(async () => {
      slow.release(Response.json(scanOf("att-1"), { status: 201 }));
      await started;
    });
    expect(result.current).toMatchObject({ phase: "idle", busy: false, attachmentId: "att-1", scan: null, failure: null });
  });

  it("RF-GAS-28 CA3: cerrar la pantalla (desmontar) cancela la lectura en curso", async () => {
    const slow = deferred();
    const server = scanServer([slow.response]);
    const { result, unmount } = await renderHookWithApp(() => useReceiptScan(HOUSEHOLD), { fetch: server.fetch });
    act(() => {
      void result.current.start(async () => ({ id: "att-1" }));
    });
    await waitFor(() => expect(server.signals).toHaveLength(1));
    unmount();
    expect(server.signals[0]?.aborted).toBe(true);
  });

  it("RF-GAS-31, RF-GAS-75 CA2: «Adjuntar» sube sin leer y una lectura ya guardada se enseña sin llamar al proveedor", async () => {
    const server = scanServer([]);
    const { result } = await renderHookWithApp(() => useReceiptScan(HOUSEHOLD), { fetch: server.fetch });
    let attached: string | null = null;
    await act(async () => {
      attached = await result.current.attach(async () => ({ id: "att-solo" }));
    });
    expect(attached).toBe("att-solo");
    expect(result.current).toMatchObject({ phase: "idle", attachmentId: "att-solo", scan: null });

    act(() => result.current.show(scanOf("att-bg", { id: "scan-bg" })));
    expect(result.current).toMatchObject({ phase: "done", attachmentId: "att-bg", failure: null });
    expect(result.current.scan?.id).toBe("scan-bg");
    expect(server.bodies).toEqual([]);
  });
});

describe("useReceiptReview", () => {
  const stored = [
    { description: "ANCHOAS", quantity: "2", unitPriceCents: 425, totalCents: 850, assigneeMemberIds: ["m-ana"] },
    { description: "VERMUT", quantity: "1", unitPriceCents: 695, totalCents: 695 },
    { description: "DTO SOCIO", quantity: "1", unitPriceCents: -120, totalCents: -120 },
  ];

  it("RF-GAS-25: el desglose guardado se abre sin cambios; tocar cantidad o precio recalcula el total de la línea y la suma", async () => {
    const { result } = await renderHookWithApp(() => useReceiptReview(stored, ","));
    expect(result.current.dirty).toBe(false);
    expect(result.current.lines.map((line) => [line.description, line.quantity, line.unitPrice, line.total, line.assignees])).toEqual([
      ["ANCHOAS", "2", "4,25", "8,50", ["m-ana"]],
      ["VERMUT", "1", "6,95", "6,95", []],
      ["DTO SOCIO", "1", "-1,20", "-1,20", []],
    ]);
    expect(result.current.summary.linesTotalCents).toBe(1425);

    const anchovies = result.current.lines[0]?.key as string;
    act(() => result.current.setField(anchovies, "quantity", "3"));
    expect(result.current.lines[0]?.total).toBe("12,75");
    expect(result.current.summary.linesTotalCents).toBe(1850);
    expect(result.current.dirty).toBe(true);
    // El total se puede corregir a mano, también con punto.
    act(() => result.current.setField(anchovies, "total", "12.00"));
    expect(result.current.summary.linesTotalCents).toBe(1775);
    expect(result.current.summary.inputs?.[0]).toMatchObject({ quantity: "3", totalCents: 1200, assigneeMemberIds: ["m-ana"] });
  });

  it("RF-GAS-25: una línea de descuento nace con el menos puesto y, mientras no se entienda, el desglose no se puede enviar", async () => {
    const { result } = await renderHookWithApp(() => useReceiptReview(stored, ","));
    act(() => result.current.addDiscount("Cupón"));
    const discount = result.current.lines[3];
    expect(discount).toMatchObject({ description: "Cupón", total: "-", assignees: [] });
    expect(result.current.summary.inputs).toBeNull();
    expect(result.current.summary.invalidKeys).toEqual([discount?.key]);
    act(() => result.current.setField(discount?.key as string, "total", "-2,00"));
    expect(result.current.summary.invalidKeys).toEqual([]);
    expect(result.current.summary.linesTotalCents).toBe(1225);

    act(() => result.current.addLine());
    expect(result.current.lines).toHaveLength(5);
    expect(new Set(result.current.lines.map((line) => line.key)).size).toBe(5);
    act(() => result.current.remove(result.current.lines[4]?.key as string));
    expect(result.current.summary.inputs).toHaveLength(4);
  });

  it("RF-GAS-26 CA5: seleccionar varias líneas y «Asignar a…» las asigna de una vez y vacía la selección; «Todos» las deja comunes", async () => {
    const { result } = await renderHookWithApp(() => useReceiptReview(stored, ","));
    const [first, second, third] = result.current.lines.map((line) => line.key) as [string, string, string];
    act(() => result.current.toggleSelected(second));
    act(() => result.current.toggleSelected(third));
    expect(result.current.selected).toEqual([second, third]);
    act(() => result.current.assignSelected(["m-bea", "m-ciro"]));
    expect(result.current.selected).toEqual([]);
    expect(result.current.lines.map((line) => line.assignees)).toEqual([["m-ana"], ["m-bea", "m-ciro"], ["m-bea", "m-ciro"]]);
    expect(result.current.summary.itemized.map((line) => line.assigneeMemberIds)).toEqual([["m-ana"], ["m-bea", "m-ciro"], ["m-bea", "m-ciro"]]);

    act(() => result.current.selectAll(true));
    expect(result.current.selected).toEqual([first, second, third]);
    act(() => result.current.assignSelected([]));
    expect(result.current.lines.every((line) => line.assignees.length === 0)).toBe(true);

    // Asignar y quitar a una persona de una línea.
    act(() => result.current.toggleAssignee(first, "m-bea"));
    act(() => result.current.toggleAssignee(first, "m-ana"));
    act(() => result.current.toggleAssignee(first, "m-bea"));
    expect(result.current.lines[0]?.assignees).toEqual(["m-ana"]);

    // Quitar una línea elegida la saca también de la selección.
    act(() => result.current.toggleSelected(first));
    act(() => result.current.remove(first));
    expect(result.current.selected).toEqual([]);
  });

  it("RF-GAS-26 CA4: quien deja de participar sale de las líneas; si nadie cambia, el desglose no se marca como tocado", async () => {
    const { result } = await renderHookWithApp(() => useReceiptReview([...stored.slice(0, 1), { ...stored[1], assigneeMemberIds: ["m-ana", "m-bea"] }] as typeof stored, ","));
    act(() => result.current.keepParticipants(["m-ana", "m-bea", "m-ciro"]));
    expect(result.current.dirty).toBe(false);
    act(() => result.current.keepParticipants(["m-bea"]));
    expect(result.current.dirty).toBe(true);
    // ANCHOAS era solo de Ana: pasa a «Común»; VERMUT queda para Bea.
    expect(result.current.lines.map((line) => line.assignees)).toEqual([[], ["m-bea"]]);
  });

  it("RF-GAS-24 CA2: «Usar estos datos» sustituye el desglose con claves nuevas y vacía la selección; «Quitar todo» lo deja vacío", async () => {
    const { result } = await renderHookWithApp(() => useReceiptReview(stored, ","));
    const before = result.current.lines.map((line) => line.key);
    act(() => result.current.toggleSelected(before[0] as string));
    act(() => result.current.replace(scanOf("att-1").lines));
    expect(result.current.selected).toEqual([]);
    expect(result.current.lines.map((line) => line.description)).toEqual(["ANCHOAS", "VERMUT"]);
    expect(result.current.lines.some((line) => before.includes(line.key))).toBe(false);
    expect(result.current.summary.linesTotalCents).toBe(1545);
    expect(result.current.dirty).toBe(true);

    act(() => result.current.clear());
    expect(result.current.lines).toEqual([]);
    expect(result.current.summary).toMatchObject({ inputs: [], linesTotalCents: 0 });
  });
});
