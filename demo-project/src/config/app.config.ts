// Application configuration
export const appConfig = {
  appName: 'Yggdrasil Demo',
  version: '1.0.0',
  api: {
    baseUrl: '/api',
    timeout: 5000,
  },
  features: {
    darkMode: true,
    notifications: true,
    analytics: true,
  },
  vite: {
    server: {
      port: 3000,
      open: true,
    },
  },
};

export const routes = {
  home: '/',
  dashboard: '/dashboard',
  settings: '/settings',
  profile: '/profile',
} as const;
