import { describe, expect, it } from "vitest";
import { forEachConcurrently } from "./concurrency";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

describe("forEachConcurrently (utilidad de pruebas)", () => {
  it("visita cada elemento una vez, con como mucho `limit` llamadas en vuelo", async () => {
    const items = Array.from({ length: 25 }, (_, index) => index);
    const seen: number[] = [];
    let inFlight = 0;
    let peak = 0;
    await forEachConcurrently(items, 4, async (item, index) => {
      expect(index).toBe(item);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await tick();
      seen.push(item);
      inFlight -= 1;
    });
    expect(seen.sort((a, b) => a - b)).toEqual(items);
    expect(peak).toBe(4);
    expect(inFlight).toBe(0);
  });

  it("si una llamada falla, no empieza ninguna más, espera a las que estaban en vuelo y propaga el primer error", async () => {
    const started: number[] = [];
    const finished: number[] = [];
    const run = forEachConcurrently(Array.from({ length: 50 }, (_, index) => index), 3, async (item) => {
      started.push(item);
      await tick();
      if (item === 1) throw new Error("primero");
      if (item === 2) throw new Error("segundo");
      await tick();
      finished.push(item);
    });
    await expect(run).rejects.toThrow("primero");
    // Las tres primeras ya estaban en vuelo; la 0 termina antes de que se rechace la promesa.
    expect(started).toEqual([0, 1, 2]);
    expect(finished).toEqual([0]);
  });

  it("sin elementos no llama a nada y un límite que no es un entero positivo es un error", async () => {
    await forEachConcurrently([], 8, () => Promise.reject(new Error("no debe llamarse")));
    await expect(forEachConcurrently([1], 0, async () => {})).rejects.toThrow(RangeError);
  });
});
