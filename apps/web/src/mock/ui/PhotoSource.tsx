import { Box, SimpleGrid, Stack, Text, UnstyledButton } from '@mantine/core';
import { DEMO_PHOTO_SAMPLES, type DemoPhotoSample } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { tokens } from '../../theme/tokens.gen';
import photoEn from './photo.en.json';
import photoVi from './photo.vi.json';

interface PhotoSourceProps {
  onPick: (sample: string) => void;
}

const SAMPLE_URLS: Record<DemoPhotoSample, string> = {
  'anh-1': '/mau/anh-1.webp',
  'anh-2': '/mau/anh-2.webp',
  'anh-3': '/mau/anh-3.webp',
  'anh-4': '/mau/anh-4.webp',
};

export default function PhotoSource({ onPick }: PhotoSourceProps) {
  const { i18n } = useTranslation();
  const photoCopy = i18n.language.toLowerCase().startsWith('en') ? photoEn : photoVi;

  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Text
          fw={tokens.typography['title-md'].fontWeight}
          style={{ fontSize: tokens.typography['title-md'].fontSize, color: tokens.colors.text }}
        >
          {photoCopy.title}
        </Text>
        <Text
          style={{
            fontSize: tokens.typography['body-sm'].fontSize,
            color: tokens.colors.muted,
          }}
        >
          {photoCopy.subtitle}
        </Text>
      </Stack>

      <SimpleGrid cols={2} spacing="sm">
        {DEMO_PHOTO_SAMPLES.map((sample) => {
          const meta = photoCopy.samples[sample];
          return (
            <UnstyledButton
              key={sample}
              type="button"
              data-demo-photo={sample}
              className="vpm-touch-control"
              onClick={() => onPick(sample)}
              aria-label={meta.label}
              style={{
                display: 'flex',
                flexDirection: 'column',
                borderRadius: tokens.rounded.lg,
                border: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
                backgroundColor: tokens.colors.surface,
                overflow: 'hidden',
                textAlign: 'left',
              }}
            >
              <Box
                style={{
                  width: '100%',
                  aspectRatio: '4 / 3',
                  backgroundColor: tokens.colors.background,
                  overflow: 'hidden',
                }}
              >
                <img
                  src={SAMPLE_URLS[sample]}
                  alt={meta.alt}
                  style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'cover',
                    display: 'block',
                  }}
                />
              </Box>
              <Box p="sm">
                <Text
                  fw={tokens.typography['label-sm'].fontWeight}
                  style={{
                    fontSize: tokens.typography['body-sm'].fontSize,
                    color: tokens.colors.text,
                    lineHeight: tokens.typography['body-sm'].lineHeight,
                  }}
                >
                  {meta.label}
                </Text>
              </Box>
            </UnstyledButton>
          );
        })}
      </SimpleGrid>
    </Stack>
  );
}
