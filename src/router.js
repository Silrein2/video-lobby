import { createRouter, createWebHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('./views/HomeView.vue') },
    { path: '/host', name: 'host-new', component: () => import('./views/HostView.vue') },
    { path: '/host/:code', name: 'host-room', component: () => import('./views/HostView.vue'), props: true },
    { path: '/join', name: 'join', component: () => import('./views/JoinView.vue') },
    { path: '/j/:code', name: 'viewer', component: () => import('./views/ViewerView.vue'), props: true },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})
