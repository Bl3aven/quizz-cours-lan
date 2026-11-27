import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5176,
    host: true,
    proxy: {
      '/socket.io': { target: 'http://127.0.0.1:8090', ws: true },
      '/quiz-api': 'http://127.0.0.1:8090',
      '/portal-api': 'http://127.0.0.1:8090',
      '/quiz-stats': 'http://127.0.0.1:8090',
    },
  },
});
