import type { ReactNode } from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import expensesEs from "@fogarr/module-expenses/i18n/es.json";
import { I18nProvider } from "@/core/i18n";
import type { ExpenseFormData } from "../data/hooks";
import { expense } from "../data/fixtures";
import { ExpenseForm } from "./expense-form";

// El formulario de verdad con sus reglas (dominio compartido); solo se sustituyen la cola y la
// mutación de edición, que aquí se espían.
const created: Array<{ input: Record<string, unknown>; label: unknown; photo: unknown; options: unknown }> = [];
const updated: Array<Record<string, unknown>> = [];
const mockAttached: unknown[] = [];
jest.mock("../data/hooks", () => ({
  // La regla real: sin conexión «offline», con conexión «ifDelayed».
  backgroundScanFor: (supported: boolean, online: boolean) => (supported ? (online ? "ifDelayed" : "offline") : null),
  useExpenseCreate: () => ({
    available: true,
    create: async (input: Record<string, unknown>, label: unknown, photo: unknown, options: unknown) => {
      created.push({ input, label, photo: photo ?? null, options: options ?? null });
    },
  }),
  useReceiptAttach: () => ({ available: true, attach: async (...args: unknown[]) => mockAttached.push(args) }),
  // Servidor con la revisión 20: lee en segundo plano la foto que llega por la cola.
  useBackgroundScanSupported: () => true,
  // Etiqueta al vuelo: directa (no por la cola); aquí se anota y responde lo que diga la prueba.
  useCreateTagNow: () => ({
    isPending: false,
    error: mockTagError,
    reset: () => undefined,
    create: (name: string, onCreated: (tag: { id: string; name: string; color: string }) => void) => {
      mockTagCreates.push(name);
      if (!mockTagError) onCreated({ id: "tag-new", name, color: "#8b5cf6" });
    },
  }),
}));
const mockTagCreates: string[] = [];
let mockTagError: unknown = null;
jest.mock("@fogarr/module-expenses/client/use-expenses", () => ({
  useUpdateExpense: () => ({ isPending: false, mutate: (input: Record<string, unknown>) => updated.push(input) }),
}));
// La cola y el servidor (revisión 19), la cámara y la lectura del ticket se sustituyen; el
// desglose (`useReceiptReview`) y sus reglas son los de verdad.
jest.mock("@fogarr/core/client", () => ({ ...jest.requireActual<object>("@fogarr/core/client"), useServerSupports: () => true }));
jest.mock("@/core/outbox", () => ({ useOutbox: () => ({ active: true, uploadNow: async () => ({ id: "att-up" }) }) }));
jest.mock("@/core/components/authorized-image", () => ({ AuthorizedImage: () => null }));
const MOCK_PHOTO = { uri: "file:///cache/ticket.jpg", mimeType: "image/jpeg", name: "ticket.jpg", extension: "jpg" };
jest.mock("@/core/attachments", () => ({ pickPhoto: async () => ({ status: "picked", file: MOCK_PHOTO }) }));
type MockScanState = { phase: string; scan: unknown; failure: unknown; attachmentId: string | null };
let mockScan: MockScanState = { phase: "idle", scan: null, failure: null, attachmentId: null };
const mockStarted: unknown[] = [];
const mockShown: unknown[] = [];
const mockDismissed: unknown[] = [];
jest.mock("@fogarr/module-expenses/client/use-receipt", () => ({
  ...jest.requireActual<object>("@fogarr/module-expenses/client/use-receipt"),
  useDismissReceiptReview: () => ({ mutate: (input: unknown) => mockDismissed.push(input) }),
  useReceiptScan: () => ({
    ...mockScan,
    busy: false,
    start: async (upload: unknown) => mockStarted.push(upload),
    attach: async () => null,
    retry: async () => undefined,
    cancel: () => undefined,
    reset: () => undefined,
    show: (scan: unknown) => mockShown.push(scan),
  }),
}));

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider moduleMessages={{ es: [expensesEs], gl: [], en: [] }}>{children}</I18nProvider>;
const member = (id: string, displayName: string, isSelf = false) => ({ id, displayName, avatar: null, color: null, role: "MEMBER", status: "ACTIVE", hasAccount: true, isSelf, joinedAt: "2026-01-01T00:00:00.000Z", leftAt: null });
const data = {
  household: { id: "h1", type: "SHARED", status: "ACTIVE", currency: "EUR", timezone: "Europe/Madrid", permissions: ["expenses.expense.create"], member: { id: "m-ana" } },
  members: [member("m-ana", "Ana", true), member("m-bea", "Bea")],
  categories: [{ id: "cat-other", key: "other", name: "Otros", emoji: "📦" }],
  tags: [],
  profiles: [
    { memberId: "m-ana", includeInDefaultSplit: true, defaultShares: 1 },
    { memberId: "m-bea", includeInDefaultSplit: true, defaultShares: 1 },
  ],
  defaultStrategy: "EQUAL",
  ocrEnabled: true,
} as unknown as ExpenseFormData;

const SCAN = {
  id: "scan-1",
  attachmentId: "att-scan",
  status: "SUCCEEDED",
  failureCode: null,
  provider: "openai-compatible",
  model: "falso",
  store: "ULTRAMARINOS PACA",
  date: "2026-12-09",
  suggestedCategoryId: null,
  lines: [
    { description: "LECHE", quantity: "1", unitPriceCents: 120, totalCents: 120 },
    { description: "CAFÉ", quantity: "1", unitPriceCents: 1305, totalCents: 1305 },
  ],
  totalCents: 1425,
  linesTotalCents: 1425,
  mismatchCents: 0,
  createdAt: "2026-12-10T10:00:00.000Z",
};

async function fill(amount: string, description = "Cena") {
  await fireEvent.changeText(screen.getByTestId("expense-amount"), amount);
  await fireEvent.changeText(screen.getByTestId("expense-description"), description);
}

describe("formulario de gasto (aplicación)", () => {
  it("RF-GAS-12 CA1: con importes que no suman dice cuánto falta y no se guarda; cuadrado, el alta va a la cola en céntimos con su id", async () => {
    created.length = 0;
    const done = jest.fn();
    await render(<ExpenseForm householdId="h1" data={data} online={false} onDone={done} />, { wrapper });
    await fill("10,01");
    // A partes iguales la parte de cada uno se ve en vivo: el céntimo sobrante va al primero.
    expect(screen.getByTestId("split-part-m-ana")).toHaveTextContent(/5,01/);
    expect(screen.getByTestId("split-part-m-bea")).toHaveTextContent(/5,00/);

    await fireEvent.press(screen.getByTestId("split-strategy-CUSTOM"));
    await fireEvent.changeText(screen.getByTestId("split-value-m-ana"), "4");
    await fireEvent.changeText(screen.getByTestId("split-value-m-bea"), "5");
    expect(screen.getByTestId("split-message")).toHaveTextContent(/1,01/);
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(created).toEqual([]);
    expect(done).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId("split-value-m-bea"), "6,01");
    expect(screen.queryByTestId("split-message")).toBeNull();
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(created).toHaveLength(1);
    expect(created[0]?.input).toMatchObject({
      description: "Cena",
      amountCents: 1001,
      categoryId: "cat-other",
      paidByMemberId: "m-ana",
      split: { strategy: "CUSTOM", participants: [{ memberId: "m-ana", value: 400 }, { memberId: "m-bea", value: 601 }] },
    });
    expect(typeof created[0]?.input["id"]).toBe("string");
    expect(done).toHaveBeenCalled();
  });

  it("RF-GAS-18 CA4: incluir a un miembro sin cuenta avisa sin bloquear; «por pesos entre los adultos» lo saca y «Quitar» conserva el modo", async () => {
    created.length = 0;
    const withChild = {
      ...data,
      members: [...data.members, { ...member("m-ciro", "Ciro"), hasAccount: false }],
      profiles: [...data.profiles, { memberId: "m-ciro", includeInDefaultSplit: false, defaultShares: 1 }],
    } as unknown as ExpenseFormData;
    await render(<ExpenseForm householdId="h1" data={withChild} online={false} onDone={() => undefined} />, { wrapper });
    await fill("9", "Cine");
    expect(screen.queryByTestId("split-accountless-hint")).toBeNull();

    await fireEvent.press(screen.getByTestId("split-toggle-m-ciro"));
    expect(screen.getByTestId("split-accountless-hint")).toHaveTextContent(/Ciro no tiene cuenta/);
    await fireEvent.press(screen.getByTestId("split-accountless-shares"));
    expect(screen.queryByTestId("split-accountless-hint")).toBeNull();
    expect(screen.getByTestId("split-strategy-SHARES")).toBeSelected();
    expect(screen.getByTestId("split-part-m-ana")).toHaveTextContent(/4,50/);
    expect(screen.getByTestId("split-part-m-ciro")).toHaveTextContent("—");

    await fireEvent.press(screen.getByTestId("split-toggle-m-ciro"));
    await fireEvent.press(screen.getByTestId("split-accountless-exclude"));
    expect(screen.getByTestId("split-strategy-SHARES")).toBeSelected();
    expect(screen.queryByTestId("split-accountless-hint")).toBeNull();

    // El aviso no bloquea: con Ciro dentro, el alta va a la cola.
    await fireEvent.press(screen.getByTestId("split-toggle-m-ciro"));
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(created).toHaveLength(1);
    expect(created[0]?.input).toMatchObject({
      split: { strategy: "SHARES", participants: [{ memberId: "m-ana", value: 1 }, { memberId: "m-bea", value: 1 }, { memberId: "m-ciro", value: 1 }] },
    });
  });

  it("RF-GAS-01: un importe con más de dos decimales o cero no se guarda", async () => {
    created.length = 0;
    await render(<ExpenseForm householdId="h1" data={data} online onDone={() => undefined} />, { wrapper });
    for (const amount of ["1,005", "0"]) {
      await fill(amount);
      await fireEvent.press(screen.getByTestId("expense-save"));
    }
    expect(created).toEqual([]);
    expect(screen.getByText(expensesEs.expenses.form.amountInvalid)).toBeTruthy();
  });

  it("RF-GAS-04 CA5 y RF-GAS-17: la edición lleva la versión cargada y, sin tocar el reparto, no lo envía; sin conexión no se puede", async () => {
    updated.length = 0;
    const current = expense({ id: "e1", amountCents: 1000, updatedAt: "2026-12-10T11:00:00.000Z" });
    const view = await render(<ExpenseForm householdId="h1" data={data} expense={current} online={false} onDone={() => undefined} />, { wrapper });
    expect(screen.getByTestId("expense-save")).toBeDisabled();
    await view.rerender(<ExpenseForm householdId="h1" data={data} expense={current} online onDone={() => undefined} />);
    await fireEvent.changeText(screen.getByTestId("expense-amount"), "12");
    // Vista previa: el servidor reaplicará la estrategia guardada al importe nuevo.
    expect(screen.getByTestId("split-part-m-ana")).toHaveTextContent(/6,00/);
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ householdId: "h1", expenseId: "e1", amountCents: 1200, expectedUpdatedAt: "2026-12-10T11:00:00.000Z" });
    expect(updated[0]).not.toHaveProperty("split");
  });

  it("RF-GAS-04 CA5: una lectura nueva del gasto (la cola invalida todas las consultas) no borra lo tecleado ni cambia la versión que se envía", async () => {
    updated.length = 0;
    const opened = expense({ id: "e1", description: "Luz", amountCents: 1000, updatedAt: "2026-12-10T11:00:00.000Z" });
    const view = await render(<ExpenseForm householdId="h1" data={data} expense={opened} online onDone={() => undefined} />, { wrapper });
    await fireEvent.changeText(screen.getByTestId("expense-description"), "Luz (mía)");
    // Otra persona lo cambió y la consulta trae la versión nueva: el formulario sigue con la abierta.
    await view.rerender(<ExpenseForm householdId="h1" data={data} expense={expense({ id: "e1", description: "Luz de noviembre", amountCents: 1000, updatedAt: "2026-12-10T12:00:00.000Z" })} online onDone={() => undefined} />);
    expect(screen.getByTestId("expense-description")).toHaveProp("value", "Luz (mía)");
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(updated[0]).toMatchObject({ description: "Luz (mía)", expectedUpdatedAt: "2026-12-10T11:00:00.000Z" });
  });

  it("RF-GAS-24, RF-GAS-26 y RF-GAS-27: «Usar estos datos» rellena importe y descripción, abre «Por líneas» y el alta lleva el ticket y las líneas asignadas en céntimos", async () => {
    created.length = 0;
    mockScan = { phase: "done", scan: SCAN, failure: null, attachmentId: "att-scan" };
    try {
      await render(<ExpenseForm householdId="h1" data={data} online onDone={() => undefined} />, { wrapper });
      await fireEvent.press(screen.getByTestId("receipt-use"));
    } finally {
      mockScan = { phase: "idle", scan: null, failure: null, attachmentId: null };
    }
    expect(screen.getByTestId("expense-amount").props.value).toBe("14,25");
    expect(screen.getByTestId("expense-description").props.value).toBe("ULTRAMARINOS PACA");
    // La leche, solo para Bea; el café, común: Bea 1,20 + 6,52 y Ana 6,53 (el céntimo, al primero).
    await fireEvent.press(screen.getByTestId("receipt-assign-0-m-bea"));
    expect(screen.getByTestId("split-part-m-ana")).toHaveTextContent(/6,53/);
    expect(screen.getByTestId("split-part-m-bea")).toHaveTextContent(/7,72/);
    // Tocar una línea cambia el importe mientras siga a la suma (RF-GAS-25 CA2).
    await fireEvent.changeText(screen.getByTestId("receipt-line-total-1"), "13,10");
    expect(screen.getByTestId("expense-amount").props.value).toBe("14,30");
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(created).toHaveLength(1);
    expect(created[0]?.photo).toBeNull();
    expect(created[0]?.input).toMatchObject({
      amountCents: 1430,
      date: "2026-12-09",
      split: { strategy: "ITEMIZED" },
      receipt: {
        attachmentId: "att-scan",
        scanId: "scan-1",
        lines: [
          { description: "LECHE", quantity: "1", unitPriceCents: 120, totalCents: 120, assigneeMemberIds: ["m-bea"] },
          { description: "CAFÉ", totalCents: 1310, assigneeMemberIds: [] },
        ],
      },
    });
  });

  it("RF-GAS-26 CA7: asignar a mano líneas a alguien («Solo yo» incluido) pasa el reparto a «Por líneas»", async () => {
    await render(<ExpenseForm householdId="h1" data={data} online onDone={() => undefined} />, { wrapper });
    await fireEvent.press(screen.getByTestId("receipt-add-line"));
    await fireEvent.changeText(screen.getByTestId("receipt-line-total-0"), "10");
    await fireEvent.press(screen.getByTestId("receipt-add-line"));
    await fireEvent.changeText(screen.getByTestId("receipt-line-total-1"), "4");
    expect(screen.getByTestId("split-strategy-EQUAL")).toHaveProp("accessibilityState", expect.objectContaining({ selected: true }));
    // «Solo yo» sobre la segunda línea: Ana paga sola los 4,00 € y el común se reparte.
    await fireEvent.press(screen.getByTestId("receipt-select-1"));
    await fireEvent.press(screen.getByTestId("receipt-bulk-me"));
    expect(screen.getByTestId("split-strategy-ITEMIZED")).toHaveProp("accessibilityState", expect.objectContaining({ selected: true }));
    expect(screen.getByTestId("split-part-m-ana")).toHaveTextContent(/9,00/);
    expect(screen.getByTestId("split-part-m-bea")).toHaveTextContent(/5,00/);
  });

  it("RF-GAS-75 CA2: sin conexión la foto se queda en el formulario, «Leer ticket» explica que necesita red y el alta encola la foto detrás del gasto", async () => {
    created.length = 0;
    mockStarted.length = 0;
    await render(<ExpenseForm householdId="h1" data={data} online={false} onDone={() => undefined} />, { wrapper });
    await fireEvent.press(screen.getByTestId("receipt-camera"));
    expect(screen.getByTestId("receipt-read")).toBeDisabled();
    expect(screen.getByTestId("receipt-read-offline")).toBeTruthy();
    expect(mockStarted).toEqual([]);
    await fill("14,25", "Súper");
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(created).toHaveLength(1);
    expect(created[0]?.photo).toEqual(MOCK_PHOTO);
    // El gasto no lleva el adjunto (aún no existe): lo vincula la subida al llegar.
    expect(created[0]?.input).not.toHaveProperty("receipt");
    // Hecha sin conexión y sin leer: el servidor la leerá al llegar y avisará para revisarla.
    expect(created[0]?.options).toEqual({ backgroundScan: "offline" });
  });

  it("RF-GAS-75 CA2: con conexión, una foto que no se leyó pide la lectura solo si su envío no sale a la primera", async () => {
    created.length = 0;
    await render(<ExpenseForm householdId="h1" data={{ ...data, ocrEnabled: false }} online onDone={() => undefined} />, { wrapper });
    await fireEvent.press(screen.getByTestId("receipt-camera"));
    await fill("3", "Pan");
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(created).toHaveLength(1);
    expect(created[0]?.photo).toEqual(MOCK_PHOTO);
    expect(created[0]?.options).toEqual({ backgroundScan: "ifDelayed" });
  });

  it("RF-GAS-75 CA2: la revisión de un ticket leído en segundo plano abre «Ticket detectado» con la lectura guardada (sin volver a leer); «Usar estos datos» y guardar la envía con su `scanId` y `expectedUpdatedAt`", async () => {
    updated.length = 0;
    mockShown.length = 0;
    mockStarted.length = 0;
    const current = expense({ id: "e1", amountCents: 1425, description: "Súper", receiptAttachmentId: "att-scan", updatedAt: "2026-12-10T12:00:00.000Z" });
    // El formulario pide enseñar la lectura guardada; el escáner (sustituido) la tiene «hecha».
    mockScan = { phase: "done", scan: SCAN, failure: null, attachmentId: "att-scan" };
    try {
      await render(<ExpenseForm householdId="h1" data={data} expense={current} online onDone={() => undefined} storedScan={SCAN as never} />, { wrapper });
      expect(mockShown).toEqual([SCAN]);
      expect(mockStarted).toEqual([]);
      expect(screen.getByTestId("receipt-stored-hint")).toBeTruthy();
      await fireEvent.press(screen.getByTestId("receipt-use"));
    } finally {
      mockScan = { phase: "idle", scan: null, failure: null, attachmentId: null };
    }
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ expenseId: "e1", expectedUpdatedAt: "2026-12-10T12:00:00.000Z", split: { strategy: "ITEMIZED" }, receipt: { scanId: "scan-1" } });
  });

  it("RF-GAS-75 CA2: «Descartar» la lectura hecha en segundo plano la descarta también en el servidor; una lectura hecha aquí no", async () => {
    mockDismissed.length = 0;
    const current = expense({ id: "e1", amountCents: 1425, receiptAttachmentId: "att-scan" });
    mockScan = { phase: "done", scan: SCAN, failure: null, attachmentId: "att-scan" };
    try {
      const view = await render(<ExpenseForm householdId="h1" data={data} expense={current} online onDone={() => undefined} storedScan={SCAN as never} />, { wrapper });
      await fireEvent.press(screen.getByTestId("receipt-discard"));
      expect(mockDismissed).toEqual([{ householdId: "h1", scanId: "scan-1" }]);
      await view.unmount();
      await render(<ExpenseForm householdId="h1" data={data} expense={current} online onDone={() => undefined} />, { wrapper });
      await fireEvent.press(screen.getByTestId("receipt-discard"));
      expect(mockDismissed).toHaveLength(1);
    } finally {
      mockScan = { phase: "idle", scan: null, failure: null, attachmentId: null };
    }
  });

  it("RF-GAS-32 y RF-GAS-25 CA3: un gasto por líneas se edita en la aplicación; cambiar una línea envía el desglose y el importe nuevo", async () => {
    updated.length = 0;
    const current = expense({
      id: "e1",
      amountCents: 1425,
      splitStrategy: "ITEMIZED",
      splits: [
        { memberId: "m-ana", amountCents: 653, inputValue: null },
        { memberId: "m-bea", amountCents: 772, inputValue: null },
      ],
      receiptAttachmentId: "att-1",
      receiptLines: [
        { id: "l1", position: 0, description: "LECHE", quantity: "1", unitPriceCents: 120, totalCents: 120, assigneeMemberIds: ["m-bea"] },
        { id: "l2", position: 1, description: "CAFÉ", quantity: "1", unitPriceCents: 1305, totalCents: 1305, assigneeMemberIds: [] },
      ],
    });
    await render(<ExpenseForm householdId="h1" data={data} expense={current} online onDone={() => undefined} />, { wrapper });
    expect(screen.getByTestId("split-strategy-ITEMIZED")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("receipt-line-total-0"), "2,20");
    expect(screen.getByTestId("expense-amount").props.value).toBe("15,25");
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({
      expenseId: "e1",
      amountCents: 1525,
      receipt: { lines: [{ description: "LECHE", totalCents: 220, assigneeMemberIds: ["m-bea"] }, { description: "CAFÉ", totalCents: 1305, assigneeMemberIds: [] }] },
    });
    // La imagen no cambió: no se envía.
    expect(updated[0]?.["receipt"]).not.toHaveProperty("attachmentId");
  });

  it("RF-GAS-17 CA4: en «Importes» la vista previa reescala desde lo tecleado, como el servidor: 0,01 → 10,00 vuelve a 3,33 / 6,67", async () => {
    updated.length = 0;
    // Se tecleó 3,33 / 6,67 con 10,00 y después se bajó el importe a 0,01.
    const current = expense({
      id: "e2",
      amountCents: 1,
      splitStrategy: "CUSTOM",
      splits: [
        { memberId: "m-ana", amountCents: 0, inputValue: 333 },
        { memberId: "m-bea", amountCents: 1, inputValue: 667 },
      ],
    });
    await render(<ExpenseForm householdId="h1" data={data} expense={current} online onDone={() => undefined} />, { wrapper });
    await fireEvent.changeText(screen.getByTestId("expense-amount"), "10,00");
    expect(screen.getByTestId("split-part-m-ana")).toHaveTextContent(/3,33/);
    expect(screen.getByTestId("split-part-m-bea")).toHaveTextContent(/6,67/);
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ expenseId: "e2", amountCents: 1000 });
    // Sin reparto: lo reescala el servidor desde lo tecleado guardado.
    expect(updated[0]).not.toHaveProperty("split");
  });

  it("RF-GAS-47 (aplicación): con conexión se crea una etiqueta al vuelo desde el formulario, directa y no por la cola, y queda marcada en el gasto", async () => {
    created.length = 0;
    mockTagCreates.length = 0;
    mockTagError = null;
    const manages = { ...data, household: { ...data.household, permissions: ["expenses.expense.create", "expenses.tag.manage"] } } as unknown as ExpenseFormData;
    await render(<ExpenseForm householdId="h1" data={manages} online onDone={() => undefined} />, { wrapper });
    expect(screen.getByTestId("tag-create-submit")).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId("tag-create-name"), "  Viaje a Lugo  ");
    await fireEvent.press(screen.getByTestId("tag-create-submit"));
    expect(mockTagCreates).toEqual(["Viaje a Lugo"]);
    // Se vacía la caja y la etiqueta nueva va en el alta, que sigue yendo a la cola.
    expect(screen.getByTestId("tag-create-name").props.value).toBe("");
    await fill("12");
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(created[0]?.input).toMatchObject({ tagIds: ["tag-new"] });
  });

  it("RF-GAS-47 (aplicación): sin conexión no se ofrece crear la etiqueta (exige conexión) y se explica por qué", async () => {
    mockTagCreates.length = 0;
    mockTagError = null;
    const manages = { ...data, household: { ...data.household, permissions: ["expenses.expense.create", "expenses.tag.manage"] } } as unknown as ExpenseFormData;
    await render(<ExpenseForm householdId="h1" data={manages} online={false} onDone={() => undefined} />, { wrapper });
    expect(screen.getByTestId("tag-create-offline")).toHaveTextContent(expensesEs.expenses.app.tagNeedsConnection);
    expect(screen.getByTestId("tag-create-name").props.editable).toBe(false);
    expect(screen.getByTestId("tag-create-submit")).toBeDisabled();
    await fireEvent(screen.getByTestId("tag-create-name"), "submitEditing");
    expect(mockTagCreates).toEqual([]);
  });

  it("RF-GAS-47 CA1 (aplicación): un nombre repetido explica el error del servidor; sin `expenses.tag.manage` no se ofrece", async () => {
    mockTagError = { code: "DUPLICATE_TAG", status: 409 };
    const manages = { ...data, household: { ...data.household, permissions: ["expenses.expense.create", "expenses.tag.manage"] } } as unknown as ExpenseFormData;
    const { unmount } = await render(<ExpenseForm householdId="h1" data={manages} online onDone={() => undefined} />, { wrapper });
    expect(screen.getByTestId("tag-create-error")).toHaveTextContent(expensesEs.expenses.errors.DUPLICATE_TAG);
    await unmount();
    mockTagError = null;
    await render(<ExpenseForm householdId="h1" data={data} online onDone={() => undefined} />, { wrapper });
    expect(screen.queryByTestId("tag-create")).toBeNull();
  });
});
