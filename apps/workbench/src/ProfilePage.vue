<script setup lang="ts">
import ConnectedApps from "./ConnectedApps.vue";
import type { ApiError, ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import { ref } from "vue";
const draft = ref<string>();
defineProps<{
  token: string;
  identity: ApiResult<"currentUser">;
  busy: boolean;
}>();
const emit = defineEmits<{
  unauthorized: [failure: ApiError];
  rename: [name: string];
  logout: [];
}>();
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
      <form
        v-if="draft !== undefined"
        class="compact-actions"
        @submit.prevent="
          emit('rename', draft.trim());
          draft = undefined;
        "
      >
        <input
          aria-label="昵称"
          v-model="draft"
          maxlength="80"
          required
        /><button :disabled="busy || !draft.trim()">保存</button
        ><button type="button" @click="draft = undefined">取消</button>
      </form>
      <template v-else
        ><h1>{{ identity.displayName }}</h1>
        <button class="quiet" @click="draft = identity.displayName">
          修改昵称
        </button></template
      >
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
