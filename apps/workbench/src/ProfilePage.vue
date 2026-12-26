<script setup lang="ts">
import type { ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
defineProps<{ identity: ApiResult<"currentUser">; busy: boolean }>();
const emit = defineEmits<{ logout: [] }>();
</script>
<template>
  <section class="panel profile-page">
    <header class="profile-head">
      <div class="profile-avatar">
        <img
          v-if="identity.avatar"
          :src="identity.avatar"
          alt=""
          class="profile-avatar-img"
        />
        <AppIcon v-else name="user" :size="28" />
      </div>
      <h1>{{ identity.displayName }}</h1>
      <button class="quiet" :disabled="busy" @click="emit('logout')">
        退出登录
      </button>
    </header>
  </section>
</template>
