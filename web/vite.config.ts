import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The build is static and gets served by the Node process (core spec §2), so
// nothing here assumes a Vite server in production.
export default defineConfig({
    plugins: [react()],
    server: {
        // Development only: `npm run dev --workspace=web` serves the UI here
        // and forwards API calls to the Hono process, so the browser sees one
        // origin in dev exactly as it does in production.
        proxy: {
            '/api': 'http://localhost:8080',
        },
    },
    build: {
        outDir: 'dist',
        // Small demo, one bundle -- chunk-splitting advice is noise here.
        chunkSizeWarningLimit: 1024,
    },
});
