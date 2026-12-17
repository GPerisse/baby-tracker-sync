import { Platform } from 'react-native';

export interface ThemePalette {
  mode: 'day' | 'night';
  background: string;
  surface: string;
  surfaceSubtle: string;
  text: string;
  textMuted: string;
  primary: string;
  primaryText: string;
  border: string;
  danger: string;
  dangerBg: string;
  sleepPanel: string;
  sleepInk: string;
  sleepDetail: string;
  lavender: string;
  lavenderBg: string;
  peach: string;
  peachBg: string;
  blue: string;
  blueBg: string;
}

export const DAY_PALETTE: ThemePalette = {
  mode: 'day',
  background: '#FAF7F1',
  surface: '#FFFCF7',
  surfaceSubtle: '#EFEAE0',
  text: '#302E29',
  textMuted: '#656058',
  primary: '#385645',
  primaryText: '#FFFCF7',
  border: '#DCD5C9',
  danger: '#A82E2E',
  dangerBg: '#FCECEC',
  sleepPanel: '#364E40',
  sleepInk: '#FFFAEC',
  sleepDetail: '#D5E1CE',
  lavender: '#595072',
  lavenderBg: '#EBE5F1',
  peach: '#814326',
  peachBg: '#F7E3D2',
  blue: '#375C69',
  blueBg: '#DFECEC',
};

export const NIGHT_PALETTE: ThemePalette = {
  mode: 'night',
  background: '#1B201D',
  surface: '#252C26',
  surfaceSubtle: '#343B33',
  text: '#F1EDE2',
  textMuted: '#BDBFB3',
  primary: '#BCD1B7',
  primaryText: '#1B201D',
  border: '#444B42',
  danger: '#F28B82',
  dangerBg: '#3D2322',
  sleepPanel: '#2C3D32',
  sleepInk: '#F4EFE2',
  sleepDetail: '#C2CEBD',
  lavender: '#C7BFEF',
  lavenderBg: '#2C283B',
  peach: '#F0B697',
  peachBg: '#3B2B23',
  blue: '#9EC3EA',
  blueBg: '#233140',
};

const android = Platform.OS === 'android';

export const FONT_FAMILY = {
  display: android ? 'DMSans_700Bold' : 'InstrumentSerif',
  regular: 'DMSans_400Regular',
  medium: 'DMSans_500Medium',
  bold: 'DMSans_700Bold',
};

export const SPACING = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
};

export const TYPOGRAPHY = {
  pageTitle: {
    fontSize: android ? 34 : 44,
    lineHeight: android ? 42 : 52,
    fontFamily: FONT_FAMILY.display,
  },
  subheading: {
    fontSize: android ? 21 : 28,
    lineHeight: android ? 28 : 34,
    fontFamily: FONT_FAMILY.display,
  },
  timerValue: {
    fontSize: 32,
    lineHeight: 38,
    fontFamily: FONT_FAMILY.bold,
    fontVariant: ['tabular-nums' as const],
  },
  sectionTitle: {
    fontSize: 20,
    lineHeight: 26,
    fontFamily: FONT_FAMILY.bold,
  },
  body: {
    fontSize: 16,
    lineHeight: 22,
    fontFamily: FONT_FAMILY.regular,
  },
  bodyMedium: {
    fontSize: 16,
    lineHeight: 22,
    fontFamily: FONT_FAMILY.medium,
  },
  caption: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: FONT_FAMILY.regular,
  },
};
