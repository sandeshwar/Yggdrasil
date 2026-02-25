import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { appConfig } from './src/config/app.config';

export default defineConfig({
  plugins: [react()],
  ...appConfig.vite
});
