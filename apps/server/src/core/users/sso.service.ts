import type { SsoUnlinkInput, SsoUnlinkOutput } from "@fogarr/core/contract";
import type { Locale } from "@fogarr/core/i18n";
import type { ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";
import type { ProvisionSsoAccount } from "@/core/auth";
import type { Actor } from "@/core/kernel";

export interface SsoProvisionOptions {
  descriptors: readonly ModuleDescriptor[];
  disabledModules: readonly ModuleId[];
  /** Nombre del hogar personal, ya traducido («Personal»). */
  personalHouseholdName: string;
  defaults: { timezone: string; currency: string; locale: Locale };
  now(): Date;
}

export function createSsoProvisioner(_options: SsoProvisionOptions): ProvisionSsoAccount {
  return async () => null;
}

export interface UnlinkSsoOptions {
  verifyPassword(hash: string, password: string): Promise<boolean>;
  clientIp: string | null;
  now: Date;
}

export async function unlinkSso(_actor: Actor, _input: SsoUnlinkInput, _options: UnlinkSsoOptions): Promise<SsoUnlinkOutput> {
  throw new Error("sin implementar");
}
