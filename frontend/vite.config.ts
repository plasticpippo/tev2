import { defineConfig, type UserConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'
import { resolve } from 'path'

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // Load environment variables explicitly for the active mode
  const env = loadEnv(mode, process.cwd(), 'VITE_')

  // Log environment variables for debugging
  console.log('Environment variables loaded:');
  console.log('VITE_HOST:', env.VITE_HOST);
  console.log('VITE_PORT:', env.VITE_PORT);
  console.log('VITE_API_URL:', env.VITE_API_URL);

  return {
  plugins: [
    react()
  ],
  build: {
    // Syntax floor (es2018 ≈ Chrome 72+/Safari 12+): deliberately below the
    // .browserslistrc claims — polyfills.ts covers the API gaps on top of it.
    target: 'es2018',
    manifest: true,
    rollupOptions: {
      input: {
        // index must stay first: it is the default POS entry.
        index: resolve(__dirname, 'index.html'),
        admin: resolve(__dirname, 'admin.html'),
      },
      output: {
        // Locale JSON chunks inherit their source basename (admin.json ->
        // assets/admin-<hash>.js) and collide with the nginx admin host-gate
        // (location ~ ^/assets/admin- { return 404; }), which must keep
        // masking ONLY the platform-console ENTRY chunk. Prefix locale chunks
        // so they escape the gate; everything else keeps the default naming.
        chunkFileNames: (chunk) =>
          (chunk.facadeModuleId ?? '').includes('/public/locales/')
            ? 'assets/locales-[name]-[hash].js'
            : 'assets/[name]-[hash].js',
      },
    },
  },
  resolve: {
    alias: {
      '@shared': resolve(__dirname, '../shared'),
    },
  },
  server: {
    host: env.VITE_HOST || 'localhost',
    port: parseInt(env.VITE_PORT || '3000'),
    strictPort: false, // Don't fail if the port is occupied
    // Dev-only /api proxy: registered ONLY when VITE_API_URL is explicitly
    // set — no hardcoded fallback host. Without it there is no silent wrong
    // target: apiBase.ts resolves the API base itself (VITE_API_URL in dev,
    // window.location in production behind nginx).
    ...(env.VITE_API_URL
      ? {
          proxy: {
            '/api': {
              target: env.VITE_API_URL,
              changeOrigin: true,
              secure: false, // Set to true if using HTTPS for the target
              // Log proxy activity for debugging
              configure: (proxy, options) => {
                proxy.on('proxyReq', (proxyReq, req, res) => {
                  console.log(`Proxying request: ${req.method} ${req.url} -> ${options.target}${req.url}`);
                });
                proxy.on('proxyRes', (proxyRes, req, res) => {
                  console.log(`Proxying response: ${proxyRes.statusCode} ${req.url}`);
                });
              }
            }
          }
        }
      : {})
  }
  };
})