<script setup lang="ts">
defineProps<{ href: string }>();
</script>

<template>
  <a
    :href="href"
    target="_blank"
    rel="noopener noreferrer"
    class="nav-link text-fg-subtle underline"
    ><slot
  /></a>
</template>

<style scoped>
.nav-link {
  transition: color 0.2s ease;
}
.nav-link:hover {
  color: #e8e8ea;
}
</style>
