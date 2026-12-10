import type { ReactNode } from "react";
import { Text } from "react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { router } from "expo-router";
import { act, fireEvent, renderRouter, screen } from "expo-router/testing-library";
import { ModulesProvider } from "@/core/household";
import { I18nProvider } from "@/core/i18n";
import { moduleMessages } from "@/modules/messages";
import { mobileRegistry } from "@/modules/registry";
import ArchivedListsScreen from "@/modules/lists/screens/archived-lists-screen";
import ListDetailScreen from "@/modules/lists/screens/list-detail-screen";
import ListsHomeScreen from "@/modules/lists/screens/lists-home-screen";
import HouseholdStack, { unstable_settings } from "./household-stack";
import HouseholdTabs from "./household-tabs";

// Fallo del simulador: al PULSAR la pestaña Listas, expo-router navega a la pestaña sin los
// parámetros del segmento padre y la pantalla leía `householdId` = undefined con
// `useLocalSearchParams`, así que pedía `/households/undefined/...`. Las pantallas del hogar lo
// leen ahora de la pila del hogar (`useHouseholdId`). Aquí, la navegación REAL de expo-router
// con las pantallas reales; cada *hook* que hace una petición anota el hogar que recibe.
const requested: string[] = [];
const ask = (what: string, householdId: unknown) => requested.push(`${what}:${String(householdId)}`);

const mockHousehold = {
  id: "hh1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  member: { id: "m1", role: "OWNER", displayName: "Ana" },
  modules: [{ id: "lists", enabled: true, name: "Listas", icon: "ListChecks" }],
  permissions: ["lists.list.read", "lists.list.create", "lists.list.update", "lists.item.create", "lists.item.check"],
};
const mockList = {
  id: "l1",
  type: "SHOPPING",
  name: "Compra",
  icon: null,
  color: null,
  visibility: "HOUSEHOLD",
  sortOrder: 1,
  archivedAt: null,
  itemCount: 0,
  checkedCount: 0,
  description: null,
  ownerMemberId: null,
  createdByMemberId: "m1",
  myPendingCount: 0,
  revision: 1,
  pendingAssigneeIds: [],
  createdAt: "2026-12-10T09:00:00.000Z",
  updatedAt: "2026-12-10T09:00:00.000Z",
};
const mutation = () => ({ mutate: () => undefined, reset: () => undefined, isPending: false, isError: false, error: null });

jest.mock("@fogarr/core/client", () => ({
  useHousehold: (householdId: unknown) => (ask("households.get", householdId), { data: mockHousehold, isPending: false, isError: false, error: null, refetch: () => undefined }),
  useMembers: (householdId: unknown) => (ask("members.list", householdId), { data: { items: [] } }),
  useUnreadNotificationCount: (householdId: unknown) => (ask("notifications.unreadCount", householdId), { data: { count: 0 } }),
}));
jest.mock("@/modules/lists/data/hooks", () => ({
  useListsIndex: (householdId: unknown) => (
    ask("lists.list", householdId), { items: [mockList], online: true, updatedAt: null, query: { isPending: false, isError: false, data: { items: [mockList] }, refetch: () => undefined } }
  ),
  useListView: (householdId: unknown) => (
    ask("lists.get", householdId),
    { snapshot: { list: mockList, items: [], sections: [], revision: 1 }, pendingItemIds: new Set(), failedCount: 0, online: true, updatedAt: null, query: { error: null, isError: false } }
  ),
  useItemWrites: (householdId: unknown) => (ask("lists.items", householdId), {}),
  onListsSent: () => undefined,
}));
jest.mock("@fogarr/module-lists/client/use-lists", () => ({
  useCreateList: mutation,
  useUpdateList: mutation,
  useDeleteList: mutation,
  useArchiveList: mutation,
  useRestoreList: mutation,
  useClearChecked: mutation,
  useResetList: mutation,
}));
jest.mock("./pending-badge", () => ({ PendingBadge: () => null }));

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <ModulesProvider registry={mobileRegistry}>
      <I18nProvider moduleMessages={moduleMessages}>{children}</I18nProvider>
    </ModulesProvider>
  );
}

// La misma forma que `src/app/(app)/h/[householdId]`.
const routes = {
  "h/[householdId]/_layout": { default: HouseholdStack, unstable_settings },
  "h/[householdId]/(tabs)/_layout": HouseholdTabs,
  // El panel real carga sus widgets con `import()`, que jest no admite: aquí basta un texto.
  "h/[householdId]/(tabs)/index": () => <Text>panel</Text>,
  "h/[householdId]/(tabs)/lists/index": ListsHomeScreen,
  "h/[householdId]/lists/[listId]": ListDetailScreen,
  "h/[householdId]/lists/archived": ArchivedListsScreen,
  "h/[householdId]/notifications": () => <Text>bandeja</Text>,
};

beforeEach(() => {
  requested.length = 0;
});

describe("RF-LIS-02 (aplicación): las pantallas de Listas piden siempre el hogar abierto", () => {
  it("pulsar la pestaña Listas desde el panel y abrir el detalle y las archivadas no pide nunca /households/undefined", async () => {
    const view = await renderRouter(routes, { initialUrl: "/h/hh1", wrapper: Wrapper });
    await act(async () => {
      fireEvent.press(screen.getAllByText("Listas").at(-1) as never);
    });
    expect(view.getPathname()).toBe("/h/hh1/lists");
    expect(screen.getByTestId("lists-index")).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId("list-card-l1"));
    });
    expect(view.getPathname()).toBe("/h/hh1/lists/l1");
    expect(screen.getByTestId("list-items")).toBeTruthy();

    await act(async () => {
      router.back();
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("lists-archived"));
    });
    expect(view.getPathname()).toBe("/h/hh1/lists/archived");

    expect(requested.filter((entry) => entry.startsWith("lists.list:"))).not.toHaveLength(0);
    expect(requested.filter((entry) => entry.startsWith("lists.get:"))).not.toHaveLength(0);
    expect(requested.filter((entry) => !entry.endsWith(":hh1"))).toEqual([]);
  });
});
