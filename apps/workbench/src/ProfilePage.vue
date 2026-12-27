<script setup lang="ts">
import ConnectedApps from "./ConnectedApps.vue";
import type { ApiError, ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
defineProps<{
  token: string;
  identity: ApiResult<"currentUser">;
  busy: boolean;
}>();
const emit = defineEmits<{ unauthorized: [failure: ApiError]; logout: [] }>();
</script>
<template>
  <section class="panel stack profile-page">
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
    <ConnectedApps
      :token="token"
      @unauthorized="emit('unauthorized', $event)"
    />
  </section>
</template>
