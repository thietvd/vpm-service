import { MantineProvider } from '@mantine/core';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18next from '../../i18n';
import { vpmTheme } from '../../theme/theme';
import demoEn from './en.json';
import photoEn from './photo.en.json';
import photoVi from './photo.vi.json';
import PhotoSource from './PhotoSource';
import demoVi from './vi.json';

beforeAll(() => {
  if (!i18next.hasResourceBundle('vi', 'demo')) {
    i18next.addResourceBundle('vi', 'demo', demoVi, true, true);
  }
  if (!i18next.hasResourceBundle('en', 'demo')) {
    i18next.addResourceBundle('en', 'demo', demoEn, true, true);
  }
});

afterEach(async () => {
  await i18next.changeLanguage('vi');
});

describe('PhotoSource bilingual demo labels and alt text', () => {
  it('switches title, subtitle, sample labels, and img alt when language changes vi <-> en', async () => {
    const onPick = vi.fn();
    await i18next.changeLanguage('vi');

    render(
      <MantineProvider theme={vpmTheme}>
        <PhotoSource onPick={onPick} />
      </MantineProvider>,
    );

    expect(screen.getByText(photoVi.title)).toBeTruthy();
    expect(screen.getByText(photoVi.subtitle)).toBeTruthy();
    expect(screen.getByRole('button', { name: photoVi.samples['anh-1'].label })).toBeTruthy();
    expect(screen.getByAltText(photoVi.samples['anh-1'].alt)).toBeTruthy();
    expect(i18next.t('demo:loginAccounts.title')).toBe(demoVi.loginAccounts.title);

    await act(async () => {
      await i18next.changeLanguage('en');
    });

    expect(screen.getByText(photoEn.title)).toBeTruthy();
    expect(screen.getByText(photoEn.subtitle)).toBeTruthy();
    expect(screen.getByRole('button', { name: photoEn.samples['anh-1'].label })).toBeTruthy();
    expect(screen.getByAltText(photoEn.samples['anh-1'].alt)).toBeTruthy();
    expect(screen.queryByText(photoVi.title)).toBeNull();
    expect(i18next.t('demo:loginAccounts.title')).toBe(demoEn.loginAccounts.title);
  });
});
