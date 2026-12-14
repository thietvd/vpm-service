export { ApiRequestError } from './errors.js';
export {
  createHttp,
  type CreateHttpOptions,
  type Http,
  type HttpMethod,
  type QueryValue,
  type RequestOptions,
} from './http.js';
export { login, logout } from './endpoints/auth.js';
export { getMe } from './endpoints/me.js';
export { listStations, listCandidates, listUsers, listCatalog } from './endpoints/org.js';
export { listCustomers, listBranches } from './endpoints/customers.js';
export { listEquipment } from './endpoints/equipment.js';
export { listSlaLevels } from './endpoints/sla.js';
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
export { getWidget } from './endpoints/dashboard.js';
export { listTicketReports } from './endpoints/reports.js';

export * from './tam/customer.js';
export * from './tam/equipment.js';
export * from './tam/sla.js';
export * from './tam/ticket.js';
export * from './tam/email.js';
export * from './tam/dashboard.js';
export * from './tam/report.js';
