import { afterEach, describe, expect, it, vi } from "vitest";
import { errorCode, errorStatus, onUnauthorized, queryClient, SESSION_PROBE } from "./api";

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
