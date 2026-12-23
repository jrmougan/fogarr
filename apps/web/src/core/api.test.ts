import { afterEach, describe, expect, it, vi } from "vitest";
import { errorCode, errorStatus, errorText, failureText, onUnauthorized, queryClient, SESSION_PROBE } from "./api";

const fail = (status: number) => async () => {
  throw Object.assign(new Error("fallo"), { status, code: status === 401 ? "UNAUTHORIZED" : "OTRO" });
};

describe("cliente de la API: sesión perdida", () => {
  afterEach(() => {
    queryClient.clear();
    onUnauthorized(() => {});
  });

  it("lee el estado y el código de un error de la API", () => {
    expect(errorStatus({ status: 401 })).toBe(401);
    expect(errorStatus(new TypeError("Failed to fetch"))).toBeNull();
    expect(errorCode({ code: "SETUP_ALREADY_DONE" })).toBe("SETUP_ALREADY_DONE");
    expect(errorCode(null)).toBeNull();
  });

  it("un 401 de cualquier consulta o mutación avisa (vuelta a /login); otros errores no", async () => {
    const handler = vi.fn();
    onUnauthorized(handler);
    await expect(queryClient.fetchQuery({ queryKey: ["a"], queryFn: fail(404), retry: false })).rejects.toThrow();
    await expect(queryClient.fetchQuery({ queryKey: ["b"], queryFn: fail(500), retry: false })).rejects.toThrow();
    expect(handler).not.toHaveBeenCalled();
    await expect(queryClient.fetchQuery({ queryKey: ["c"], queryFn: fail(401) })).rejects.toThrow();
    expect(handler).toHaveBeenCalledTimes(1);
    const mutation = queryClient.getMutationCache().build(queryClient, { mutationFn: fail(401) });
    await expect(mutation.execute(undefined)).rejects.toThrow();
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("el 401 de la comprobación de sesión es «sin sesión», no una sesión perdida", async () => {
    const handler = vi.fn();
    onUnauthorized(handler);
    await expect(queryClient.fetchQuery({ queryKey: ["me"], queryFn: fail(401), meta: { [SESSION_PROBE]: true } })).rejects.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("RNF-NUC-11: qué se dice de un fallo", () => {
  const t = (key: string) => key;

  it("RNF-NUC-11: sin respuesta es «no hay conexión»; un 5xx de fogarr lleva su texto; el de un proxy, uno propio", () => {
    expect(failureText(new TypeError("Failed to fetch"), t)).toBe("core.server.unreachable");
    expect(failureText({ status: 500, code: "INTERNAL_SERVER_ERROR", message: "Ha fallado. Código: abc" }, t)).toBe("Ha fallado. Código: abc");
    const proxy = { status: 502, code: "BAD_GATEWAY", message: "Bad Gateway", data: { status: 502, headers: {}, body: "<html>" } };
    expect(errorText(proxy)).toBeNull();
    expect(failureText(proxy, t)).toBe("core.server.failed");
    expect(failureText({ status: 409, code: "CONFLICT", message: "Ya existe" }, t)).toBe("Ya existe");
  });
});
