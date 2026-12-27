<script setup lang="ts">
import { siteConfig } from '~/lib/config/loader'

const cfg = siteConfig()
</script>

<template>
  <main class="mx-auto max-w-4xl px-4 py-10 font-sans text-slate-900">
    <p class="text-sm text-slate-500">
      <NuxtLink to="/" class="hover:underline">ducksette</NuxtLink> / SQL editor
    </p>
    <h1 class="mt-1 text-2xl font-semibold">SQL editor</h1>
    <p class="mt-1 text-sm text-slate-600">
      Ad-hoc read-only SQL against a dataset. The statement lives in the URL (<code class="rounded bg-slate-100 px-1">?sql=</code>),
      so every result has a link.
    </p>
    <ul class="mt-4 space-y-2">
      <li v-for="ds in cfg.datasets" :key="ds.id">
        <NuxtLink :to="`/sql/${ds.id}`" class="text-blue-700 hover:underline">{{ ds.title }}</NuxtLink>
        <span v-if="ds.description" class="ml-2 text-xs text-slate-500">{{ ds.description }}</span>
      </li>
    </ul>
  </main>
</template>
