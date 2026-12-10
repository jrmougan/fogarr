import type { ReactNode } from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { I18nProvider } from "@/core/i18n";
import listsEs from "@fogarr/module-lists/i18n/es.json";
import type { ItemDraft } from "../data/hooks";
import { item } from "../data/fixtures";
import { QuickAdd } from "./quick-add";

jest.mock("../data/hooks", () => ({}));

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider moduleMessages={{ es: [listsEs], gl: [], en: [] }}>{children}</I18nProvider>;

async function setup(items = [item({ id: "a", name: "Leche" })]) {
  const added: ItemDraft[] = [];
  await render(<QuickAdd caps={capabilitiesOf("SHOPPING")} items={items} onAdd={(draft) => added.push(draft)} />, { wrapper });
  return { added, input: screen.getByTestId("quick-add-input") };
}

describe("RF-LIS-07 CA1 y CA2 (aplicación): captura rápida", () => {
  it("al teclear deprisa, ⏎ añade el texto nativo aunque React no haya visto aún la última letra", async () => {
    const { added, input } = await setup([]);
    // React solo ha recibido «2 lech»; el ⏎ llega con el texto completo del campo nativo.
    await fireEvent.changeText(input, "2 lech");
    await fireEvent(input, "submitEditing", { nativeEvent: { text: "2 leche" } });
    // El siguiente elemento empieza en un campo vacío: no se mezcla con el anterior.
    await fireEvent(input, "submitEditing", { nativeEvent: { text: "pan" } });
    await fireEvent(input, "submitEditing", { nativeEvent: { text: "tomates" } });
    expect(added).toEqual([
      { name: "leche", quantity: "2", unit: null },
      { name: "pan", quantity: null, unit: null },
      { name: "tomates", quantity: null, unit: null },
    ]);
  });

  it("RF-LIS-07 CA4: un pendiente con el mismo nombre avisa sin bloquear; «Añadir igualmente» lo añade", async () => {
    const { added, input } = await setup();
    await fireEvent.changeText(input, "leche");
    await fireEvent(input, "submitEditing", { nativeEvent: { text: "leche" } });
    expect(added).toEqual([]);
    await fireEvent.press(screen.getByTestId("quick-add-anyway"));
    expect(added).toEqual([{ name: "leche", quantity: null, unit: null }]);
  });

  it("vacío o solo espacios no añade nada", async () => {
    const { added, input } = await setup([]);
    await fireEvent(input, "submitEditing", { nativeEvent: { text: "   " } });
    expect(added).toEqual([]);
  });
});
