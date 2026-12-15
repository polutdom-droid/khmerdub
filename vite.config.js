import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In local dev (`npm run dev`), serve /api/tts with the same handler Vercel uses.
const localApi = () => ({
  name: 'local-api',
  configureServer(server) {
    // Note: /api/edge-tts is a Python function — run `vercel dev` locally to use it.
    server.middlewares.use('/api/tts', async (req, res) => {
      const mod = await server.ssrLoadModule('/api/tts.js');
      return mod.default(req, res);
    });
  },
});

export default defineConfig({
  plugins: [react(), localApi()],
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'] },
});
