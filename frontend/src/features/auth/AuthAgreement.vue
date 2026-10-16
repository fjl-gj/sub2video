<script setup lang="ts">
defineProps<{ disabled?: boolean }>()
const agree = defineModel<boolean>({ required: true })
</script>

<template>
  <label class="s2v-auth-agreement">
    <input v-model="agree" type="checkbox" required :disabled="disabled" aria-label="同意服务条款与隐私政策" />
    <span>我已阅读并同意 <RouterLink to="/auth/terms" target="_blank">服务条款</RouterLink> 与 <RouterLink to="/auth/privacy" target="_blank">隐私政策</RouterLink></span>
  </label>
</template>
