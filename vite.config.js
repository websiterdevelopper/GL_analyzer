import { defineConfig } from 'vite'

// One build folder, docs/, is served by BOTH Firebase Hosting (firebase.json "public": "docs")
// and GitHub Pages (Settings > Pages > branch main, folder /docs).
// base './' = relative asset paths, so the same build works at the site root (Firebase)
// and under /GL_analyzer/ (GitHub Pages).
export default defineConfig({
  base: './',
  build: { outDir: 'docs', emptyOutDir: true },
  devtools: {
    // Remove this `apply` property to enable devtools for build as well
    apply: 'serve',
  },
})
