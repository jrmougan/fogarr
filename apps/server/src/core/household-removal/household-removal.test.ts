import { describe, expect, it, vi } from "vitest";
import { retryOnDeadlock } from "./retry";

const deadlock = () => Object.assign(new Error("deadlock detected"), { code: "40P01" });

describe("borrar un hogar", () => {
  it("RF-NUC-28 (interbloqueo): repite unas pocas veces y solo por eso", async () => {
    const twice = vi.fn().mockRejectedValueOnce(deadlock()).mockRejectedValueOnce(deadlock()).mockResolvedValue("hecho");
    await expect(retryOnDeadlock(twice)).resolves.toBe("hecho");
    const always = vi.fn().mockRejectedValue(deadlock());
    await expect(retryOnDeadlock(always)).rejects.toMatchObject({ code: "40P01" });
    expect(always).toHaveBeenCalledTimes(4);
    const other = vi.fn().mockRejectedValue(new Error("otra cosa"));
    await expect(retryOnDeadlock(other)).rejects.toThrow("otra cosa");
    expect(other).toHaveBeenCalledTimes(1);
  });
});
