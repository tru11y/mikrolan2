import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: '#0B1B2B',
        surface: '#12293b',
        surface2: '#1a3348',
        border: '#2a4056',
        primary: '#0E7C86',
        'primary-dim': '#17B5A4',
        accent: '#F2A900',
        success: '#22c55e',
        warning: '#f59e0b',
        danger: '#ef4444',
        muted: '#9DB2C4',
        fg: '#F5F7FA',
      },
      borderRadius: { xl: '1rem', '2xl': '1.25rem' },
    },
  },
  plugins: [],
};
export default config;
