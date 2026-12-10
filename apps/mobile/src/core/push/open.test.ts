import { describe, expect, it } from "@jest/globals";
import { householdOfPath, openFromPush, parsePushData, type OpenPushDeps } from "./open";

function deps(reply: { path: string | null } | { status: number } | "network") {
  const navigated: string[] = [];
  const read: string[] = [];
  const asked: string[] = [];
  const value: OpenPushDeps = {
    getNotification: async (householdId, notificationId) => {
      asked.push(`${householdId}/${notificationId}`);
      if (reply === "network") throw new TypeError("Network request failed");
      if ("status" in reply) throw Object.assign(new Error("ORPCError"), { status: reply.status });
      return reply;
    },
    markRead: async (_householdId, notificationId) => void read.push(notificationId),
    navigate: (path) => void navigated.push(path),
  };
  return { value, navigated, read, asked };
}

describe("abrir un aviso push", () => {
  it("RF-NUC-91 (d): solo acepta { notificationId, path } con un id opaco y una ruta /h/<id>/…", () => {
    expect(parsePushData({ notificationId: "n_1", path: "/h/hh1/lists/l1" })).toEqual({ notificationId: "n_1", householdId: "hh1", path: "/h/hh1/lists/l1" });
    for (const bad of [
      null,
      "texto",
      {},
      { notificationId: "n_1" },
      { notificationId: "n 1", path: "/h/hh1" },
      { notificationId: "n_1", path: "https://malo.example/h/hh1" },
      { notificationId: "n_1", path: "//malo.example/h/hh1" },
      { notificationId: "n_1", path: "/h/hh1/../../account" },
      { notificationId: "n_1", path: "/h/hh1/lists?x=1" },
      { notificationId: "n_1", path: "/account" },
      { notificationId: "n_1", path: "fogarr://pair?code=X" },
      { notificationId: "n_1", path: 42 },
    ]) {
      expect(parsePushData(bad)).toBeNull();
    }
    expect(householdOfPath("/h/abc/notifications")).toBe("abc");
    expect(householdOfPath("/h/")).toBeNull();
  });

  it("RF-NUC-91 (d): con datos válidos pide la notificación real, la marca leída y abre SU ruta actual", async () => {
    const d = deps({ path: "/h/hh1/lists/l2" });
    expect(await openFromPush({ notificationId: "n_1", path: "/h/hh1/lists/l1" }, d.value)).toBe("opened");
    expect(d.asked).toEqual(["hh1/n_1"]);
    expect(d.read).toEqual(["n_1"]);
    expect(d.navigated).toEqual(["/h/hh1/lists/l2"]);
  });

  it("RF-NUC-91 (d): si la notificación no lleva a ninguna entidad, o su ruta es de otro hogar, abre la bandeja", async () => {
    for (const path of [null, "/h/otro/lists/l1", "https://malo.example"]) {
      const d = deps({ path });
      await openFromPush({ notificationId: "n_1", path: "/h/hh1/lists/l1" }, d.value);
      expect(d.navigated).toEqual(["/h/hh1/notifications"]);
    }
  });

  it("RF-NUC-91 (d): si ya no existe o no se puede ver (404), abre la bandeja; sin red, la ruta del aviso", async () => {
    const gone = deps({ status: 404 });
    expect(await openFromPush({ notificationId: "n_1", path: "/h/hh1/lists/l1" }, gone.value)).toBe("inbox");
    expect(gone.navigated).toEqual(["/h/hh1/notifications"]);
    expect(gone.read).toEqual([]);
    const offline = deps("network");
    expect(await openFromPush({ notificationId: "n_1", path: "/h/hh1/lists/l1" }, offline.value)).toBe("fallback");
    expect(offline.navigated).toEqual(["/h/hh1/lists/l1"]);
  });

  it("RF-NUC-91 (d): con una ruta no válida (o el aviso de prueba, sin datos) no pregunta ni navega", async () => {
    for (const data of [{}, { notificationId: "n_1", path: "https://malo.example/h/hh1" }, { notificationId: "../x", path: "/h/hh1" }]) {
      const d = deps({ path: "/h/hh1" });
      expect(await openFromPush(data, d.value)).toBe("ignored");
      expect(d.asked).toEqual([]);
      expect(d.navigated).toEqual([]);
    }
  });
});
