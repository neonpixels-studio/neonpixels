<script setup lang="ts">
defineProps<{ items: string[] }>();
</script>

<template>
  <ul
    class="text-fg-muted m-0 flex list-none flex-col gap-2 pl-0 text-[15.5px] leading-[1.7]"
  >
    <li v-for="item in items" :key="item" class="flex gap-3">
      <span class="text-lime">▸</span>
      <span>{{ item }}</span>
    </li>
  </ul>
</template>
