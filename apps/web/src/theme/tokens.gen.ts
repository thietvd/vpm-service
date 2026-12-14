// Tệp sinh tự động, không sửa tay. Chạy: pnpm --filter @vpm/web gen-theme

export const tokens = {
  colors: {
    primary: '#2563eb',
    'primary-strong': '#1d4ed8',
    'primary-soft': '#eef3ff',
    'on-primary': '#ffffff',
    background: '#f6f7f9',
    surface: '#ffffff',
    text: '#111827',
    muted: '#5f6b7a',
    border: '#e4e7ec',
    logo: '#e8232a',
    danger: '#c62828',
    'danger-soft': '#fdecec',
    warning: '#6b4e00',
    'warning-soft': '#fff4d6',
    success: '#166534',
    'success-soft': '#e7f6ec',
    info: '#1e40af',
    'info-soft': '#e8efff',
    'overtime-text': '#991b1b',
    'overtime-soft': '#fee2e2',
    'status-new-text': '#075985',
    'status-new-bg': '#e0f2fe',
    'status-assign-text': '#3730a3',
    'status-assign-bg': '#e0e7ff',
    'status-receiving-text': '#115e59',
    'status-receiving-bg': '#ccfbf1',
    'status-startoff-text': '#5b21b6',
    'status-startoff-bg': '#ede9fe',
    'status-arrived-text': '#155e75',
    'status-arrived-bg': '#cffafe',
    'status-solving-text': '#9a3412',
    'status-solving-bg': '#ffedd5',
    'status-solved-text': '#86198f',
    'status-solved-bg': '#fae8ff',
    'status-approval-text': '#92400e',
    'status-approval-bg': '#fef3c7',
    'status-rejected-text': '#9f1239',
    'status-rejected-bg': '#ffe4e6',
    'status-success-text': '#166534',
    'status-success-bg': '#dcfce7',
    'status-discard-text': '#4b5563',
    'status-discard-bg': '#f3f4f6',
    'chart-1': '#257de0',
    'chart-2': '#f47230',
    'chart-3': '#00b894',
    'chart-4': '#f2a600',
    'chart-5': '#ee7fac',
    'chart-6': '#008a17',
  },
  typography: {
    'headline-lg': {
      fontFamily:
        "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
      fontSize: '24px',
      fontWeight: 700,
      lineHeight: 1.3,
      letterSpacing: '-0.01em',
    },
    'headline-md': {
      fontFamily:
        "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
      fontSize: '20px',
      fontWeight: 700,
      lineHeight: 1.3,
    },
    'title-md': {
      fontFamily:
        "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
      fontSize: '16px',
      fontWeight: 600,
      lineHeight: 1.4,
    },
    'body-lg': {
      fontFamily:
        "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
      fontSize: '16px',
      fontWeight: 400,
      lineHeight: 1.5,
    },
    'body-md': {
      fontFamily:
        "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
      fontSize: '14px',
      fontWeight: 400,
      lineHeight: 1.5,
    },
    'body-sm': {
      fontFamily:
        "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
      fontSize: '13px',
      fontWeight: 400,
      lineHeight: 1.45,
    },
    'label-md': {
      fontFamily:
        "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
      fontSize: '14px',
      fontWeight: 600,
      lineHeight: 1.3,
    },
    'label-sm': {
      fontFamily:
        "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
      fontSize: '12px',
      fontWeight: 600,
      lineHeight: 1.3,
    },
    'data-md': {
      fontFamily:
        "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
      fontSize: '14px',
      fontWeight: 500,
      lineHeight: 1.4,
      fontFeature: "'tnum' 1",
    },
    'data-xl': {
      fontFamily:
        "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
      fontSize: '32px',
      fontWeight: 700,
      lineHeight: 1.1,
      fontFeature: "'tnum' 1",
    },
    'code-sm': {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: '13px',
      fontWeight: 500,
      lineHeight: 1.4,
    },
  },
  rounded: {
    sm: '6px',
    md: '10px',
    lg: '14px',
    full: '9999px',
  },
  spacing: {
    xs: '4px',
    sm: '8px',
    md: '12px',
    lg: '16px',
    xl: '24px',
    '2xl': '32px',
    'touch-target': '48px',
    'ktv-column': '720px',
  },
  motion: {
    fast: {
      duration: '150ms',
      delay: '0ms',
      timingFunction: 'ease',
    },
    standard: {
      duration: '200ms',
      delay: '0ms',
      timingFunction: 'ease-out',
    },
  },
  components: {
    page: {
      backgroundColor: '#f6f7f9',
      textColor: '#111827',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '14px',
        fontWeight: 400,
        lineHeight: 1.5,
      },
    },
    'page-ktv': {
      backgroundColor: '#f6f7f9',
      textColor: '#111827',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '16px',
        fontWeight: 400,
        lineHeight: 1.5,
      },
    },
    header: {
      backgroundColor: '#ffffff',
      textColor: '#111827',
      height: '56px',
    },
    logo: {
      textColor: '#e8232a',
      height: '32px',
    },
    'nav-item': {
      backgroundColor: '#ffffff',
      textColor: '#111827',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '14px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '10px',
      height: '40px',
    },
    'nav-item-active': {
      backgroundColor: '#eef3ff',
      textColor: '#1d4ed8',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '14px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '10px',
      height: '40px',
    },
    'bottom-nav-ktv': {
      backgroundColor: '#ffffff',
      textColor: '#5f6b7a',
      height: '64px',
    },
    card: {
      backgroundColor: '#ffffff',
      textColor: '#111827',
      rounded: '14px',
      padding: '16px',
    },
    divider: {
      backgroundColor: '#e4e7ec',
      height: '1px',
    },
    'text-muted': {
      backgroundColor: '#ffffff',
      textColor: '#5f6b7a',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '13px',
        fontWeight: 400,
        lineHeight: 1.45,
      },
    },
    'text-danger': {
      backgroundColor: '#ffffff',
      textColor: '#c62828',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '13px',
        fontWeight: 400,
        lineHeight: 1.45,
      },
    },
    'button-primary': {
      backgroundColor: '#2563eb',
      textColor: '#ffffff',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '14px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '10px',
      height: '40px',
      padding: '16px',
    },
    'button-primary-hover': {
      backgroundColor: '#1d4ed8',
      textColor: '#ffffff',
    },
    'button-secondary': {
      backgroundColor: '#ffffff',
      textColor: '#1d4ed8',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '14px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '10px',
      height: '40px',
      padding: '16px',
    },
    'button-secondary-hover': {
      backgroundColor: '#eef3ff',
      textColor: '#1d4ed8',
    },
    'button-danger': {
      backgroundColor: '#ffffff',
      textColor: '#c62828',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '14px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '10px',
      height: '40px',
      padding: '16px',
    },
    'button-danger-hover': {
      backgroundColor: '#fdecec',
      textColor: '#c62828',
    },
    'button-ktv-primary': {
      backgroundColor: '#2563eb',
      textColor: '#ffffff',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '16px',
        fontWeight: 600,
        lineHeight: 1.4,
      },
      rounded: '14px',
      height: '52px',
    },
    input: {
      backgroundColor: '#ffffff',
      textColor: '#111827',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '14px',
        fontWeight: 400,
        lineHeight: 1.5,
      },
      rounded: '10px',
      height: '40px',
    },
    'input-ktv': {
      backgroundColor: '#ffffff',
      textColor: '#111827',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '16px',
        fontWeight: 400,
        lineHeight: 1.5,
      },
      rounded: '10px',
      height: '48px',
    },
    'table-header': {
      backgroundColor: '#f6f7f9',
      textColor: '#5f6b7a',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      height: '40px',
    },
    'table-row': {
      backgroundColor: '#ffffff',
      textColor: '#111827',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '14px',
        fontWeight: 400,
        lineHeight: 1.5,
      },
      height: '44px',
    },
    'table-row-hover': {
      backgroundColor: '#eef3ff',
      textColor: '#111827',
    },
    'stat-tile': {
      backgroundColor: '#ffffff',
      textColor: '#111827',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '32px',
        fontWeight: 700,
        lineHeight: 1.1,
        fontFeature: "'tnum' 1",
      },
      rounded: '14px',
      padding: '16px',
    },
    'alert-warning': {
      backgroundColor: '#fff4d6',
      textColor: '#6b4e00',
      rounded: '10px',
      padding: '12px',
    },
    'alert-danger': {
      backgroundColor: '#fdecec',
      textColor: '#c62828',
      rounded: '10px',
      padding: '12px',
    },
    'alert-success': {
      backgroundColor: '#e7f6ec',
      textColor: '#166534',
      rounded: '10px',
      padding: '12px',
    },
    'alert-info': {
      backgroundColor: '#e8efff',
      textColor: '#1e40af',
      rounded: '10px',
      padding: '12px',
    },
    'badge-overtime': {
      backgroundColor: '#fee2e2',
      textColor: '#991b1b',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '9999px',
    },
    'badge-status-new': {
      backgroundColor: '#e0f2fe',
      textColor: '#075985',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '9999px',
    },
    'badge-status-assign': {
      backgroundColor: '#e0e7ff',
      textColor: '#3730a3',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '9999px',
    },
    'badge-status-receiving': {
      backgroundColor: '#ccfbf1',
      textColor: '#115e59',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '9999px',
    },
    'badge-status-startoff': {
      backgroundColor: '#ede9fe',
      textColor: '#5b21b6',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '9999px',
    },
    'badge-status-arrived': {
      backgroundColor: '#cffafe',
      textColor: '#155e75',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '9999px',
    },
    'badge-status-solving': {
      backgroundColor: '#ffedd5',
      textColor: '#9a3412',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '9999px',
    },
    'badge-status-solved': {
      backgroundColor: '#fae8ff',
      textColor: '#86198f',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '9999px',
    },
    'badge-status-approval': {
      backgroundColor: '#fef3c7',
      textColor: '#92400e',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '9999px',
    },
    'badge-status-rejected': {
      backgroundColor: '#ffe4e6',
      textColor: '#9f1239',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '9999px',
    },
    'badge-status-success': {
      backgroundColor: '#dcfce7',
      textColor: '#166534',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '9999px',
    },
    'badge-status-discard': {
      backgroundColor: '#f3f4f6',
      textColor: '#4b5563',
      typography: {
        fontFamily:
          "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      rounded: '9999px',
    },
    'chart-series-1': {
      backgroundColor: '#257de0',
    },
    'chart-series-2': {
      backgroundColor: '#f47230',
    },
    'chart-series-3': {
      backgroundColor: '#00b894',
    },
    'chart-series-4': {
      backgroundColor: '#f2a600',
    },
    'chart-series-5': {
      backgroundColor: '#ee7fac',
    },
    'chart-series-6': {
      backgroundColor: '#008a17',
    },
    'signature-pad': {
      backgroundColor: '#ffffff',
      textColor: '#111827',
      rounded: '14px',
      height: '240px',
    },
  },
} as const;

export type DesignTokens = typeof tokens;
