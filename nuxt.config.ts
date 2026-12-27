import tailwindcss from '@tailwindcss/vite'

export default defineNuxtConfig({
  ssr: false,
  compatibilityDate: '2026-12-01',
  devtools: { enabled: false },
  css: ['~/assets/css/main.css'],
  typescript: { strict: true, typeCheck: false },
  vite: { plugins: [tailwindcss()] },
  app: {
    // Sub-path hosting (GitHub Pages project site) sets NUXT_APP_BASE_URL=/ducksette/.
    baseURL: process.env.NUXT_APP_BASE_URL || '/',
    head: {
      title: 'ducksette',
      meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }],
    },
  },
})
