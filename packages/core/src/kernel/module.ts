import type { AttachmentRole } from "../lib/attachments";
import type { ZodType } from "zod";
import type { ModuleId } from "./entity-ref";
import type { HouseholdStatus, HouseholdType, MemberRole } from "./roles";

/**
 * Descriptor: la parte COMPARTIDA del contrato de un módulo. Solo datos; lo importan
 * el servidor, la web y la aplicación (02-arquitectura-modular.md, apartado 3.1).
 */
export interface ModuleDescriptor {
  /** = nombre de carpeta = prefijo de tabla = segmento de URL. */
  id: ModuleId;
  /** Clave i18n, p. ej. "vehicles.module.name". */
  nameKey: string;
  descriptionKey: string;
  /** Nombre de icono lucide, p. ej. "Car". */
  icon: string;
  /** Entero; sube al cambiar el contrato público del módulo. */
  version: number;
  /** Activación por defecto al crear un hogar. */
  defaultEnabled: Partial<Record<HouseholdType, boolean>>;
  /** Tipos de hogar en los que puede activarse. */
  allowedHouseholdTypes: HouseholdType[];

  routes: {
    /** Páginas y pantallas en /h/[householdId]<basePath>. */
    basePath: `/${ModuleId}`;
    /** API en /api/v1/households/{householdId}<apiBasePath>. */
    apiBasePath: `/${ModuleId}`;
  };
  navigation: NavEntry[];
  permissions: PermissionDef[];
  entities: EntityDef[];
  /** Eventos que emite: nombre + esquema zod del payload + audit. */
  events: EventDef[];
  /**
   * Tipos de documento propios, además de los del núcleo (02-arquitectura-modular.md, 6.13;
   * RF-NUC-167). Solo valen para documentos de entidades de este módulo.
   */
  documentKinds?: DocumentKindDef[];
  /** Widgets que aporta al panel (solo la declaración). */
  dashboard?: DashboardWidgetDef[];
  /** Acciones que aporta al botón «+» del hogar (RF-NUC-66): pocas, y solo datos. */
  quickActions?: QuickActionDef[];
  /**
   * Ajustes del módulo por hogar (RF-NUC-59). Se cambian en una página del propio módulo, con el
   * permiso que él diga; «Módulos» enlaza a ella.
   */
  settings?: {
    schema: ZodType;
    defaults: unknown;
    /** Página de ajustes, relativa a /h/[householdId], p. ej. "/vehicles/settings". */
    href: string;
    /** Permiso del módulo para cambiarlos. */
    permission: string;
  };
  /**
   * Costes («gasto asociado»). Obligatorio si alguna entidad es `costable`: el permiso del
   * módulo que hace falta para VER los costes imputados a sus entidades (`costs.list`).
   */
  costs?: { readPermission: string };
  offline: {
    /** 05-clientes-y-api.md, apartado 6. */
    level: "cache" | "queue" | "replica";
    /** Ámbito de sincronización si level = "replica" (= id del módulo). */
    scope?: string;
  };
}

export type ClientKind = "web" | "app";

export interface NavEntry {
  /** P. ej. "vehicles.list". */
  id: string;
  labelKey: string;
  icon: string;
  /** Relativo a /h/[householdId], p. ej. "/vehicles". */
  href: string;
  /** primary = barra inferior en móvil y pestaña en la aplicación (máx. 1 por módulo). */
  placement: "primary" | "secondary";
  /** expenses 10, lists 20, pets 30, vehicles 40, maintenance 50. */
  order: number;
  /** Se oculta si el miembro no lo tiene. */
  permission?: string;
  /** Por defecto, los dos. */
  clients?: ClientKind[];
}

export interface PermissionDef {
  /** "<moduleId>.<recurso>.<acción>", p. ej. "vehicles.vehicle.update". */
  key: string;
  labelKey: string;
  /** Rol mínimo por defecto. */
  minRole: MemberRole;
  /** Si true, por debajo de ADMIN solo aplica a recursos creados por el propio miembro. */
  ownOnly?: boolean;
}

/**
 * Un recordatorio que no se da por hecho sin más (RF-NUC-175): «Hecho» abre este formulario, y es el módulo
 * quien cierra el recordatorio al guardar el registro. Completarlo desde el núcleo responde 409
 * `REMINDER_NEEDS_RECORD`. Posponer sigue igual; omitir lo decide `unskippableReminders`.
 */
export interface ReminderFormDef {
  /** `kind` del recordatorio, p. ej. "pets.carePlan". */
  kind: string;
  /** Permiso del módulo para guardar ese registro. Sin él no se ofrece «Hecho». */
  permission: string;
  /** Ruta del formulario, relativa a /h/[householdId], a partir del id de la entidad. */
  href: (entityId: string) => string;
}

export interface EntityDef {
  /** P. ej. "vehicle". */
  type: string;
  labelKey: string;
  icon: string;
  /** Admite adjuntos. */
  attachable: boolean;
  /**
   * No la ve todo el hogar, sino los miembros que diga su módulo (una lista privada): obligatorio si
   * está en `providers.visibility`. Quién ve sus adjuntos se decide entidad a entidad, con su resolutor,
   * y no admite documentos del archivador, que se reparten por el TIPO de su entidad.
   */
  memberScoped?: true;
  /** Admite recordatorios. */
  remindable: boolean;
  /** Puede originar costes («gasto asociado»). */
  costable: boolean;
  /**
   * Papeles con los que esta entidad enlaza la factura o el ticket de su coste. Son los ÚNICOS
   * adjuntos que pasan al gasto enlazado, porque allí los ve quien tenga acceso a Gastos aunque no
   * lo tenga a este módulo. Sin declararlos, no pasa ninguno.
   */
  costReceiptRoles?: readonly AttachmentRole[];
  /**
   * Admite que se le impute un gasto ya creado (RF-NUC-174): permiso del módulo que hace falta para
   * registrar costes en la entidad. Exige `costs.readPermission` y `providers.costTargets`.
   */
  costAllocationPermission?: string;
  /**
   * Permiso del módulo para ver la entidad, sus adjuntos (archivador y descarga), sus documentos
   * y sus recordatorios (02-arquitectura-modular.md, 6.13; RF-NUC-71 y RF-NUC-76 c). Sin él,
   * basta el acceso de lectura al módulo.
   */
  readPermission?: string;
  /**
   * El título de sus recordatorios es un dato delicado (un medicamento, una vacuna): al cerrarlos, la
   * actividad dice solo de qué tipo de entidad era (RNF-MAS-08).
   */
  privateReminderTitles?: boolean;
  /** `false`: sus recordatorios no salen en la búsqueda del hogar. Con `privateReminderTitles` no hace falta decirlo (RF-NUC-120). */
  searchableReminders?: false;
  /** Recordatorios de esta entidad que solo se completan guardando un registro del módulo (RF-NUC-175). */
  reminderForms?: readonly ReminderFormDef[];
  /**
   * `kind` de los recordatorios que no se omiten: lo que recuerdan seguiría pendiente en su ficha sin que
   * nadie volviera a avisar. Omitirlos desde el núcleo responde 409 `REMINDER_NOT_SKIPPABLE` (RF-NUC-175 e).
   */
  unskippableReminders?: readonly string[];
  /** Ruta relativa a /h/[householdId], p. ej. `/vehicles/${id}`. */
  href: (entityId: string) => string;
}

export interface DocumentKindDef {
  /** "<moduleId>.<clave>", p. ej. "vehicles.registration". */
  key: string;
  labelKey: string;
  /** Permiso del módulo que hace falta, además del acceso, para ver estos documentos. */
  permission?: string;
}

export interface EventDef {
  /** "<ownerId>.<entidad>.<verboEnPasado>". */
  name: string;
  schema: ZodType;
  /** Si true, se registra en la actividad del hogar al emitirse. */
  audit: boolean;
}

export interface DashboardWidgetDef {
  /** P. ej. "vehicles.upcoming". */
  id: string;
  order: number;
  size: "small" | "wide";
  permission?: string;
  clients?: ClientKind[];
}

/** Una acción del botón «+» (RF-NUC-66). Quien puede verla lo decide `quickActionsFor`. */
export interface QuickActionDef {
  /** P. ej. "vehicles.newRefuel". */
  id: string;
  labelKey: string;
  icon: string;
  /** Ruta de destino, relativa a /h/[householdId]; admite parámetros («/expenses/new?scan=1»). */
  href: string;
  order: number;
  /** El de lo que se va a hacer: sin él, la acción no se ofrece. */
  permission: string;
  /** Por defecto, los dos. */
  clients?: ClientKind[];
  /** Estados del hogar en los que se ofrece; por defecto, activo y saldando cuentas. Nunca archivado. */
  statuses?: readonly HouseholdStatus[];
  /** Solo si la instancia lo ofrece (`meta.features`). */
  feature?: "ocr";
}

/** `<ownerId>.<entidad>.<verboEnPasado>`: tres segmentos, el primero el propietario. */
export const EVENT_NAME = /^[a-z][a-z0-9]*\.[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*$/;

/** Entradas de navegación visibles para un cliente, ordenadas. */
export function navigationFor(
  descriptors: readonly ModuleDescriptor[],
  client: ClientKind,
  placement?: NavEntry["placement"],
): Array<NavEntry & { moduleId: ModuleId }> {
  return descriptors
    .flatMap((descriptor) =>
      descriptor.navigation.map((entry) => ({ ...entry, moduleId: descriptor.id })),
    )
    .filter((entry) => !entry.clients || entry.clients.includes(client))
    .filter((entry) => !placement || entry.placement === placement)
    .sort((a, b) => a.order - b.order);
}

/**
 * Valida las reglas de un descriptor que no dependen del servidor. Devuelve la lista de
 * problemas (vacía si es válido). La usan los registros de servidor y de la aplicación.
 */
export function validateDescriptor(descriptor: ModuleDescriptor): string[] {
  const problems: string[] = [];
  const prefix = `${descriptor.id}.`;
  const path = `/${descriptor.id}`;
  const insideModule = (href: string) => href === path || href.startsWith(`${path}/`) || href.startsWith(`${path}?`);

  if (descriptor.routes.basePath !== path || descriptor.routes.apiBasePath !== path) {
    problems.push(`${descriptor.id}: routes debe ser "${path}"`);
  }
  if (!Number.isInteger(descriptor.version) || descriptor.version < 1) {
    problems.push(`${descriptor.id}: version debe ser un entero >= 1`);
  }
  for (const key of [descriptor.nameKey, descriptor.descriptionKey]) {
    if (!key.startsWith(prefix)) problems.push(`${descriptor.id}: clave i18n sin prefijo: ${key}`);
  }
  const permissionKeys = new Set<string>();
  for (const permission of descriptor.permissions) {
    if (!permission.key.startsWith(prefix)) {
      problems.push(`${descriptor.id}: permiso sin prefijo del módulo: ${permission.key}`);
    }
    if (permissionKeys.has(permission.key)) {
      problems.push(`${descriptor.id}: permiso repetido: ${permission.key}`);
    }
    permissionKeys.add(permission.key);
  }
  const eventNames = new Set<string>();
  for (const event of descriptor.events) {
    if (!event.name.startsWith(prefix)) {
      problems.push(`${descriptor.id}: evento sin prefijo del módulo: ${event.name}`);
    } else if (!EVENT_NAME.test(event.name)) {
      problems.push(`${descriptor.id}: nombre de evento no válido (<módulo>.<entidad>.<verboEnPasado>): ${event.name}`);
    }
    if (eventNames.has(event.name)) problems.push(`${descriptor.id}: evento repetido: ${event.name}`);
    eventNames.add(event.name);
  }
  const primary = descriptor.navigation.filter((entry) => entry.placement === "primary");
  if (primary.length > 1) problems.push(`${descriptor.id}: más de una entrada "primary"`);
  for (const entry of descriptor.navigation) {
    if (!entry.href.startsWith(path)) {
      problems.push(`${descriptor.id}: href de navegación fuera del módulo: ${entry.href}`);
    }
    if (entry.permission && !permissionKeys.has(entry.permission)) {
      problems.push(`${descriptor.id}: navegación con permiso no declarado: ${entry.permission}`);
    }
  }
  for (const widget of descriptor.dashboard ?? []) {
    if (!widget.id.startsWith(prefix)) {
      problems.push(`${descriptor.id}: widget sin prefijo del módulo: ${widget.id}`);
    }
    if (widget.permission && !permissionKeys.has(widget.permission)) {
      problems.push(`${descriptor.id}: widget con permiso no declarado: ${widget.permission}`);
    }
  }
  const quickActionIds = new Set<string>();
  for (const action of descriptor.quickActions ?? []) {
    if (!action.id.startsWith(prefix)) problems.push(`${descriptor.id}: acción rápida sin prefijo del módulo: ${action.id}`);
    if (quickActionIds.has(action.id)) problems.push(`${descriptor.id}: acción rápida repetida: ${action.id}`);
    quickActionIds.add(action.id);
    if (!action.labelKey.startsWith(prefix)) problems.push(`${descriptor.id}: clave i18n sin prefijo: ${action.labelKey}`);
    if (!insideModule(action.href)) problems.push(`${descriptor.id}: acción rápida fuera del módulo: ${action.href}`);
    if (!permissionKeys.has(action.permission)) problems.push(`${descriptor.id}: acción rápida con permiso no declarado: ${action.permission}`);
    if (action.statuses?.includes("ARCHIVED")) problems.push(`${descriptor.id}: un hogar archivado no ofrece acciones: ${action.id}`);
  }
  if (descriptor.settings) {
    const { href, permission } = descriptor.settings;
    if (!insideModule(href)) problems.push(`${descriptor.id}: página de ajustes fuera del módulo: ${href}`);
    if (!permissionKeys.has(permission)) problems.push(`${descriptor.id}: ajustes con permiso no declarado: ${permission}`);
  }
  const entityTypes = new Set<string>();
  for (const entity of descriptor.entities) {
    if (entityTypes.has(entity.type)) {
      problems.push(`${descriptor.id}: tipo de entidad repetido: ${entity.type}`);
    }
    entityTypes.add(entity.type);
  }
  for (const entity of descriptor.entities) {
    if (entity.readPermission && !permissionKeys.has(entity.readPermission)) {
      problems.push(`${descriptor.id}: readPermission no declarado en ${entity.type}: ${entity.readPermission}`);
    }
  }
  const documentKinds = new Set<string>();
  for (const kind of descriptor.documentKinds ?? []) {
    if (!kind.key.startsWith(prefix) || !/^[a-z][a-z0-9]*\.[a-z][a-zA-Z0-9]*$/.test(kind.key)) {
      problems.push(`${descriptor.id}: tipo de documento no válido (<módulo>.<clave>): ${kind.key}`);
    }
    if (documentKinds.has(kind.key)) problems.push(`${descriptor.id}: tipo de documento repetido: ${kind.key}`);
    documentKinds.add(kind.key);
    if (!kind.labelKey.startsWith(prefix)) problems.push(`${descriptor.id}: clave i18n sin prefijo: ${kind.labelKey}`);
    if (kind.permission && !permissionKeys.has(kind.permission)) {
      problems.push(`${descriptor.id}: tipo de documento con permiso no declarado: ${kind.permission}`);
    }
  }
  if ((descriptor.documentKinds ?? []).length > 0 && !descriptor.entities.some((entity) => entity.attachable)) {
    problems.push(`${descriptor.id}: documentKinds exige alguna entidad attachable`);
  }
  if (descriptor.costs && !permissionKeys.has(descriptor.costs.readPermission)) {
    problems.push(`${descriptor.id}: costs con permiso no declarado: ${descriptor.costs.readPermission}`);
  }
  for (const entity of descriptor.entities) {
    if (entity.costReceiptRoles && !(entity.costable && entity.attachable)) problems.push(`${descriptor.id}: costReceiptRoles en una entidad que no es costable y attachable: ${entity.type}`);
    if (entity.costAllocationPermission === undefined) continue;
    if (!permissionKeys.has(entity.costAllocationPermission)) problems.push(`${descriptor.id}: costAllocationPermission no declarado: ${entity.costAllocationPermission}`);
    if (!descriptor.costs) problems.push(`${descriptor.id}: costAllocationPermission exige costs.readPermission: ${entity.type}`);
  }
  if (!descriptor.costs && descriptor.entities.some((entity) => entity.costable)) {
    problems.push(`${descriptor.id}: una entidad costable exige costs.readPermission`);
  }
  if (descriptor.offline.level === "replica" && descriptor.offline.scope !== descriptor.id) {
    problems.push(`${descriptor.id}: el nivel "replica" exige scope = id del módulo`);
  }
  for (const [type, enabled] of Object.entries(descriptor.defaultEnabled)) {
    if (enabled && !descriptor.allowedHouseholdTypes.includes(type as HouseholdType)) {
      problems.push(`${descriptor.id}: activo por defecto en un tipo de hogar no permitido: ${type}`);
    }
  }
  return problems;
}

/** Valida un conjunto de descriptores: reglas individuales + unicidad entre módulos. */
export function validateDescriptors(descriptors: readonly ModuleDescriptor[]): string[] {
  const problems = descriptors.flatMap(validateDescriptor);
  const ids = new Set<string>();
  const orders = new Map<number, string>();
  for (const descriptor of descriptors) {
    if (ids.has(descriptor.id)) problems.push(`módulo repetido: ${descriptor.id}`);
    ids.add(descriptor.id);
    for (const entry of descriptor.navigation) {
      const previous = orders.get(entry.order);
      if (previous) {
        problems.push(`orden de navegación repetido (${entry.order}): ${previous} y ${entry.id}`);
      }
      orders.set(entry.order, entry.id);
    }
  }
  return problems;
}
