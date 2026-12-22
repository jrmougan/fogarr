import type { InstanceSettings, InstanceSettingsInput } from "@fogarr/core/contract";
import type { AdminCall } from "./config";

export async function getInstanceSettings(_call: AdminCall): Promise<InstanceSettings> {
  throw new Error("pendiente");
}
export async function setInstanceSettings(_call: AdminCall, _input: InstanceSettingsInput): Promise<InstanceSettings> {
  throw new Error("pendiente");
}
