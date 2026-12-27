import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.personalworkspace.app',
  appName: '个人工作台',
  webDir: 'dist',
  server: {
    // Allow connecting to self-hosted LAN HTTP servers (e.g. http://192.168.x.x:3180)
    // as well as public HTTPS servers without mixed-content blocks.
    androidScheme: 'http',
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
  },
};

export default config;
