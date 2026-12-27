<script setup lang="ts">
import { siteConfig } from '~/lib/config/loader'

const cfg = siteConfig()
</script>

<template>
  <main class="mx-auto max-w-4xl px-4 py-10 font-sans text-slate-900">
    <h1 class="text-2xl font-semibold">{{ cfg.siteTitle }}</h1>
    <p class="mt-2 text-sm text-slate-600">Datasets</p>

    <ul class="mt-4 space-y-6">
      <li v-for="ds in cfg.datasets" :key="ds.id">
        <h2 class="text-lg font-medium">
          {{ ds.title }}
          <NuxtLink :to="`/sql/${ds.id}`" class="ml-2 text-xs font-normal text-blue-700 hover:underline">
            SQL editor
          </NuxtLink>
        </h2>
        <p v-if="ds.description" class="mt-1 text-sm text-slate-600">{{ ds.description }}</p>
        <ul class="mt-2 space-y-1">
          <li v-for="t in ds.tables" :key="t.name">
            <NuxtLink :to="`/d/${ds.id}/${t.name}`" class="text-blue-700 hover:underline">
              {{ t.title ?? t.name }}
            </NuxtLink>
            <code class="ml-2 rounded bg-slate-100 px-1 text-xs">{{ t.name }}</code>
            <NuxtLink :to="`/d/${ds.id}/${t.name}/profile`" class="ml-2 text-xs text-blue-700 hover:underline">
              profile
            </NuxtLink>
          </li>
        </ul>
        <template v-if="ds.queries?.length">
          <p class="mt-4 text-sm font-medium text-slate-700">Canned queries</p>
          <ul class="mt-1 space-y-1">
            <li v-for="q in ds.queries" :key="q.id">
              <NuxtLink :to="`/q/${ds.id}/${q.id}`" class="text-blue-700 hover:underline">
                {{ q.title }}
              </NuxtLink>
              <span v-if="q.description" class="ml-2 text-xs text-slate-500">{{ q.description }}</span>
            </li>
          </ul>
        </template>
      </li>
    </ul>
  </main>
</template>
