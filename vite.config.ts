import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const sha = process.env.GITHUB_SHA;
  const appVersion = sha?.length === 40 && /^[0-9a-f]{40}$/.test(sha) ? sha : 'dev';
  const jsName = ({ name }: { name: string }) => `assets/${name.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40)}-[hash:8].js`;
  return {
    define: { __APP_VERSION__: JSON.stringify(appVersion) },
    server: {
      port: 3000,
      host: '0.0.0.0',
    },
    plugins: [
      react(),
      tailwindcss()
    ],
    // API keys removed - all AI operations must use Cloud Functions
    // Never expose API keys in client bundle
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      }
    },
    build: {
      rollupOptions: {
        output: {
          entryFileNames: jsName,
          chunkFileNames: jsName,
          // Vite 8 (Rolldown): manualChunks must be a function — the
          // object form was removed.
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return undefined;
            if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) return 'vendor-react';
            if (id.includes('recharts')) return 'vendor-recharts';
            if (/[\\/]node_modules[\\/](firebase|@firebase)[\\/]/.test(id)) return 'vendor-firebase';
            return undefined;
          }
        }
      },
      chunkSizeWarningLimit: 1000
    }
  };
});
