import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { formatPlainDate } from "@fogarr/core/lib/dates";
import type { RecurringSeries } from "@fogarr/module-expenses/domain/types";
import type { HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { ExpenseDetailPage } from "./expense-detail-page";
import { RecurringEditPage } from "./recurring-edit-page";
import { RecurringPage } from "./recurring-page";
import { RecurringRecreatePage } from "./recurring-recreate-page";

// Gestión de series (RF-GAS-52) con los hooks, el dominio y los textos de verdad; solo el servidor es de prueba.

const BASE = "/api/v1/households/h1";
const household: HouseholdView = {
  id: "h1", name: "Casa", type: "HOME", status: "ACTIVE", timezone: "Europe/Madrid", icon: null,
  member: { id: "ana", displayName: "Ana", role: "OWNER" }, modules: ["expenses"],
  permissions: ["expenses.expense.create", "expenses.recurring.read", "expenses.recurring.manage"],
};
const person = (id: string, displayName: string, status = "ACTIVE") => ({ id, displayName, avatar: null, color: null, role: "MEMBER", status, hasAccount: true, isSelf: id === "ana", joinedAt: "2026-01-01T00:00:00.000Z", leftAt: null });

const SERIES: RecurringSeries = {
  id: "s1", description: "Alquiler", amountCents: 90_000, currency: "EUR", categoryId: "home", paidByMemberId: "ana", splitStrategy: "CUSTOM", allParticipants: false,
  splits: [{ memberId: "ana", amountCents: 60_000, inputValue: 60_000 }, { memberId: "bea", amountCents: 30_000, inputValue: 30_000 }],
  notes: null, tagIds: [], unit: "MONTH", every: 1, anchorDay: 7, startDate: "2098-01-07", endDate: null, nextRunDate: "2099-01-07", status: "ACTIVE",
  failureCode: null, failedAt: null, createdByMemberId: "ana", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
};

interface Options {
  series?: Partial<RecurringSeries>;
  former?: string[];
  household?: Partial<HouseholdView>;
  /** Respuesta a una escritura; por defecto, 200 con la serie como quede. */
  write?: (path: string, body: Record<string, unknown>) => Response | undefined;
}

const failure = (code: string, message: string) => Response.json({ defined: true, code, status: 409, message }, { status: 409 });

async function show(page: ReactElement, options: Options = {}) {
  const state = { series: { ...SERIES, ...options.series } as RecurringSeries, failReads: false };
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname.replace(BASE, "");
    if (request.method !== "GET") {
      const text = await request.text();
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      writes.push({ path, body });
      const answer = options.write?.(path, body);
      if (answer) return answer;
      if (path.endsWith("/pause")) state.series = { ...state.series, status: "PAUSED" };
      if (path.endsWith("/resume")) state.series = { ...state.series, status: "ACTIVE" };
      return Response.json(state.series);
    }
    if (path === "") return Response.json({ ...household, currency: "EUR", locale: "es", modules: [] });
    if (path === "/members") return Response.json({ items: [person("ana", "Ana"), person("bea", "Bea", options.former?.includes("bea") ? "FORMER" : "ACTIVE")], nextCursor: null });
    if (path === "/expenses/recurring") return Response.json({ items: [state.series], nextCursor: null });
    if (path === "/expenses/recurring/s1") return state.failReads ? new Response(null, { status: 404 }) : Response.json(state.series);
    if (path === "/expenses/categories") return Response.json({ items: [{ id: "home", key: "home", name: "Hogar", emoji: "🏠", hex: "#888888", isSystem: true, position: 0 }] });
    if (path === "/expenses/member-profiles") return Response.json({ items: ["ana", "bea"].map((memberId) => ({ memberId, includeInDefaultSplit: true, defaultShares: 1 })) });
    if (path === "/expenses/settings") return Response.json({ defaultSplitStrategy: "EQUAL", settlementMethods: ["CASH"] });
    if (path === "/expenses/ocr-status") return Response.json({ enabled: false, providers: [] });
    if (path === "/expenses/expenses/e1") {
      const { id: seriesId, unit, every, nextRunDate, status } = state.series;
      return Response.json({
        id: "e1", description: "Alquiler", amountCents: 90_000, currency: "EUR", date: "2026-12-01", categoryId: "home", paidByMemberId: "ana", splitStrategy: "EXCLUSIVE", splits: [{ memberId: "ana", amountCents: 90_000, inputValue: null }],
        createdByMemberId: "ana", notes: null, tags: [], splitSummary: "", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", recurrence: { seriesId, unit, every, nextRunDate, status },
      });
    }
    return Response.json({ items: [], nextCursor: null });
  };
  const router = createRouter({ routeTree: createRootRoute({ component: () => page }), history: createMemoryHistory({ initialEntries: ["/"] }) });
  await renderWithApp(<RouterProvider router={router as never} />, { fetch });
  return { state, writes };
}

const list = () => show.bind(null, <RecurringPage household={household} />);
const row = async () => (await screen.findByTestId("recurring-list")).querySelector("[data-series]") as HTMLElement;
const day = (value: string) => formatPlainDate(value, "es");
const value = (label: string | RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;

describe("lista de series", () => {
  it("RF-GAS-52: dice la próxima fecha y la de fin; «Editar» y «Pausar» a la vista y el resto en «Más opciones»", async () => {
    await list()({ series: { endDate: "2099-12-31" } });
    const item = await row();
    expect(item.textContent).toContain(`Próximo: ${day("2099-01-07")} · Hasta el ${day("2099-12-31")}`);
    expect(within(item).getByRole("link", { name: "Editar «Alquiler»" }).getAttribute("href")).toBe("/h/h1/expenses/recurring/s1/edit");
    const more = within(item).getByTestId("series-more") as HTMLDetailsElement;
    expect(more.open).toBe(false);
    expect(within(more).getByText("Terminar")).toBeDefined();
    expect(within(more).getByText("Terminar y crear otra igual")).toBeDefined();
  });

  it("RF-GAS-52 CA1: pausar pide confirmación y dice que lo de la pausa no se recupera; en pausa no se promete ninguna fecha y reanudar va sin preguntar", async () => {
    const { writes } = await list()();
    const item = await row();
    fireEvent.click(within(item).getByRole("button", { name: "Pausar «Alquiler»" }));
    // jsdom no abre los `<dialog>`: su contenido se busca por el texto.
    const body = await screen.findByText(/no se creará ningún gasto\. Los que tocaran en ese tiempo tampoco se crearán después/);
    expect(writes).toEqual([]);
    fireEvent.click(within(body.closest("dialog") as HTMLElement).getByText("Pausar"));
    await waitFor(() => expect(item.dataset["status"]).toBe("PAUSED"));
    expect(writes.map((write) => write.path)).toEqual(["/expenses/recurring/s1/pause"]);
    expect(item.textContent).not.toContain("Próximo");
    expect(item.textContent).not.toContain(day("2099-01-07"));
    expect(within(item).getByTestId("series-status").textContent).toBe("En pausa: no se crea ningún gasto hasta que la reanudes.");
    expect(screen.getByTestId("recurring-announcement").textContent).toBe("«Alquiler» está en pausa");

    const resume = within(item).getByRole("button", { name: "Reanudar «Alquiler»" });
    resume.focus();
    fireEvent.click(resume);
    await waitFor(() => expect(item.dataset["status"]).toBe("ACTIVE"));
    expect(writes).toHaveLength(2);
    expect(item.textContent).toContain(`Próximo: ${day("2099-01-07")}`);
    expect(screen.getByTestId("recurring-announcement").textContent).toContain("vuelve a estar activa");
    // El foco sigue en el mismo botón, que vuelve a decir «Pausar».
    expect(document.activeElement).toBe(within(item).getByRole("button", { name: "Pausar «Alquiler»" }));
  });

  it("RF-GAS-52 CA1: pausar una serie con gastos sin crear avisa de que tampoco se crearán", async () => {
    await list()({ series: { failureCode: "PAYER_LEFT", nextRunDate: "2020-11-07" } });
    fireEvent.click(within(await row()).getByRole("button", { name: "Pausar «Alquiler»" }));
    expect(await screen.findByText(`Hay gastos sin crear desde el ${day("2020-11-07")}. Si la pausas ahora, tampoco se crearán.`)).toBeDefined();
  });

  it("RF-GAS-52: reanudar una serie cuya fecha de fin ya pasó explica el motivo en su fila", async () => {
    await list()({ series: { status: "PAUSED", endDate: "2099-02-01" }, write: () => failure("SERIES_PAST_END", "La fecha de fin ya ha pasado") });
    const item = await row();
    fireEvent.click(within(item).getByRole("button", { name: "Reanudar «Alquiler»" }));
    expect((await within(item).findByTestId("series-resume-error")).textContent).toBe("La fecha de fin ya ha pasado");
    expect(item.dataset["status"]).toBe("PAUSED");
  });

  it("RF-GAS-52, RF-GAS-51 CA10: una serie atascada manda a «Editar» y no llama «próximo» a lo que ya tocaba", async () => {
    await list()({ series: { failureCode: "PAYER_LEFT", nextRunDate: "2026-11-07" } });
    const item = await row();
    expect(within(item).getByTestId("series-failure").textContent).toContain("Pulsa «Editar»");
    expect(item.textContent).toContain(`Sin crear desde el ${day("2026-11-07")}`);
    expect(item.textContent).not.toContain("Próximo");
  });

  it("RF-GAS-52: desde el detalle de un gasto de una serie viva se puede editar la serie; de una terminada, no", async () => {
    await show(<ExpenseDetailPage household={household} registry={webRegistry} expenseId="e1" onRemoved={() => undefined} />, { series: { status: "PAUSED" } });
    expect((await screen.findByTestId("expense-edit-series")).getAttribute("href")).toBe("/h/h1/expenses/recurring/s1/edit");
  });

  it("RF-GAS-52: el detalle de un gasto de una serie terminada no ofrece editarla", async () => {
    await show(<ExpenseDetailPage household={household} registry={webRegistry} expenseId="e1" onRemoved={() => undefined} />, { series: { status: "ENDED" } });
    await screen.findByTestId("expense-recurrence");
    expect(screen.queryByTestId("expense-edit-series")).toBeNull();
  });
});

describe("series que crea killbill", () => {
  const waiting = { awaitsImport: true, description: "Alquiler trastero" };
  it("RF-GAS-59 CA6: la lista dice que la crea killbill, no ofrece sustituirla y, al pausar o terminar, avisa de que sus gastos siguen llegando", async () => {
    await show(<RecurringPage household={household} />, { series: waiting });
    expect((await screen.findByTestId("series-from-killbill")).textContent).toContain("La crea killbill hasta el cambio definitivo");
    expect(screen.getByText(/Próximo:/)).toBeTruthy();
    expect(screen.queryByText("Terminar y crear otra igual")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pausar «Alquiler trastero»" }));
    const dialog = (await screen.findByText(/La pausa vale desde entonces/)).closest("dialog") as HTMLElement;
    expect(dialog.textContent).toContain("seguirán llegando con cada importación");
    expect(dialog.textContent).not.toContain("no se creará ningún gasto");
    fireEvent.click(within(dialog).getByText("Pausar"));
    await waitFor(() => expect(screen.getByTestId("series-from-killbill").textContent).toContain("En pausa, pero la crea killbill"));
    expect(screen.queryByTestId("series-status")).toBeNull();
  });

  it("RF-GAS-59 CA6: una fecha ya pasada no se anuncia como próxima, ni una terminada dice que la crea killbill", async () => {
    await show(<RecurringPage household={household} />, { series: { ...waiting, nextRunDate: "2026-01-07" } });
    await screen.findByTestId("series-from-killbill");
    expect(screen.queryByText(/Próximo:/)).toBeNull();
    cleanup();
    await show(<RecurringPage household={household} />, { series: { ...waiting, status: "ENDED" } });
    expect(await screen.findByTestId("series-status")).toBeTruthy();
    expect(screen.queryByTestId("series-from-killbill")).toBeNull();
  });

  it("RF-GAS-59 CA6: editarla explica desde cuándo vale lo que se guarda; sustituirla no abre el formulario", async () => {
    await show(<RecurringEditPage household={household} seriesId="s1" onDone={vi.fn()} />, { series: waiting });
    expect((await screen.findByTestId("recurring-edit-intro")).textContent).toContain("los crea killbill, con lo que diga allí");
    expect(screen.queryByTestId("recurring-edit-recreate")).toBeNull();
    cleanup();
    await show(<RecurringRecreatePage household={household} seriesId="s1" onDone={vi.fn()} />, { series: waiting });
    expect((await screen.findByTestId("recurring-recreate-ended")).textContent).toContain("lo crea killbill hasta el cambio definitivo");
  });
});

describe("editar una serie", () => {
  const edit = (onDone = () => undefined as void, view: Partial<HouseholdView> = {}) => <RecurringEditPage household={{ ...household, ...view }} seriesId="s1" onDone={onDone} />;
  const save = () => screen.getByRole("button", { name: "Guardar" }) as HTMLButtonElement;

  it("RF-GAS-52: trae el contenido, la regla y la fecha de fin, sin campo de fecha; envía lo cambiado con la versión abierta", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const { writes } = await show(edit(onDone), { series: { endDate: "2099-06-30" } });
    await screen.findByTestId("expense-form");
    expect(screen.getByTestId("recurring-edit-intro").textContent).toBe(`Los gastos ya creados no cambian. El próximo se creará el ${day("2099-01-07")}.`);
    expect(screen.getByTestId("recurring-edit-recreate").getAttribute("href")).toBe("/h/h1/expenses/recurring/s1/recreate");
    expect(screen.queryByLabelText("Fecha")).toBeNull();
    expect(screen.queryByLabelText("Primera fecha")).toBeNull();
    expect(value("Descripción")).toBe("Alquiler");
    expect(value("Fecha de fin (opcional)")).toBe("2099-06-30");
    expect(screen.getByTestId("series-rule-summary").textContent).toBe("Cada mes.");

    const every = screen.getByLabelText("Se repite cada");
    await user.clear(every);
    expect(save().disabled).toBe(true);
    expect(screen.getByText("Escribe un número entero de 1 a 99")).toBeDefined();
    await user.type(every, "2");
    await user.selectOptions(screen.getByLabelText("Semanas, meses o años"), "WEEK");
    expect(screen.getByTestId("series-rule-summary").textContent).toContain(`Cada 2 semanas. La próxima fecha no se mueve: sigue siendo el ${day("2099-01-07")}`);

    const end = screen.getByLabelText("Fecha de fin (opcional)");
    fireEvent.change(end, { target: { value: "2099-01-06" } });
    expect(save().disabled).toBe(true);
    expect(screen.getByText(/No puede ser anterior a la próxima fecha/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Quitar la fecha de fin" }));
    expect(value("Fecha de fin (opcional)")).toBe("");

    await user.click(save());
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(writes).toEqual([
      {
        path: "/expenses/recurring/s1",
        body: {
          description: "Alquiler", amountCents: 90_000, categoryId: "home", paidByMemberId: "ana", notes: null, tagIds: [], unit: "WEEK", every: 2, endDate: null, expectedUpdatedAt: SERIES.updatedAt,
          split: { strategy: "CUSTOM", participants: [{ memberId: "ana", value: 60_000 }, { memberId: "bea", value: 30_000 }] },
        },
      },
    ]);
  });

  it("RF-GAS-52, RF-GAS-51 CA6: una serie de «todos» sin tocar el reparto se guarda sin lista", async () => {
    const { writes } = await show(edit(), { series: { allParticipants: true, splitStrategy: "EQUAL", splits: [] } });
    await screen.findByTestId("expense-form");
    fireEvent.click(save());
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.body).not.toHaveProperty("split");
  });

  it("RF-GAS-52: una serie en pausa que se repite cada dos años también se puede guardar", async () => {
    const { writes } = await show(edit(), { series: { status: "PAUSED", unit: "YEAR", every: 2, anchorDay: 1, startDate: "2020-03-01", nextRunDate: "2020-03-01" } });
    await screen.findByTestId("expense-form");
    expect(save().disabled).toBe(false);
    fireEvent.click(save());
    await waitFor(() => expect(writes).toHaveLength(1));
  });

  it("RF-GAS-52: si la serie cambió mientras tanto, lo tecleado sigue ahí; si no se puede volver a cargar, también; al cargarla, se guarda con la versión nueva", async () => {
    const user = userEvent.setup();
    let current = SERIES.updatedAt;
    const { state, writes } = await show(edit(), {
      write: (_path, body) => (body["expectedUpdatedAt"] === current ? undefined : failure("SERIES_CONFLICT", "La serie ha cambiado")),
    });
    await screen.findByTestId("expense-form");
    await user.clear(screen.getByLabelText("Descripción"));
    await user.type(screen.getByLabelText("Descripción"), "Alquiler mío");
    current = "2026-12-02T00:00:00.000Z";
    state.series = { ...state.series, description: "Alquiler de Bea", updatedAt: current };
    act(() => void window.dispatchEvent(new Event("visibilitychange")));

    await user.click(save());
    expect((await screen.findByTestId("expense-form-error")).textContent).toBe("La serie ha cambiado");
    expect(screen.getByText(/se perderá lo que has escrito aquí/)).toBeDefined();
    expect(value("Descripción")).toBe("Alquiler mío");

    state.failReads = true;
    await user.click(screen.getByTestId("expense-reload"));
    expect(await screen.findByText(/No se ha podido volver a cargar/)).toBeDefined();
    expect(value("Descripción")).toBe("Alquiler mío");

    state.failReads = false;
    await user.click(screen.getByTestId("expense-reload"));
    await waitFor(() => expect(value("Descripción")).toBe("Alquiler de Bea"));
    expect(screen.queryByTestId("expense-form-error")).toBeNull();
    await user.click(save());
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]?.body).toMatchObject({ description: "Alquiler de Bea", expectedUpdatedAt: current });
  });

  it("RF-GAS-52, RF-GAS-51 CA10: atascada porque quien paga salió del hogar, propone a quien edita y lo quita del reparto, con aviso", async () => {
    await show(edit(), { series: { paidByMemberId: "bea", failureCode: "PAYER_LEFT", nextRunDate: "2026-11-07" }, former: ["bea"] });
    await screen.findByTestId("expense-form");
    expect(value("¿Quién paga?")).toBe("ana");
    expect(screen.getByTestId("recreate-members-note").textContent).toContain("Bea ya no está en el hogar y se ha quitado del reparto");
    expect(screen.getByTestId("recurring-edit-intro").textContent).toContain(`Los que faltan por crear desde el ${day("2026-11-07")} se crearán con lo que guardes aquí`);
  });

  it("RF-GAS-52 CA1: en pausa dice cuándo seguiría si se reanuda hoy o, pasada la fecha de fin, que hay que cambiarla", async () => {
    await show(edit(), { series: { status: "PAUSED", nextRunDate: "2026-01-07", startDate: "2025-01-07", endDate: "2026-02-01" } });
    expect((await screen.findByTestId("recurring-edit-intro")).textContent).toContain("su fecha de fin ya ha pasado");
  });

  it("RF-GAS-52, RF-GAS-09: una serie terminada o un hogar que no admite gastos no pintan el formulario", async () => {
    await show(edit(), { series: { status: "ENDED" } });
    expect((await screen.findByTestId("recurring-edit-ended")).textContent).toContain("no se puede editar");
    expect(screen.queryByTestId("expense-form")).toBeNull();
  });

  it("RF-GAS-09: con el hogar «Saldando cuentas» tampoco se edita una serie", async () => {
    await show(edit(undefined, { status: "SETTLING" }));
    expect(await screen.findByTestId("expense-form-not-writable")).toBeDefined();
    expect(screen.queryByTestId("expense-form")).toBeNull();
  });
});

describe("terminar una serie y crear otra igual", () => {
  const recreate = <RecurringRecreatePage household={household} seriesId="s1" onDone={() => undefined} />;

  it("RF-GAS-51 CA12: dice si la nueva conserva la fecha de fin, según la primera fecha elegida", async () => {
    await show(recreate, { series: { endDate: "2099-06-30" } });
    expect((await screen.findByTestId("recreate-end-date")).textContent).toBe(`La nueva acabará el ${day("2099-06-30")}, como la que termina.`);
    fireEvent.change(screen.getByLabelText("Primera fecha"), { target: { value: "2099-07-07" } });
    expect(screen.getByTestId("recreate-end-date").textContent).toContain("la nueva no tendrá fecha de fin");
  });

  it("RF-GAS-52 CA1: de una en pausa no propone la fecha pasada, tampoco al vaciar el campo; sin fecha de fin no dice nada de ella", async () => {
    await show(recreate, { series: { status: "PAUSED", startDate: "2025-01-07", nextRunDate: "2026-01-07" } });
    await screen.findByTestId("expense-form");
    const proposed = value("Primera fecha");
    expect(proposed > "2026-01-07").toBe(true);
    expect(screen.getByText(/Si eliges una fecha pasada/)).toBeDefined();
    fireEvent.change(screen.getByLabelText("Primera fecha"), { target: { value: "" } });
    expect(value("Primera fecha")).toBe(proposed);
    expect(screen.queryByTestId("recreate-end-date")).toBeNull();
  });
});
