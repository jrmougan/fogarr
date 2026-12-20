// API pública de `@/core/contacts` (docs/arquitectura/02-arquitectura-modular.md, 6.12;
// docs/spec/01-nucleo.md, RF-NUC-165 y RF-NUC-166).
export { configureContacts, contactsConfig, type ContactsConfig } from "./config";
export {
  assertContact,
  contactUsages,
  createContact,
  getContact,
  getContacts,
  listContacts,
  removeContact,
  resolveContacts,
  updateContact,
  type ContactSummary,
} from "./contacts.service";
export { contactTools } from "./mcp-tools";
export { configureContactUsageResolver, type ContactUsageResolver } from "./resolve";
