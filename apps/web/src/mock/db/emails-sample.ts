export interface EmailSampleInput {
  customerName: string;
  customerEmailPrefix: string;
  equipmentType: string;
  branchName: string;
  branchAddress: string;
  terminalNo: string | null;
  serialNo: string;
  referenceNo: string;
  contactName: string;
  contactPhone: string;
  problem: string;
  tower: 'LEFT' | 'RIGHT' | null;
  step: string;
  receivedAt: string;
}

export function buildAlertEmailContent(input: EmailSampleInput): {
  sender: string;
  subject: string;
  body: string;
} {
  const code = input.terminalNo ?? input.serialNo;
  const sender = `${input.customerEmailPrefix}@example.com`;
  const subject = `${input.customerName} KPSC ${input.equipmentType} ${input.branchName} ${code} ${input.problem} ${input.step}`;
  const towerLine = input.tower ? `Tower: ${input.tower}\n` : '';
  const body = [
    'Kính gửi đội dịch vụ VPM,',
    `Thiết bị đang báo sự cố: ${input.problem}.`,
    '--- Thông tin cảnh báo TMS (dữ liệu mẫu) ---',
    `ATM/Terminal ID: ${code}`,
    `Serial No: ${input.serialNo}`,
    `Tên điểm đặt: ${input.branchName}`,
    `Reference number: ${input.referenceNo}`,
    `Step: ${input.step}`,
    `Start Date: ${input.receivedAt}`,
    `Problem: ${input.problem}`,
    `${towerLine}Contact: ${input.contactName} - ${input.contactPhone} - contact@example.com`,
    `Address: ${input.branchAddress}`,
  ].join('\n');

  return { sender, subject, body };
}

export function buildManualQueueEmailContent(input: {
  customerName: string;
  customerEmailPrefix: string;
  branchName: string;
  problem: string;
  reasonNote: string;
}): { sender: string; subject: string; body: string } {
  return {
    sender: `${input.customerEmailPrefix}@example.com`,
    subject: `${input.customerName} KPSC ${input.branchName} ${input.problem}`,
    body: [
      'Kính gửi đội dịch vụ VPM,',
      `Thông báo lỗi thiết bị tại ${input.branchName}: ${input.problem}.`,
      `Ghi chú xử lý mẫu: ${input.reasonNote}.`,
      'Liên hệ trực tiếp chi nhánh: 09xx xxx 215 - branch.support@example.com.',
    ].join('\n'),
  };
}
