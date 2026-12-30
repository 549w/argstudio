<script setup lang="ts">
defineProps<{ person: { display: string; avatar?: string | null } }>();
</script>
<template>
  <span class="team-avatar" :title="person.display"
    ><img v-if="person.avatar" :src="person.avatar" alt="" /><template v-else>{{
      Array.from(person.display).slice(0, 1).join("")
    }}</template></span
  >
</template>
