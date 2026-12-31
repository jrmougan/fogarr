import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Expense, ReceiptScan } from "@fogarr/module-expenses/domain/types";
import { repeatQuickAction, type HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { ExpenseEditPage, ExpenseNewPage } from "../pages/expense-form-pages";
import { ExpenseForm } from "./expense-form";

// Formulario web de un gasto (docs/spec/02-gastos.md, §6.1 y §6.2) con interacción de verdad:
// los componentes, los hooks compartidos y las reglas del dominio son los reales; solo el
// servidor es un `fetch` de prueba que contesta las lecturas y anota las escrituras.

const H = "h1";
const household: HouseholdView = {
  id: H,
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m-ana", displayName: "Ana", role: "OWNER" },
  modules: [],
  permissions: ["expenses.expense.create", "expenses.expense.update", "expenses.tag.manage", "expenses.recurring.manage"],
};

const member = (id: string, displayName: string, options: { isSelf?: boolean; hasAccount?: boolean; joinedAt: string }) => ({
  id,
  displayName,
  avatar: null,
  color: null,
  role: "MEMBER",
  status: "ACTIVE",
  hasAccount: options.hasAccount ?? true,
  isSelf: options.isSelf ?? false,
  joinedAt: options.joinedAt,
  leftAt: null,
});
// Orden canónico: Ana, Bea y Ciro (sin cuenta). Decide a quién va el céntimo sobrante.
const MEMBERS = [
  member("m-ana", "Ana", { isSelf: true, joinedAt: "2026-01-01T00:00:00.000Z" }),
  member("m-bea", "Bea", { joinedAt: "2026-01-02T00:00:00.000Z" }),
  member("m-ciro", "Ciro", { hasAccount: false, joinedAt: "2026-01-03T00:00:00.000Z" }),
];
const CATEGORIES = [
  { id: "cat-other", key: "other", name: "Otros", emoji: "📦", hex: "#888888", isSystem: true, position: 0 },
  { id: "cat-food", key: "food", name: "Comida", emoji: "🛒", hex: "#22aa22", isSystem: true, position: 1 },
];

const SCAN: ReceiptScan = {
  id: "scan-bg",
  attachmentId: "att-ticket",
  status: "SUCCEEDED",
  failureCode: null,
  provider: "openai-compatible",
  model: "falso",
  store: "ULTRAMARINOS PACA",
  date: "2026-12-07",
  suggestedCategoryId: "cat-food",
  lines: [
    { description: "ANCHOAS", quantity: "2", unitPriceCents: 425, totalCents: 850 },
    { description: "VERMUT", quantity: "1", unitPriceCents: 695, totalCents: 695 },
    { description: "DTO SOCIO", quantity: "1", unitPriceCents: -120, totalCents: -120 },
  ],
  totalCents: 1425,
  linesTotalCents: 1425,
  mismatchCents: 0,
  createdAt: "2026-12-10T10:00:00.000Z",
} as ReceiptScan;

interface Write {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

interface ServerOptions {
  categories?: typeof CATEGORIES;
  /** Nadie entra en el reparto por defecto (perfiles de reparto todos excluidos). */
  noDefaultParticipants?: boolean;
  /** El gasto que devuelve `GET …/expenses/e1` en cada lectura (puede cambiar entre lecturas). */
  expense?: () => Expense;
  /** Respuesta a `PATCH …/expenses/{id}`; por defecto, 200. */
  patch?: (body: Record<string, unknown>) => Response;
}

/** Respuesta de error con la forma de oRPC (la que da el servidor de verdad). */
const orpcError = (status: number, code: string, message: string) => Response.json({ defined: true, code, status, message }, { status });

/** Servidor falso del formulario: contesta las lecturas que necesita y anota cada escritura. */
function fakeServer(options: ServerOptions = {}) {
  const writes: Write[] = [];
  let expenseReads = 0;
  const base = `/api/v1/households/${H}`;
  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    if (request.method !== "GET") {
      const text = await request.text();
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      writes.push({ method: request.method, path, body });
      if (path === `${base}/expenses/expenses` && request.method === "POST") return Response.json({ id: body["id"], description: body["description"] }, { status: 201 });
      if (path.startsWith(`${base}/expenses/expenses/`) && request.method === "PATCH") return options.patch ? options.patch(body) : Response.json({ id: path.split("/").at(-1) }, { status: 200 });
      if (path.endsWith("/dismiss")) return Response.json({ ok: true });
      return new Response(null, { status: 404 });
    }
    if (path === `${base}/expenses/expenses/e1` && options.expense) {
      expenseReads += 1;
      return Response.json(options.expense());
    }
    switch (path) {
      case base:
        return Response.json({ id: H, name: "Casa", type: "HOME", status: "ACTIVE", currency: "EUR", timezone: "Europe/Madrid", locale: "es", icon: null });
      case `${base}/members`:
        return Response.json({ items: MEMBERS, nextCursor: null });
      case `${base}/expenses/categories`:
        return Response.json({ items: options.categories ?? CATEGORIES });
      case `${base}/expenses/tags`:
        return Response.json({ items: [] });
      case `${base}/expenses/member-profiles`:
        if (options.noDefaultParticipants) return Response.json({ items: MEMBERS.map((item) => ({ memberId: item.id, includeInDefaultSplit: false, defaultShares: 1 })) });
        return Response.json({
          items: [
            { memberId: "m-ana", includeInDefaultSplit: true, defaultShares: 1 },
            { memberId: "m-bea", includeInDefaultSplit: true, defaultShares: 1 },
            // Miembro sin cuenta: fuera del reparto por defecto (RF-GAS-18).
            { memberId: "m-ciro", includeInDefaultSplit: false, defaultShares: 1 },
          ],
        });
      case `${base}/expenses/settings`:
        return Response.json({ defaultSplitStrategy: "EQUAL", settlementMethods: ["CASH"] });
      case `${base}/expenses/ocr-status`:
        return Response.json({ enabled: true, providers: ["openai-compatible"] });
      default:
        return new Response(null, { status: 404 });
    }
  };
  return { fetch, writes, reads: () => expenseReads };
}

const editor = () => screen.getByTestId("split-editor");
const row = (name: string) => within(editor()).getByText(name).closest("li") as HTMLElement;
const partOf = (name: string) => within(row(name)).getByTestId("split-part").textContent?.replace(/\s/g, " ");
const valueOf = (element: HTMLElement) => (element as HTMLInputElement).value;
const amountField = () => screen.getByLabelText("Importe (EUR)");
const saveButton = () => screen.getByRole("button", { name: "Guardar gasto" });

async function openForm(props: { expense?: Expense; storedScan?: ReceiptScan; household?: HouseholdView } = {}, options: ServerOptions = {}) {
  const server = fakeServer(options);
  const onSaved = vi.fn();
  await renderWithApp(<ExpenseForm household={household} onSaved={onSaved} onCancel={() => undefined} {...props} />, { fetch: server.fetch });
  await screen.findByTestId("expense-form");
  return { ...server, onSaved };
}

describe("formulario web de un gasto", () => {
  it("RF-GAS-18 CA1, RF-GAS-11, RF-GAS-16, RF-GAS-13 CA1, RF-GAS-01 CA6: reparto por defecto sin el miembro sin cuenta, partes en vivo, porcentajes que no suman bloquean y el alta lleva su id y los puntos", async () => {
    const user = userEvent.setup();
    const { writes, onSaved } = await openForm();

    // Por defecto, solo los miembros con cuenta (Ciro no tiene).
    expect((within(row("Ana")).getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    expect((within(row("Bea")).getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    expect((within(row("Ciro")).getByRole("checkbox") as HTMLInputElement).checked).toBe(false);

    await user.type(screen.getByLabelText("Descripción"), "Cena");
    await user.type(amountField(), "10,01");
    // A partes iguales, el céntimo sobrante va al primero en el orden canónico.
    expect(partOf("Ana")).toMatch(/5,01/);
    expect(partOf("Bea")).toMatch(/5,00/);
    expect(partOf("Ciro")).toBe("—");

    // Se puede incluir al miembro sin cuenta en este gasto (RF-GAS-18 CA2).
    await user.click(within(row("Ciro")).getByRole("checkbox"));
    expect([partOf("Ana"), partOf("Bea"), partOf("Ciro")]).toEqual([expect.stringMatching(/3,34/), expect.stringMatching(/3,34/), expect.stringMatching(/3,33/)]);

    await user.selectOptions(screen.getByLabelText("Cómo se reparte"), "PERCENT");
    await user.type(screen.getByLabelText("Porcentaje de Ana"), "50");
    await user.type(screen.getByLabelText("Porcentaje de Bea"), "30");
    // Falta un 20 %: no se puede guardar.
    expect(screen.getByTestId("split-remaining").textContent).toMatch(/Falta un 20\s%/);
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText("Porcentaje de Ciro"), "25");
    expect(screen.getByTestId("split-remaining").textContent).toMatch(/Sobra un 5\s%/);
    await user.clear(screen.getByLabelText("Porcentaje de Ciro"));
    await user.type(screen.getByLabelText("Porcentaje de Ciro"), "20");
    expect(screen.queryByTestId("split-remaining")).toBeNull();
    // 10,01 al 50/30/20: 5,01 (con el céntimo del mayor resto), 3,00 y 2,00.
    expect([partOf("Ana"), partOf("Bea"), partOf("Ciro")]).toEqual([expect.stringMatching(/5,01/), expect.stringMatching(/3,00/), expect.stringMatching(/2,00/)]);

    await user.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const created = writes.filter((write) => write.method === "POST" && write.path.endsWith("/expenses/expenses"));
    expect(created).toHaveLength(1);
    expect(created[0]?.body).toMatchObject({
      description: "Cena",
      amountCents: 1001,
      categoryId: "cat-other",
      paidByMemberId: "m-ana",
      split: {
        strategy: "PERCENT",
        participants: [
          { memberId: "m-ana", value: 5000 },
          { memberId: "m-bea", value: 3000 },
          { memberId: "m-ciro", value: 2000 },
        ],
      },
    });
    expect(typeof created[0]?.body["id"]).toBe("string");
  });

  it("RF-GAS-18 CA4: incluir al miembro sin cuenta avisa sin bloquear; «por pesos entre los adultos» lo saca y reparte con los pesos del perfil", async () => {
    const user = userEvent.setup();
    const { writes, onSaved } = await openForm();
    await user.type(screen.getByLabelText("Descripción"), "Cine");
    await user.type(amountField(), "9");
    expect(screen.queryByTestId("split-accountless-hint")).toBeNull();

    await user.click(within(row("Ciro")).getByRole("checkbox"));
    const hint = screen.getByTestId("split-accountless-hint");
    expect(hint.textContent).toMatch(/Ciro no tiene cuenta/);
    // El aviso no bloquea: se puede guardar con Ciro dentro.
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);

    await user.click(within(hint).getByRole("button", { name: "Repartir por pesos entre los adultos" }));
    expect(screen.queryByTestId("split-accountless-hint")).toBeNull();
    expect((screen.getByLabelText("Cómo se reparte") as HTMLSelectElement).value).toBe("SHARES");
    expect((within(row("Ciro")).getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    expect(valueOf(screen.getByLabelText("Peso de Ana"))).toBe("1");
    expect([partOf("Ana"), partOf("Bea"), partOf("Ciro")]).toEqual([expect.stringMatching(/4,50/), expect.stringMatching(/4,50/), "—"]);

    await user.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(writes.find((write) => write.method === "POST")?.body).toMatchObject({
      split: { strategy: "SHARES", participants: [{ memberId: "m-ana", value: 1 }, { memberId: "m-bea", value: 1 }] },
    });
  });

  it("RF-GAS-18 CA4: «Quitar a Ciro» conserva la estrategia; el aviso se puede ignorar y guardar con él", async () => {
    const user = userEvent.setup();
    const { writes, onSaved } = await openForm();
    await user.type(screen.getByLabelText("Descripción"), "Merienda");
    await user.type(amountField(), "6");
    await user.click(within(row("Ciro")).getByRole("checkbox"));
    await user.click(within(screen.getByTestId("split-accountless-hint")).getByRole("button", { name: "Quitar a Ciro" }));
    expect((screen.getByLabelText("Cómo se reparte") as HTMLSelectElement).value).toBe("EQUAL");
    expect((within(row("Ciro")).getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByTestId("split-accountless-hint")).toBeNull();

    // Volver a incluirlo y guardar sin hacer caso del aviso.
    await user.click(within(row("Ciro")).getByRole("checkbox"));
    expect(screen.getByTestId("split-accountless-hint")).toBeTruthy();
    await user.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(writes.find((write) => write.method === "POST")?.body).toMatchObject({
      split: { strategy: "EQUAL", participants: [{ memberId: "m-ana" }, { memberId: "m-bea" }, { memberId: "m-ciro" }] },
    });
  });

  it("RF-GAS-14, RF-GAS-12: «Pesos» reparte en vivo según el peso; «Importes» que no suman dicen cuánto falta o sobra", async () => {
    const user = userEvent.setup();
    const { writes, onSaved } = await openForm();
    await user.type(screen.getByLabelText("Descripción"), "Súper");
    await user.type(amountField(), "30");

    await user.selectOptions(screen.getByLabelText("Cómo se reparte"), "SHARES");
    await user.clear(screen.getByLabelText("Peso de Ana"));
    await user.type(screen.getByLabelText("Peso de Ana"), "2");
    expect([partOf("Ana"), partOf("Bea")]).toEqual([expect.stringMatching(/20,00/), expect.stringMatching(/10,00/)]);

    await user.selectOptions(screen.getByLabelText("Cómo se reparte"), "CUSTOM");
    await user.clear(screen.getByLabelText("Importe de Ana"));
    await user.type(screen.getByLabelText("Importe de Ana"), "12");
    await user.clear(screen.getByLabelText("Importe de Bea"));
    await user.type(screen.getByLabelText("Importe de Bea"), "15");
    expect(screen.getByTestId("split-remaining").textContent).toMatch(/Faltan 3,00\s€/);
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
    await user.clear(screen.getByLabelText("Importe de Bea"));
    await user.type(screen.getByLabelText("Importe de Bea"), "19");
    expect(screen.getByTestId("split-remaining").textContent).toMatch(/Te pasas 1,00\s€/);
    await user.clear(screen.getByLabelText("Importe de Bea"));
    await user.type(screen.getByLabelText("Importe de Bea"), "18");
    expect(screen.queryByTestId("split-remaining")).toBeNull();

    await user.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(writes.find((write) => write.method === "POST")?.body).toMatchObject({
      amountCents: 3000,
      split: { strategy: "CUSTOM", participants: [{ memberId: "m-ana", value: 1200 }, { memberId: "m-bea", value: 1800 }] },
    });
  });

  it("RF-GAS-75 CA2, RF-GAS-24 CA2, RF-GAS-26, RF-GAS-25 CA2, RF-GAS-27: la lectura guardada se enseña sin leer, «Usar estos datos» rellena y abre «Por líneas», asignar y editar líneas mueve partes e importe, y el alta lleva el ticket", async () => {
    const user = userEvent.setup();
    const { writes, onSaved } = await openForm({ storedScan: SCAN });

    const detected = await screen.findByTestId("receipt-detected");
    expect(detected.textContent).toContain("ULTRAMARINOS PACA");
    // Nada se ha tocado todavía (RF-GAS-24: es una propuesta).
    expect(valueOf(screen.getByLabelText("Descripción"))).toBe("");
    await user.click(within(detected).getByTestId("receipt-use"));

    expect(valueOf(screen.getByLabelText("Descripción"))).toBe("ULTRAMARINOS PACA");
    expect(valueOf(amountField())).toBe("14,25");
    expect(valueOf(screen.getByLabelText("Fecha"))).toBe("2026-12-07");
    expect(screen.queryByTestId("category-auto")).not.toBeNull();
    expect(valueOf(screen.getByLabelText("Cómo se reparte"))).toBe("ITEMIZED");
    expect(screen.getAllByTestId("receipt-line")).toHaveLength(3);
    // Todo común entre Ana y Bea, línea a línea: 4,25+3,48−0,60 = 7,13 y 4,25+3,47−0,60 = 7,12.
    expect([partOf("Ana"), partOf("Bea")]).toEqual([expect.stringMatching(/7,13/), expect.stringMatching(/7,12/)]);

    // El vermut, solo para Bea.
    await user.click(screen.getByRole("button", { name: "Asignar la línea 2 a Bea" }));
    expect([partOf("Ana"), partOf("Bea")]).toEqual([expect.stringMatching(/3,65/), expect.stringMatching(/10,60/)]);

    // Corregir el total de una línea: mientras el importe siga a la suma, cambia con ella.
    const total = screen.getByLabelText("Total de la línea 1");
    await user.clear(total);
    await user.type(total, "9,50");
    expect(valueOf(amountField())).toBe("15,25");

    // Si se elige otra categoría, deja de ser «Auto».
    await user.click(screen.getByRole("button", { name: /Otros/ }));
    expect(screen.queryByTestId("category-auto")).toBeNull();

    await user.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const created = writes.find((write) => write.method === "POST" && write.path.endsWith("/expenses/expenses"));
    expect(created?.body).toMatchObject({
      description: "ULTRAMARINOS PACA",
      amountCents: 1525,
      date: "2026-12-07",
      categoryId: "cat-other",
      split: { strategy: "ITEMIZED" },
      receipt: {
        attachmentId: "att-ticket",
        scanId: "scan-bg",
        lines: [
          { description: "ANCHOAS", quantity: "2", totalCents: 950, assigneeMemberIds: [] },
          { description: "VERMUT", totalCents: 695, assigneeMemberIds: ["m-bea"] },
          { description: "DTO SOCIO", totalCents: -120, assigneeMemberIds: [] },
        ],
      },
    });
    // Usar la lectura no la descarta en el servidor.
    expect(writes.some((write) => write.path.endsWith("/dismiss"))).toBe(false);
  });

  it("RF-GAS-75 CA2: «Descartar» la lectura hecha en segundo plano la descarta también en el servidor y no toca el formulario", async () => {
    const user = userEvent.setup();
    const { writes } = await openForm({ storedScan: SCAN });
    await user.click(within(await screen.findByTestId("receipt-detected")).getByTestId("receipt-discard"));
    await waitFor(() => expect(writes.filter((write) => write.path.endsWith(`/receipt-scans/${SCAN.id}/dismiss`))).toHaveLength(1));
    expect(screen.queryByTestId("receipt-detected")).toBeNull();
    expect(valueOf(screen.getByLabelText("Descripción"))).toBe("");
    expect(screen.queryAllByTestId("receipt-line")).toHaveLength(0);
  });

  it("RF-GAS-26 CA7: asignar a mano una línea a alguien pasa el reparto a «Por líneas»; después se puede volver a elegir otra estrategia", async () => {
    const user = userEvent.setup();
    await openForm();
    await user.click(screen.getByRole("button", { name: "+ Línea" }));
    await user.type(screen.getByLabelText("Total de la línea 1"), "10");
    await user.click(screen.getByRole("button", { name: "+ Línea" }));
    await user.type(screen.getByLabelText("Total de la línea 2"), "4");
    expect(valueOf(screen.getByLabelText("Cómo se reparte"))).toBe("EQUAL");
    await user.click(screen.getByRole("button", { name: "Asignar la línea 2 a Bea" }));
    expect(valueOf(screen.getByLabelText("Cómo se reparte"))).toBe("ITEMIZED");
    // Común 10,00 € entre Ana y Bea, y 4,00 € solo de Bea.
    expect(partOf("Ana")).toMatch(/5,00/);
    expect(partOf("Bea")).toMatch(/9,00/);
    // Elegir otra estrategia a mano se respeta: la asignación ya hecha no la cambia.
    fireEvent.change(screen.getByLabelText("Cómo se reparte"), { target: { value: "EQUAL" } });
    expect(valueOf(screen.getByLabelText("Cómo se reparte"))).toBe("EQUAL");
    expect(partOf("Ana")).toMatch(/7,00/);
  });

  it("RF-GAS-26 CA4: quien deja de participar sale de las líneas que tenía asignadas", async () => {
    const user = userEvent.setup();
    await openForm({ storedScan: SCAN });
    await user.click(within(await screen.findByTestId("receipt-detected")).getByTestId("receipt-use"));
    await user.click(screen.getByRole("button", { name: "Asignar la línea 1 a Bea" }));
    expect(screen.getByRole("button", { name: "Asignar la línea 1 a Bea" }).getAttribute("aria-pressed")).toBe("true");
    await user.click(within(row("Bea")).getByRole("checkbox"));
    // Bea ya no participa: ni tiene botón en las líneas ni parte; todo es de Ana.
    expect(screen.queryByRole("button", { name: "Asignar la línea 1 a Bea" })).toBeNull();
    expect(partOf("Ana")).toMatch(/14,25/);
  });

  it("RF-GAS-04 CA5, RF-GAS-17: al editar solo el importe la vista previa reaplica la estrategia guardada, y se envía la versión cargada sin reparto", async () => {
    const user = userEvent.setup();
    const expense = {
      id: "e1",
      description: "Luz",
      amountCents: 1000,
      currency: "EUR",
      date: "2026-12-01",
      categoryId: "cat-other",
      paidByMemberId: "m-ana",
      splitStrategy: "CUSTOM",
      splits: [
        { memberId: "m-ana", amountCents: 250, inputValue: null },
        { memberId: "m-bea", amountCents: 750, inputValue: null },
      ],
      createdAt: "2026-12-01T10:00:00.000Z",
      createdByMemberId: "m-ana",
      notes: null,
      tags: [],
      splitSummary: null,
      updatedAt: "2026-12-02T09:30:00.000Z",
      receiptAttachmentId: null,
      receiptLineCount: 0,
      receiptLines: [],
      receiptScan: null,
      seriesId: null,
      occurrenceDate: null,
      recurrence: null,
      pendingReceiptReview: false,
    } as unknown as Expense;
    const { writes, onSaved } = await openForm({ expense });
    expect([partOf("Ana"), partOf("Bea")]).toEqual([expect.stringMatching(/2,50/), expect.stringMatching(/7,50/)]);

    const amount = amountField();
    await user.clear(amount);
    await user.type(amount, "20");
    // Reescalado proporcional de CUSTOM (anexo A.4): 25 % y 75 %.
    expect([partOf("Ana"), partOf("Bea")]).toEqual([expect.stringMatching(/5,00/), expect.stringMatching(/15,00/)]);

    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const patch = writes.find((write) => write.method === "PATCH");
    expect(patch?.path).toBe(`/api/v1/households/${H}/expenses/expenses/e1`);
    expect(patch?.body).toMatchObject({ amountCents: 2000, expectedUpdatedAt: "2026-12-02T09:30:00.000Z" });
    expect(patch?.body).not.toHaveProperty("split");
    expect(patch?.body).not.toHaveProperty("receipt");
  });

  it("RF-GAS-17 CA4: en «Importes» la vista previa reescala desde lo tecleado, como el servidor: 0,01 → 10,00 vuelve a 3,33 / 6,67", async () => {
    const user = userEvent.setup();
    const expense = {
      id: "e2",
      description: "Pan",
      amountCents: 1,
      currency: "EUR",
      date: "2026-12-01",
      categoryId: "cat-other",
      paidByMemberId: "m-ana",
      splitStrategy: "CUSTOM",
      // Se tecleó 3,33 / 6,67 con 10,00 y después se bajó el importe a 0,01.
      splits: [
        { memberId: "m-ana", amountCents: 0, inputValue: 333 },
        { memberId: "m-bea", amountCents: 1, inputValue: 667 },
      ],
      createdAt: "2026-12-01T10:00:00.000Z",
      createdByMemberId: "m-ana",
      notes: null,
      tags: [],
      splitSummary: null,
      updatedAt: "2026-12-02T09:30:00.000Z",
      receiptAttachmentId: null,
      receiptLineCount: 0,
      receiptLines: [],
      receiptScan: null,
      seriesId: null,
      occurrenceDate: null,
      recurrence: null,
      pendingReceiptReview: false,
    } as unknown as Expense;
    const { writes, onSaved } = await openForm({ expense });
    const amount = amountField();
    await user.clear(amount);
    await user.type(amount, "10");
    expect([partOf("Ana"), partOf("Bea")]).toEqual([expect.stringMatching(/3,33/), expect.stringMatching(/6,67/)]);
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    // Sin reparto: lo reescala el servidor desde lo tecleado guardado.
    expect(writes.find((write) => write.method === "PATCH")?.body).not.toHaveProperty("split");
  });

  it("RF-GAS-01 CA3: una fecha a más de un día en el futuro se señala en el campo y no deja guardar, como en la aplicación", async () => {
    const user = userEvent.setup();
    await openForm();
    await user.type(screen.getByLabelText("Descripción"), "Cena");
    await user.type(amountField(), "10");
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);
    const date = screen.getByLabelText("Fecha");
    fireEvent.change(date, { target: { value: "2999-01-01" } });
    expect(date.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("La fecha no es válida o está a más de un día en el futuro")).toBeTruthy();
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it("RF-GAS-01: sin categorías en el hogar el botón está desactivado y el formulario dice por qué", async () => {
    const user = userEvent.setup();
    await openForm({}, { categories: [] });
    await user.type(screen.getByLabelText("Descripción"), "Cena");
    await user.type(amountField(), "10");
    expect(screen.getByTestId("expense-no-categories").textContent).toMatch(/no tiene categorías/);
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it("RF-GAS-01 CA8 (web): «Datos de la compra» está plegado y lo que se rellena va en el alta", async () => {
    const user = userEvent.setup();
    const { writes, onSaved } = await openForm({ household: { ...household, type: "PERSONAL" } });
    const section = screen.getByTestId("expense-purchase-fields") as HTMLDetailsElement;
    expect(section.open).toBe(false);
    await user.click(within(section).getByText("Datos de la compra"));
    await user.type(within(section).getByLabelText("Comercio"), "Súper Ejemplo");
    await user.type(within(section).getByLabelText("Número de ticket"), "42-1");
    fireEvent.change(within(section).getByLabelText("Hora"), { target: { value: "18:42" } });
    await user.type(screen.getByLabelText("Descripción"), "Compra");
    await user.type(amountField(), "2,10");
    await user.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const created = writes.find((write) => write.method === "POST" && write.path.endsWith("/expenses/expenses"));
    expect(created?.body["purchase"]).toEqual({ merchantName: "Súper Ejemplo", merchantAddress: null, merchantTaxId: null, receiptNumber: "42-1", purchaseTime: "18:42" });
  });

  it("RF-GAS-03: en el hogar personal el alta no envía reparto, igual que la aplicación", async () => {
    const user = userEvent.setup();
    const personal: HouseholdView = { ...household, type: "PERSONAL" };
    const { writes, onSaved } = await openForm({ household: personal });
    expect(screen.queryByTestId("split-editor")).toBeNull();
    await user.type(screen.getByLabelText("Descripción"), "Café");
    await user.type(amountField(), "2,10");
    await user.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const created = writes.find((write) => write.method === "POST" && write.path.endsWith("/expenses/expenses"));
    expect(created?.body).toMatchObject({ description: "Café", amountCents: 210 });
    expect(created?.body).not.toHaveProperty("split");
  });

  it("RF-GAS-51 CA6: un alta recurrente con el reparto sin personalizar se guarda sin lista aunque el reparto por defecto no tenga a nadie (cada ocurrencia se reparte al crearse)", async () => {
    const user = userEvent.setup();
    // Nadie entra en el reparto por defecto: la vista previa no tiene participantes.
    const { writes, onSaved } = await openForm({}, { noDefaultParticipants: true });
    await user.type(screen.getByLabelText("Descripción"), "Alquiler");
    await user.type(amountField(), "600");
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
    await user.selectOptions(screen.getByLabelText("Repetir"), "MONTH");
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);
    await user.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const created = writes.find((write) => write.method === "POST" && write.path.endsWith("/expenses/expenses"));
    expect(created?.body).toMatchObject({ description: "Alquiler", amountCents: 60000, recurrence: { unit: "MONTH" } });
    expect(created?.body).not.toHaveProperty("split");
  });

  it("RF-GAS-25 CA2, RF-GAS-27: con un total impreso distinto de la suma de líneas, el importe propuesto es el impreso y no sigue a las líneas", async () => {
    const user = userEvent.setup();
    // Ticket con 0,75 € de propina que no figura en ninguna línea.
    await openForm({ storedScan: { ...SCAN, totalCents: 1500, mismatchCents: 75 } });
    await user.click(within(await screen.findByTestId("receipt-detected")).getByTestId("receipt-use"));
    expect(valueOf(amountField())).toBe("15,00");
    const total = screen.getByLabelText("Total de la línea 1");
    await user.clear(total);
    await user.type(total, "9,50");
    // El importe se queda en el total impreso: la diferencia la prorratea RF-GAS-27.
    expect(valueOf(amountField())).toBe("15,00");
  });

  it("RF-GAS-04 CA5: una lectura nueva del gasto no borra lo tecleado; tras el 409 «Volver a cargar» monta el formulario con la versión nueva", async () => {
    const user = userEvent.setup();
    let version = 1;
    const current = () => expenseFixture({ description: version === 1 ? "Luz" : "Luz de noviembre", updatedAt: `2026-12-0${version}T09:30:00.000Z` });
    const patches: Array<Record<string, unknown>> = [];
    const server = fakeServer({
      expense: current,
      patch: (body) => {
        patches.push(body);
        return body["expectedUpdatedAt"] === current().updatedAt ? Response.json(current()) : orpcError(409, "EXPENSE_CONFLICT", "Otra persona ha cambiado este gasto mientras lo editabas. Vuelve a cargarlo y repite el cambio");
      },
    });
    await renderWithApp(<ExpenseEditPage household={household} expenseId="e1" onDone={() => undefined} />, { fetch: server.fetch });
    await screen.findByTestId("expense-form");
    const description = screen.getByLabelText("Descripción");
    await user.clear(description);
    await user.type(description, "Luz (mía)");

    // Otra persona cambia el gasto y la web lo vuelve a leer (al recuperar el foco).
    version = 2;
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(server.reads()).toBeGreaterThan(1));
    expect(valueOf(screen.getByLabelText("Descripción"))).toBe("Luz (mía)");

    // Guardar envía la versión con la que se abrió: el servidor responde 409.
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await screen.findByTestId("expense-reload");
    expect(patches[0]).toMatchObject({ description: "Luz (mía)", expectedUpdatedAt: "2026-12-01T09:30:00.000Z" });
    expect(screen.getByTestId("expense-form-error").textContent).toMatch(/Otra persona ha cambiado este gasto/);

    await user.click(screen.getByTestId("expense-reload"));
    await waitFor(() => expect(valueOf(screen.getByLabelText("Descripción"))).toBe("Luz de noviembre"));
    expect(screen.queryByTestId("expense-reload")).toBeNull();
    await user.clear(screen.getByLabelText("Descripción"));
    await user.type(screen.getByLabelText("Descripción"), "Luz (otra vez)");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toMatchObject({ description: "Luz (otra vez)", expectedUpdatedAt: "2026-12-02T09:30:00.000Z" });
  });

  it("RF-NUC-66: «Escanear ticket» abre el alta con el foco en el botón de escanear; sin él, el foco no se mueve", async () => {
    const page = (scan: boolean) => <ExpenseNewPage household={household} scan={scan} onDone={() => undefined} onHousehold={() => undefined} />;
    const view = await renderWithApp(page(true), { fetch: fakeServer().fetch });
    const button = await screen.findByTestId("receipt-scan");
    await waitFor(() => expect(document.activeElement).toBe(button));
    view.unmount();
    await renderWithApp(page(false), { fetch: fakeServer().fetch });
    await screen.findByTestId("receipt-scan");
    expect(document.activeElement).toBe(document.body);
  });

  it("RF-NUC-66 (e): elegir otra vez «Escanear ticket» abre el selector de foto, con el foco en su botón y sin perder lo tecleado", async () => {
    await renderWithApp(<ExpenseNewPage household={household} scan onDone={() => undefined} onHousehold={() => undefined} />, { fetch: fakeServer().fetch });
    const button = await screen.findByTestId("receipt-scan");
    const picker = vi.spyOn(screen.getByTestId<HTMLInputElement>("receipt-camera"), "click");
    const description = screen.getByLabelText<HTMLInputElement>("Descripción");
    await userEvent.type(description, "Cena");
    repeatQuickAction("expenses.scanReceipt");
    // En la propia pulsación: después, el navegador ya no dejaría abrirlo.
    expect(picker).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(description.value).toBe("Cena");
  });

  it("RF-GAS-09: con el hogar «Saldando cuentas» el alta y la edición no pintan el formulario: avisan y solo dejan volver", async () => {
    const user = userEvent.setup();
    const settling: HouseholdView = { ...household, status: "SETTLING" };
    const server = fakeServer({ expense: () => expenseFixture() });
    const onDone = vi.fn();
    const view = await renderWithApp(<ExpenseNewPage household={settling} onDone={onDone} onHousehold={() => undefined} />, { fetch: server.fetch });
    expect((await screen.findByTestId("expense-form-not-writable")).textContent).toContain("En este estado del hogar no se apuntan ni se cambian gastos");
    expect(screen.queryByTestId("expenses-settling-notice")).not.toBeNull();
    expect(screen.queryByTestId("expense-form")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Volver" }));
    expect(onDone).toHaveBeenCalledTimes(1);
    view.unmount();

    await renderWithApp(<ExpenseEditPage household={settling} expenseId="e1" onDone={onDone} />, { fetch: server.fetch });
    await screen.findByTestId("expense-form-not-writable");
    await waitFor(() => expect(server.reads()).toBeGreaterThan(0));
    expect(screen.queryByTestId("expense-form")).toBeNull();
    expect(server.writes).toEqual([]);
  });
});

/** Un gasto guardado de 10 € a partes iguales entre Ana y Bea. */
function expenseFixture(overrides: Partial<Expense> = {}): Expense {
  return {
    id: "e1",
    description: "Luz",
    amountCents: 1000,
    currency: "EUR",
    date: "2026-12-01",
    categoryId: "cat-other",
    paidByMemberId: "m-ana",
    splitStrategy: "EQUAL",
    splits: [
      { memberId: "m-ana", amountCents: 500, inputValue: null },
      { memberId: "m-bea", amountCents: 500, inputValue: null },
    ],
    createdAt: "2026-12-01T10:00:00.000Z",
    createdByMemberId: "m-ana",
    notes: null,
    tags: [],
    splitSummary: null,
    updatedAt: "2026-12-01T09:30:00.000Z",
    receiptAttachmentId: null,
    receiptLineCount: 0,
    receiptLines: [],
    receiptScan: null,
    seriesId: null,
    occurrenceDate: null,
    recurrence: null,
    ...overrides,
  } as unknown as Expense;
}
