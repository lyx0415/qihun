import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  server: { proxy: { '/api': { target: 'http://127.0.0.1:4174', ws: true } } },
  build: {
    rollupOptions: {
      output: { manualChunks: { react: ['react', 'react-dom/client'] } },
    },
  },
})
