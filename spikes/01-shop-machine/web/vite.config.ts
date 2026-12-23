import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  define: { __PF_VERSION__: JSON.stringify(process.env.PF_VERSION ?? '1'), __PF_NEXT__: JSON.stringify(!!process.env.PF_NEXT) },
  build: { outDir: '../internal/app/web', emptyOutDir: true },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      workbox: { globPatterns: ['**/*.{js,css,html,woff2,png}'], navigateFallback: 'index.html', navigateFallbackDenylist: [/^\/api\//] },
      manifest: { name: 'PharmaFlow ต้นแบบ', short_name: 'PharmaFlow', lang: 'th', display: 'standalone', theme_color: '#0f766e', icons: [192, 512].map((n) => ({ src: `icon-${n}.png`, sizes: `${n}x${n}`, type: 'image/png' })) },
    }),
  ],
})
