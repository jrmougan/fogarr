import { readFileSync } from "node:fs";
import { Hono } from "hono";
export { internal } from "../household/internal";
export { page } from "../../modules/lists/pages/page";
export { webRegistry } from "../../modules/registry";
export const bad = [readFileSync, Hono];
