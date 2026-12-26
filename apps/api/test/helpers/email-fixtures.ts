/**
 * Made-up mail and contact data. It lives here and not next to the assertions: when one fails, Vitest
 * prints the two lines above and below it.
 */
export const TERMINAL = '00900001';
export const SECOND_TERMINAL = '00900002';
export const RENAMED_TERMINAL = '00900009';

export const PROBLEM = 'Card reader error';
export const OTHER_PROBLEM = 'Printer error';
export const MAIL_ADDRESS = '1 Test Street';
export const SHARED_MESSAGE_ID = '<gm-copy@example.invalid>';

/** Lines of the `Contact` cell. */
export const CONTACT_LINES = {
  person: ['Mail Person - 0900000001 - '],
  none: ['N/A', 'N/A - N/A - N/A'],
  quoted: ["''  Mail Person  - 0900000001 - "],
  unnamed: ["' - 0900000001 - "],
};
export const MAIL_CONTACT = { source: 'EMAIL', name: 'Mail Person', phone: '0900000001' };
export const UNNAMED_CONTACT = { ...MAIL_CONTACT, name: '' };

/** Rows of `contact`. A person without a number has `N/A`, because `mobile_phone` is required. */
export const PEOPLE = {
  withoutPhone: { name: 'First Person', mobile_phone: 'N/A' },
  officeOnly: { name: 'Second Person', mobile_phone: 'N/A', office_phone: '0900 000 002' },
  mobile: { name: 'Third Person', mobile_phone: '0900000003' },
  officeAndHome: {
    name: 'Fourth Person',
    mobile_phone: 'N/A',
    office_phone: '0900000004',
    home_phone: '0900000005',
  },
  quoted: { name: " ' Fifth Person ", mobile_phone: '0900000006' },
};
export const DIRECTORY_CONTACTS = {
  officeOnly: { source: 'DANH_BA', name: 'Second Person', phone: '0900000002' },
  officeAndHome: { source: 'DANH_BA', name: 'Fourth Person', phone: '0900000004' },
  quoted: { source: 'DANH_BA', name: 'Fifth Person', phone: '0900000006' },
};

/** Text that `jsonb` rejects, and the same text as it must be stored. */
const odd = (text: string) => `${text}\0\ud800`;
const clean = (text: string) => `${text}\ufffd`;
const oddText = (write: (text: string) => string) => ({
  address: write('address'),
  problem: write('line'),
  name: write('name'),
  cell: write('cell'),
});
export const ODD_TEXT = oddText(odd);
export const CLEAN_TEXT = oddText(clean);
