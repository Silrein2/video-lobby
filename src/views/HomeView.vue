<template>
  <div class="page center">
    <div class="narrow stack">
      <div class="brand">
        <svg viewBox="0 0 32 32" width="44" height="44" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#171920"/><path d="M12 9.5v13l11-6.5z" fill="#f5b942"/></svg>
        <div>
          <h1>Watch Lobby</h1>
          <p class="muted small">One host plays. Everyone watches on their own screen, in sync.</p>
        </div>
      </div>
      <router-link to="/join" class="btn primary big block">Join a lobby</router-link>
      <router-link to="/host" class="btn big block">Host a lobby</router-link>
    </div>
  </div>
</template>

<style scoped>
.brand { display: flex; gap: 14px; align-items: center; margin-bottom: 18px; }
.brand h1 { margin: 0; }
.brand p { margin: 2px 0 0; }
</style>
