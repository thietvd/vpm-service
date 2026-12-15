export const TICKET_STATUSES = [
  'NEW',
  'ASSIGN',
  'RECEIVING',
  'STARTOFF',
  'ARRIVED',
  'SOLVING',
  'SOLVED',
  'APPROVAL',
  'REJECTED',
  'SUCCESS',
  'DISCARD',
] as const;

export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const SIGNATURE_STAGES = ['BEFORE_SUBMIT', 'AT_APPROVAL', 'BOTH'] as const;

export type SignatureStage = (typeof SIGNATURE_STAGES)[number];

export const TICKET_SOURCES = ['EMAIL', 'MANUAL', 'APP', 'PHONE', 'SCHEDULED', 'IMPORT'] as const;

export type TicketSource = (typeof TICKET_SOURCES)[number];

export const STEP_SOURCES = ['WEB', 'APP', 'SYSTEM'] as const;

export type StepSource = (typeof STEP_SOURCES)[number];

export const TICKET_TYPE = {
  CORRECTIVE: 1,
  PREVENTIVE: 2,
} as const;

export type TicketType = (typeof TICKET_TYPE)[keyof typeof TICKET_TYPE];

export const FAULT_CAUSES = [
  'THF',
  'TSP',
  'TNP',
  'NQP',
  'TFV',
  'OPS',
  'CPH',
  'ARO',
  'TAC',
  'CLI',
  'EPR',
  'OTR',
] as const;

export type FaultCause = (typeof FAULT_CAUSES)[number];

export const FIELD_SOLUTION_STATUSES = ['SUSP', 'SWUP'] as const;

export type FieldSolutionStatus = (typeof FIELD_SOLUTION_STATUSES)[number];
