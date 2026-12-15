// TẠM: chốt lại khi máy chủ có module SLA M4 (GĐ1 đợt 1.2 Task 7). Không dùng ở apps/api.

export interface SlaLevelItem {
  id: number;
  name: string;
  active: boolean;
  commitments: {
    without_part: {
      tat_hours: number;
    };
    with_part: null;
  };
}
