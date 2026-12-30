<script setup lang="ts">
import BulletListItem from "./BulletListItem.vue";

// Pass plain sentences as `items`. A list whose rows need their own markup or
// attributes passes BulletListItem children in the default slot instead.
defineProps<{ items?: string[] }>();
</script>

<template>
  <ul
    class="text-fg-muted m-0 flex list-none flex-col gap-2 pl-0 text-[15.5px] leading-[1.7]"
  >
    <slot>
      <BulletListItem v-for="item in items" :key="item">{{
        item
      }}</BulletListItem>
    </slot>
  </ul>
</template>
