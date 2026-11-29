import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.sonora.instrument',
  appName: 'Sonora',
  webDir: 'dist',
  backgroundColor: '#0a0b10',
  android: {
    // Instrument: never let the WebView zoom or overscroll.
    allowMixedContent: false,
  },
};

export default config;
