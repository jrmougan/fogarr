import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseTextSearch, useUrlText } from "./use-url-text";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("RF-NUC-120 (web): `?q=` de contactos y documentos", () => {
  it("RF-NUC-120: se valida; el enrutador da un número y se queda en texto", () => {
    expect(parseTextSearch(" póliza ")).toBe("póliza");
    expect(parseTextSearch(2026)).toBe("2026");
    expect([parseTextSearch(""), parseTextSearch("  "), parseTextSearch(["a"]), parseTextSearch(undefined)]).toEqual([undefined, undefined, undefined, undefined]);
    expect(parseTextSearch("a".repeat(300))).toHaveLength(100);
  });

  it("RF-NUC-120: escribe en la URL al dejar de teclear, sin perder lo que se teclea mientras llega", () => {
    const onChange = vi.fn();
    const { result, rerender } = renderHook(({ value }) => useUrlText(value, onChange), { initialProps: { value: "" } });
    act(() => result.current[1]("pe"));
    act(() => result.current[1]("per"));
    expect(onChange).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(300));
    expect(onChange.mock.calls).toEqual([["per"]]);
    act(() => result.current[1]("pere"));
    // Llega a la URL lo anterior: no pisa lo tecleado después.
    rerender({ value: "per" });
    expect(result.current[0]).toBe("pere");
    act(() => vi.advanceTimersByTime(300));
    rerender({ value: "pere" });
    expect(result.current[0]).toBe("pere");
  });

  it("RF-NUC-120: si la URL cambia por otra vía («Ver más», atrás), manda la URL", () => {
    const { result, rerender } = renderHook(({ value }) => useUrlText(value, () => undefined), { initialProps: { value: "luna" } });
    expect(result.current[0]).toBe("luna");
    rerender({ value: "taller" });
    expect(result.current[0]).toBe("taller");
    rerender({ value: "" });
    expect(result.current[0]).toBe("");
  });
});
