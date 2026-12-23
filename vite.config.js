import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

export default defineConfig({
  plugins: [vue()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: { host: true },
  build: {
    // Vite's default only covers Safari/iOS 16.4+. Lower the syntax for iPads/iPhones stuck on
    // iOS/iPadOS 15 (e.g. iPad Air 2, iPad mini 4, iPhone 6s/7). Runtime APIs are feature-checked in code.
    target: ['es2020', 'safari15', 'ios15', 'chrome100', 'edge100', 'firefox100'],
  },
})
