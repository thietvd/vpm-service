/** Cột tiêu đề luôn hiện, không khai ở đây. */
export const EM01_COLUMNS = [
  'received_at',
  'state',
  'reference_no',
  'step',
  'equipment',
  'sender',
] as const;

export const EM02_COLUMNS = [
  'waiting',
  'reason',
  'reference_no',
  'terminal_no',
  'step',
  'equipment',
] as const;
