import { describe, expect, it } from "vitest";
import { listProgress } from "./progress";

describe("listProgress", () => {
  it("cuenta elementos y marcados", () => {
    expect(listProgress([{ isChecked: true }, { isChecked: false }, { isChecked: true }])).toEqual({
      itemCount: 3,
      checkedCount: 2,
      isComplete: false,
    });
  });

  it("una lista vacía no está completa", () => {
    expect(listProgress([])).toEqual({ itemCount: 0, checkedCount: 0, isComplete: false });
  });

  it("está completa cuando todo está marcado", () => {
    expect(listProgress([{ isChecked: true }]).isComplete).toBe(true);
  });
});
