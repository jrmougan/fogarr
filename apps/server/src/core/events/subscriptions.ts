import type { EventDef } from "@fogarr/core/kernel";
import type { ServerModuleManifest } from "@/core/kernel";
import type { EventSubscriber } from "./bus";

/** Eventos declarados por los descriptores de los módulos del registro. */
export function moduleEvents(manifests: readonly ServerModuleManifest[]): EventDef[] {
  return manifests.flatMap((manifest) => manifest.descriptor.events);
}

/** Suscripciones (`consumes`) de los manifiestos de servidor, con su módulo consumidor. */
export function subscribersOf(manifests: readonly ServerModuleManifest[]): EventSubscriber[] {
  return manifests.flatMap((manifest) =>
    (manifest.consumes ?? []).map((subscription) => ({
      consumer: manifest.descriptor.id,
      event: subscription.event,
      mode: subscription.mode ?? "job",
      handler: subscription.handler,
    })),
  );
}
