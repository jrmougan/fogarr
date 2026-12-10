import type { ReactNode } from "react";
import { Text } from "react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { router } from "expo-router";
import { act, fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";
import { ModulesProvider } from "@/core/household";
import { I18nProvider } from "@/core/i18n";
import { moduleMessages } from "@/modules/messages";
import { mobileRegistry } from "@/modules/registry";
import HouseholdStack, { unstable_settings } from "./household-stack";
import HouseholdTabs from "./household-tabs";

// El hogar y el contador de la campana, sin red: lo que devuelven los hooks compartidos. El
// estado del hogar se puede cambiar durante la prueba (como cuando llega `households.get`).
const mockHousehold = {
  id: "hh1",
  name: "Casa",
  modules: [{ id: "expenses", enabled: true, name: "Gastos", icon: "Receipt" }],
  permissions: ["expenses.expense.read"],
};
type MockState = { data: typeof mockHousehold | undefined; isPending: boolean };
const mockStore = {
  state: { data: mockHousehold, isPending: false } as MockState,
  listeners: new Set<() => void>(),
  set(state: MockState) {
    this.state = state;
    for (const listener of this.listeners) listener();
  },
};

jest.mock("@fogarr/core/client", () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import("react")>("react");
  return {
    useHousehold: () =>
      useSyncExternalStore(
        (listener: () => void) => {
          mockStore.listeners.add(listener);
          return () => mockStore.listeners.delete(listener);
        },
        () => mockStore.state,
      ),
    useUnreadNotificationCount: () => ({ data: { count: 2 } }),
  };
});

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <ModulesProvider registry={mobileRegistry}>
      <I18nProvider moduleMessages={moduleMessages}>{children}</I18nProvider>
    </ModulesProvider>
  );
}

// La misma forma que `src/app/(app)/h/[householdId]`, con pantallas de prueba.
const routes = {
  "h/[householdId]/_layout": { default: HouseholdStack, unstable_settings },
  "h/[householdId]/(tabs)/_layout": HouseholdTabs,
  "h/[householdId]/(tabs)/index": () => <Text>panel</Text>,
  "h/[householdId]/(tabs)/expenses/index": () => <Text>gastos</Text>,
  "h/[householdId]/(tabs)/lists/index": () => <Text>listas</Text>,
  "h/[householdId]/(tabs)/pets/index": () => <Text>mascotas</Text>,
  "h/[householdId]/(tabs)/vehicles/index": () => <Text>vehículos</Text>,
  "h/[householdId]/(tabs)/maintenance/index": () => <Text>mantenimiento</Text>,
  "h/[householdId]/notifications": () => <Text>bandeja</Text>,
};

beforeEach(() => {
  mockStore.set({ data: mockHousehold, isPending: false });
});

describe("RF-NUC-90 (aplicación): la campana abre la bandeja", () => {
  it("pulsar la campana lleva a /h/{id}/notifications y se queda ahí", async () => {
    const view = await renderRouter(routes, { initialUrl: "/h/hh1", wrapper: Wrapper });
    expect(view.getPathname()).toBe("/h/hh1");
    await act(async () => {
      fireEvent.press(screen.getByTestId("notifications-bell"));
    });
    expect(screen.getByText("bandeja")).toBeTruthy();
    expect(view.getPathname()).toBe("/h/hh1/notifications");
    // Encima de las pestañas, con «Atrás».
    expect(router.canGoBack()).toBe(true);
  });

  it("abrir la bandeja directamente (un aviso tocado) deja las pestañas debajo", async () => {
    const view = await renderRouter(routes, { initialUrl: "/h/hh1/notifications", wrapper: Wrapper });
    await waitFor(() => expect(screen.getByText("bandeja")).toBeTruthy());
    expect(view.getPathname()).toBe("/h/hh1/notifications");
    expect(router.canGoBack()).toBe(true);
  });

  it("abrir la ruta de un módulo mientras se carga el hogar no acaba en «Inicio»", async () => {
    mockStore.set({ data: undefined, isPending: true });
    const view = await renderRouter(routes, { initialUrl: "/h/hh1/expenses", wrapper: Wrapper });
    expect(screen.queryByText("gastos")).toBeNull();
    await act(async () => {
      mockStore.set({ data: mockHousehold, isPending: false });
    });
    expect(screen.getByText("gastos")).toBeTruthy();
    expect(view.getPathname()).toBe("/h/hh1/expenses");
  });
});
