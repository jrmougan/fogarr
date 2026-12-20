# Agenda de contactos y archivador de documentos del hogar

- **Estado:** aplicado (PR #82)

## Por qué

Mascotas, Vehículos y Mantenimiento necesitan contactos (veterinario, taller, fontanero) y
documentos (cartilla, permiso de circulación, garantía) sin tener tablas propias
(`docs/decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md`). Son piezas de la fase 6a: ningún
módulo nuevo empieza antes. Criterio de producto: «el Odoo de los hogares», sin su complejidad.

## RF afectados

- `RF-NUC-165`, `RF-NUC-166`: se implementan en el servidor y la web; la aplicación, pendiente.
- `RF-NUC-75`, `RF-NUC-76`, `RF-NUC-167`: se implementan en el servidor y la web; la aplicación, pendiente.
- `RF-NUC-73`: `<AttachmentGallery>` en la web (la de la aplicación es RF-NUC-173).
- `RF-NUC-71`: la descarga de un adjunto exige además leer su documento o el `readPermission` de su entidad.
- `RF-NUC-134`: `core.json` incluye contactos y documentos; los ficheros de los documentos van en `attachments/`.
- `RF-NUC-164`: se resuelven `core`/`contact` y `core`/`document`.

## Alcance

- **Esquema**: `core/0016_contacts_documents` (tablas `core_contact` y `core_document`, apartado 4.5).
- **Descriptor**: `documentKinds` y `EntityDef.readPermission` (validados por `validateDescriptor`);
  catálogos `contact-kinds.ts` y `document-kinds.ts` en `@fogarr/core/kernel`.
- **Servidor**: `@/core/contacts` (con el puerto `providers.contactUsage`, `assertContact`,
  `getContacts` y la herramienta MCP `core_find_contact`) y `@/core/documents` (con
  `listDocumentsFor`, `listExpiringDocuments`, `archiveDocumentsFor`, `restoreDocumentsFor`,
  `removeDocumentsFor` y el recordatorio `core.document.expiry`).
- **Contrato** (revisión 32): `contacts.*` y `documents.*`; permisos `core.contact.*` y
  `core.document.*`; eventos `core.contact.*` y `core.document.*`.
- **Web**: `/h/{id}/contacts`, `/h/{id}/contacts/{contactId}`, `/h/{id}/documents`,
  `<ContactPicker>`, `<DocumentList>` y `<AttachmentGallery>`; entradas en «Más».

## Fuera de alcance

- La aplicación (pantallas, `<ContactPicker>`, `<DocumentList>`, `<AttachmentGallery>`, PDF): la
  hace el mantenedor; el PR enumera lo que le falta.
- Los módulos Mascotas, Vehículos y Mantenimiento: el punto de extensión se prueba con un módulo
  de mentira en las pruebas.
- La búsqueda global (RF-NUC-120): el servicio no existe; contactos y documentos se añadirán a ella.
- Las rutas HTTP `attachments.link` / `unlink`: los ficheros de un documento se enlazan con `documents.*`.

## Decisiones conservadoras (por confirmar)

1. **El resumen de actividad no nombra el contacto ni el documento** («Se añadió un contacto a la
   agenda»): el enlace de la entrada lo resuelve por su nombre a quien puede verlo. Así ningún dato
   (ni el título de un DNI) queda escrito en `core_activity`.
2. **Un documento con entidad exige además el `readPermission` de esa entidad**, si lo declara,
   no solo el acceso de lectura al módulo: lo que no se ve en la ficha tampoco se ve en el archivador.
3. **La actividad de un documento ya borrado** solo la ve quien podría leer hoy un documento de su
   tipo y entidad de origen (los lleva el evento); si el módulo está inactivo, nadie.
4. **Teléfono**: dígitos, espacios y `+ ( ) . / -`, de 3 a 40; sin normalizar.
5. **Web**: solo `http`/`https` absoluta. Se abre con `rel="noopener noreferrer"`.
6. **Los ficheros de un documento** se enlazan al guardarlo; un fichero quitado al editar se
   desenlaza y, si no le queda ningún enlace, lo recoge la purga a las 24 h (RF-NUC-74).
7. **La valoración y «favorito» son del hogar**, no de cada miembro.
8. **Archivar un contacto en uso** no pide confirmación; borrarlo sí, con el número de usos.
9. **El recordatorio de caducidad no deja el título del documento en la actividad** al
   completarlo u omitirlo: se anota como «caducidad de un documento».
10. **Las entradas de `<AttachmentGallery>`** se llaman `entity` y `attachmentRole` (no `ref` ni
   `role`, reservadas en React y en ARIA); la aplicación debe usar los mismos nombres.

## Tareas

- [x] Esquema, contrato, catálogos y descriptor.
- [x] `@/core/contacts`, puerto `contactUsage` y `core_find_contact`.
- [x] `@/core/documents`, `@/core/document-access`, caducidad y acceso a adjuntos, recordatorios, bandeja y actividad.
- [x] Exportación (`core.json`).
- [x] *Hooks* y web: contactos, archivador, `<ContactPicker>`, `<DocumentList>`, `<AttachmentGallery>`.
- [ ] Aplicación (la hace el mantenedor).

## Verificación

- Pruebas de integración que citan cada RF: permisos por rol y por módulo, tipos con permiso,
  `readPermission`, módulo desactivado, 404 entre hogares, hogar archivado, ediciones
  simultáneas, borrado y referencias, actividad sin datos personales, exportación y MCP.
- `pnpm check`, `pnpm build`, `pnpm test:int` y los e2e de contactos y documentos.
