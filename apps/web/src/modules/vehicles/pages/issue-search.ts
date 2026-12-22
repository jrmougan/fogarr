import { parsePlanSearch } from "./service-search";

/** Una intervención nueva: `?plan=`, el que se cumple; `?issue=`, la avería que se repara. */
export function parseServiceRecordNewSearch(raw: Record<string, unknown>): { plan?: string; issue?: string } {
  const issue = raw["issue"];
  return { ...parsePlanSearch(raw), ...(typeof issue === "string" && issue !== "" && issue.length <= 64 ? { issue } : {}) };
}
