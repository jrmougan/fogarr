import { act } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useReceiptReview, type ReceiptReview } from "@fogarr/module-expenses/client/use-receipt";
import { useSplitEditor, type SplitEditor } from "@fogarr/module-expenses/client/use-split-editor";
import type { SplitDraft } from "@fogarr/module-expenses/domain/split-draft";
import { renderWithApp } from "@/testing/render";

// `useSplitEditor` conectado a `useReceiptReview` como en los formularios de la web y de la
// aplicación: quien deja de participar sale de las líneas del ticket (RF-GAS-26 CA4). Se pinta
// con los proveedores reales y un cliente de la API simulado que anota cualquier petición:
// el editor de reparto no debe hacer ninguna.

const ORDER = ["a", "b", "c"];
const STORED_LINES = [
  { description: "Pan", quantity: "1", unitPriceCents: 1774, totalCents: 1774, assigneeMemberIds: [] },
  { description: "Vino", quantity: "1", unitPriceCents: 718, totalCents: 718, assigneeMemberIds: ["b"] },
  { description: "Queso", quantity: "1", unitPriceCents: 500, totalCents: 500, assigneeMemberIds: ["b", "c"] },
];

interface Hooks {
  editor: SplitEditor;
  review: ReceiptReview;
}

async function mount(initial: SplitDraft, amountCents = 2992) {
  const current: { hooks: Hooks | null } = { hooks: null };
  const requests: string[] = [];
  function Harness() {
    const review = useReceiptReview(STORED_LINES);
    const editor = useSplitEditor(initial, amountCents, ORDER, [], review.summary.itemized, { onParticipantsChange: review.keepParticipants });
    current.hooks = { editor, review };
    return null;
  }
  await renderWithApp(<Harness />, {
    fetch: (request) => {
      requests.push(new URL(request.url).pathname);
      return new Response(null, { status: 503 });
    },
  });
  const hooks = () => {
    if (!current.hooks) throw new Error("sin montar");
    return current.hooks;
  };
  return { hooks, requests };
}

const assigneesOf = (review: ReceiptReview) => review.lines.map((line) => line.assignees);

describe("useSplitEditor con el desglose del ticket", () => {
  it("RF-GAS-26 CA4: desmarcar a un participante lo quita de las líneas y la vista previa sigue siendo válida", async () => {
    const { hooks, requests } = await mount({ strategy: "ITEMIZED", participants: ["a", "b", "c"], values: {} });
    expect(hooks().editor.preview.error).toBeNull();
    expect(hooks().review.dirty).toBe(false);

    act(() => hooks().editor.toggle("c", false));
    expect(hooks().editor.draft.participants).toEqual(["a", "b"]);
    expect(assigneesOf(hooks().review)).toEqual([[], ["b"], ["b"]]);
    // Las líneas cambian: hay que enviarlas al guardar.
    expect(hooks().review.dirty).toBe(true);
    expect(hooks().editor.preview.error).toBeNull();
    expect(hooks().editor.preview.parts?.map((part) => part.amountCents)).toEqual([887, 2105]);
    expect(requests).toEqual([]);
  });

  it("RF-GAS-26 CA4: pasar a «Solo uno» deja en las líneas solo a quien queda; nunca se envía un asignado inválido", async () => {
    const { hooks } = await mount({ strategy: "EQUAL", participants: ["a", "b", "c"], values: {} });
    act(() => hooks().editor.setStrategy("EXCLUSIVE"));
    expect(hooks().editor.draft).toMatchObject({ strategy: "EXCLUSIVE", participants: ["a"] });
    expect(assigneesOf(hooks().review)).toEqual([[], [], []]);
    expect(hooks().editor.preview.error).toBeNull();
    expect(hooks().editor.preview.parts).toEqual([{ memberId: "a", amountCents: 2992, inputValue: null }]);

    // En «Solo uno», elegir a otro sustituye al anterior: las líneas ya no tienen a nadie que quitar.
    act(() => hooks().editor.toggle("b", true));
    expect(hooks().editor.draft.participants).toEqual(["b"]);
    expect(hooks().editor.preview.error).toBeNull();
  });

  it("RF-GAS-26 CA4: dos cambios en el mismo manejador purgan con los participantes del último", async () => {
    const { hooks } = await mount({ strategy: "EQUAL", participants: ["a", "b", "c"], values: {} });
    act(() => {
      hooks().editor.toggle("b", false);
      hooks().editor.setStrategy("SHARES");
    });
    expect(hooks().editor.draft).toMatchObject({ strategy: "SHARES", participants: ["a", "c"] });
    expect(assigneesOf(hooks().review)).toEqual([[], [], ["c"]]);
  });

  it("RF-GAS-18 CA4: «por pesos entre los adultos» y «quitar» sacan al miembro sin cuenta también de las líneas", async () => {
    // «c» hace de miembro sin cuenta con una línea compartida con «b».
    const { hooks } = await mount({ strategy: "ITEMIZED", participants: ["a", "b", "c"], values: {} });
    act(() => hooks().editor.exclude(["c"]));
    expect(hooks().editor.draft).toMatchObject({ strategy: "ITEMIZED", participants: ["a", "b"] });
    expect(assigneesOf(hooks().review)).toEqual([[], ["b"], ["b"]]);
    expect(hooks().editor.preview.error).toBeNull();

    const second = await mount({ strategy: "EQUAL", participants: ["a", "b", "c"], values: {} });
    act(() => second.hooks().editor.shareAmong(["a", "b"]));
    expect(second.hooks().editor.draft).toEqual({ strategy: "SHARES", participants: ["a", "b"], values: { a: "1", b: "1" } });
    expect(assigneesOf(second.hooks().review)).toEqual([[], ["b"], ["b"]]);
    expect(second.hooks().editor.preview.parts?.map((part) => part.amountCents)).toEqual([1496, 1496]);
    expect(second.requests).toEqual([]);
  });

  it("RF-GAS-26 CA4: cambiar solo un valor tecleado no toca las líneas", async () => {
    const { hooks } = await mount({ strategy: "CUSTOM", participants: ["a", "b", "c"], values: {} });
    act(() => hooks().editor.setValue("a", "29,92"));
    expect(hooks().review.dirty).toBe(false);
    expect(assigneesOf(hooks().review)).toEqual([[], ["b"], ["b", "c"]]);
    expect(hooks().editor.preview.error).toBeNull();
  });

  it("RF-GAS-26 CA4: sin conectar la purga, la vista previa avisa con el mismo código que daría el servidor", async () => {
    const current: { editor: SplitEditor | null } = { editor: null };
    function Bare() {
      const review = useReceiptReview(STORED_LINES);
      current.editor = useSplitEditor({ strategy: "EQUAL", participants: ["a", "b", "c"], values: {} }, 2992, ORDER, [], review.summary.itemized);
      return null;
    }
    await renderWithApp(<Bare />);
    act(() => current.editor?.toggle("b", false));
    expect(current.editor?.preview.error).toBe("RECEIPT_ASSIGNEE_INVALID");
  });
});
