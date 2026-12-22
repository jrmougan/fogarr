import type { InstanceSettings, InstanceSettingsInput } from "@fogarr/core/contract";
import { getRootDb } from "@/core/db/root";
import { readInstancePolicies, recordAdminEvent, requireInstanceAdmin, writeInstancePolicies, type InstancePolicies } from "@/core/instance";
import { adminConfig, type AdminCall } from "./config";

// `/admin/settings` (docs/spec/01-nucleo.md, RF-NUC-22, RF-NUC-67 y RF-NUC-77).

function withEnvironment(policies: InstancePolicies): InstanceSettings {
  const { env, disabledModules } = adminConfig();
  return {
    ...policies,
    environment: {
      instanceName: env.FOGARR_INSTANCE_NAME,
      registration: env.FOGARR_REGISTRATION,
      maxMembers: env.FOGARR_MAX_MEMBERS,
      maxUploadMb: env.FOGARR_MAX_UPLOAD_MB,
      disabledModules: [...disabledModules],
    },
  };
}

export async function getInstanceSettings(call: AdminCall): Promise<InstanceSettings> {
  await requireInstanceAdmin(call.actor);
  return withEnvironment(await readInstancePolicies());
}

/** Guarda los ajustes completos. Repetir los que ya hay no escribe nada ni deja rastro. */
export async function setInstanceSettings(call: AdminCall, input: InstanceSettingsInput): Promise<InstanceSettings> {
  const byUserId = await requireInstanceAdmin(call.actor);
  const next: InstancePolicies = { householdCreation: input.householdCreation, defaultAttachmentQuotaMb: input.defaultAttachmentQuotaMb };
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      const current = await readInstancePolicies(trx);
      if (current.householdCreation === next.householdCreation && current.defaultAttachmentQuotaMb === next.defaultAttachmentQuotaMb) return;
      await writeInstancePolicies(trx, next, call.now);
      await recordAdminEvent(trx, { kind: "admin.settingsChanged", userId: byUserId, byUserId, ip: call.clientIp, detail: { ...next }, now: call.now });
    });
  return withEnvironment(next);
}
