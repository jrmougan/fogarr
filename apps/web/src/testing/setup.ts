import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Vitest no expone `afterEach` global: Testing Library no puede desmontar sola.
afterEach(() => cleanup());
