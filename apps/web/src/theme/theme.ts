import { createTheme, type CSSVariablesResolver, type MantineColorsTuple } from '@mantine/core';
import { tokens } from './tokens.gen';

const vpmPrimary: MantineColorsTuple = [
  tokens.colors['primary-soft'],
  tokens.colors['primary-soft'],
  tokens.colors['primary-soft'],
  tokens.colors['primary-soft'],
  tokens.colors['primary-soft'],
  tokens.colors.primary,
  tokens.colors.primary,
  tokens.colors['primary-strong'],
  tokens.colors['primary-strong'],
  tokens.colors['primary-strong'],
];

export const vpmTheme = createTheme({
  primaryColor: 'vpm',
  primaryShade: 6,
  respectReducedMotion: true,
  colors: {
    vpm: vpmPrimary,
  },
  fontFamily: tokens.typography['body-md'].fontFamily,
  fontFamilyMonospace: tokens.typography['code-sm'].fontFamily,
  defaultRadius: 'md',
  radius: {
    xs: tokens.rounded.sm,
    sm: tokens.rounded.sm,
    md: tokens.rounded.md,
    lg: tokens.rounded.lg,
    xl: tokens.rounded.lg,
  },
  spacing: {
    xs: tokens.spacing.xs,
    sm: tokens.spacing.sm,
    md: tokens.spacing.md,
    lg: tokens.spacing.lg,
    xl: tokens.spacing.xl,
  },
  headings: {
    fontFamily: tokens.typography['headline-lg'].fontFamily,
    sizes: {
      h1: {
        fontSize: tokens.typography['headline-lg'].fontSize,
        lineHeight: String(tokens.typography['headline-lg'].lineHeight),
        fontWeight: String(tokens.typography['headline-lg'].fontWeight),
      },
      h2: {
        fontSize: tokens.typography['headline-md'].fontSize,
        lineHeight: String(tokens.typography['headline-md'].lineHeight),
        fontWeight: String(tokens.typography['headline-md'].fontWeight),
      },
      h3: {
        fontSize: tokens.typography['title-md'].fontSize,
        lineHeight: String(tokens.typography['title-md'].lineHeight),
        fontWeight: String(tokens.typography['title-md'].fontWeight),
      },
    },
  },
  components: {
    Card: {
      defaultProps: {
        radius: 'lg',
        padding: 'lg',
        withBorder: true,
      },
    },
    Paper: {
      defaultProps: {
        radius: 'lg',
      },
    },
    Button: {
      defaultProps: {
        radius: 'md',
      },
    },
    TextInput: {
      defaultProps: {
        radius: 'md',
      },
    },
    PasswordInput: {
      defaultProps: {
        radius: 'md',
        visibilityToggleFocusable: true,
      },
    },
  },
});

export const vpmCssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {
    '--mantine-color-body': tokens.colors.background,
    '--mantine-color-text': tokens.colors.text,
    '--mantine-color-dimmed': tokens.colors.muted,
    '--mantine-color-default-border': tokens.colors.border,
    '--vpm-touch-target': tokens.spacing['touch-target'],
    '--vpm-input-height': tokens.components.input.height,
    '--vpm-input-ktv-height': tokens.components['input-ktv'].height,
    '--vpm-nav-item-height': tokens.components['nav-item'].height,
    '--vpm-button-height': tokens.components['button-secondary'].height,
  },
  light: {
    '--mantine-color-body': tokens.colors.background,
    '--mantine-color-text': tokens.colors.text,
    '--mantine-color-dimmed': tokens.colors.muted,
    '--mantine-color-default-border': tokens.colors.border,
  },
  dark: {},
});
