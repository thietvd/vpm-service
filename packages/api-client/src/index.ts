export { ApiRequestError } from './errors.js';
export {
  createHttp,
  type CreateHttpOptions,
  type Http,
  type HttpMethod,
  type QueryValue,
  type RequestOptions,
} from './http.js';
export { changePassword, login, logout } from './endpoints/auth.js';
export { getMe, getPreference, updateMe, upsertPreference } from './endpoints/me.js';
export { listAudit } from './endpoints/audit.js';
export { listStations, listCandidates, listUsers, listCatalog } from './endpoints/org.js';
export { getUser, createUser, updateUser, resetUserPassword } from './endpoints/users.js';
export { listRoles, createRole, updateRole } from './endpoints/roles.js';
export { createStation, updateStation } from './endpoints/stations.js';
export { listTeams, createTeam, updateTeam } from './endpoints/teams.js';
export { getSettings, updateSettings, upsertCatalog } from './endpoints/settings.js';
export {
  listCustomers,
  getCustomer,
  createCustomer,
  updateCustomer,
  listBranches,
  createBranch,
  updateBranch,
  listContacts,
  createContact,
  updateContact,
  getCustomerConfig,
  updateCustomerConfig,
} from './endpoints/customers.js';
export {
  listEquipment,
  lookupEquipment,
  toEquipmentExportQuery,
  type EquipmentExportQuery,
} from './endpoints/equipment.js';
export {
  XLSX_MIME_TYPE,
  IMPORT_KINDS,
  exportEquipment,
  downloadImportTemplate,
  importEquipment,
  importModules,
  importContacts,
  type ImportKind,
  type ImportFileInput,
  type ImportEquipmentInput,
} from './endpoints/excel.js';
export {
  getEquipment,
  getEquipmentModules,
  getEquipmentTickets,
  getEquipmentLog,
  getEquipmentBiosPassword,
  createEquipment,
  updateEquipment,
  updateEquipmentContacts,
} from './endpoints/equipment-detail.js';
export {
  listSlaLevels,
  createSlaLevel,
  updateSlaLevel,
  getSlaConfig,
  updateSlaConfig,
  listCalendars,
  createCalendar,
  updateCalendar,
  updateHolidays,
  type CreateCalendarBody,
  type UpdateCalendarBody,
} from './endpoints/sla.js';
export {
  listTickets,
  listBankTickets,
  listMyTickets,
  getTicket,
  getBankTicket,
  createTicket,
  assignTicket,
  transitionTicket,
  updateTicket,
  addPart,
  deletePart,
  addPhoto,
  deletePhoto,
  signField,
} from './endpoints/tickets.js';
export {
  listApprovals,
  listBankApprovals,
  signBank,
  approveTicket,
  saveReviewComment,
  rejectTicket,
  rejectBankTicket,
} from './endpoints/approvals.js';
export { listEmails, getEmail } from './endpoints/emails.js';
export {
  getEmailHealth,
  getEmailMessage,
  getEmailQueueAlert,
  getEmailSource,
  ignoreEmail,
  listEmailMessages,
  listEmailQueue,
  reprocessEmail,
  updateEmailManual,
} from './endpoints/mailbox.js';
export {
  listEmailReviews,
  getEmailReviewSummary,
  saveEmailReview,
} from './endpoints/email-reviews.js';
export {
  listEmailTemplates,
  getEmailTemplate,
  updateEmailTemplate,
  setEmailTemplateMode,
  reprocessTemplateEmails,
} from './endpoints/email-templates.js';
export { getWidget } from './endpoints/dashboard.js';
export { listTicketReports } from './endpoints/reports.js';

export * from './tam/ticket.js';
export * from './tam/email.js';
export * from './tam/dashboard.js';
export * from './tam/report.js';
