import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router.js'
import './style.css'

createApp(App).use(router).mount('#app')

// Tell the boot check in index.html that the app started (hides the "browser not supported" notice).
window.__appStarted = true
document.getElementById('boot-fallback')?.remove()
