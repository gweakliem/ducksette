// Shared S3-compatible object storage helpers (aws4fetch, credentials from env).
// Works with any S3-compatible API: Cloudflare R2, AWS S3, Google Cloud Storage
// (XML API / S3 interoperability), Hugging Face Storage Buckets, MinIO, etc.

import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { AwsClient } from 'aws4fetch'

export type StorageProvider = 'r2' | 's3' | 'gcs' | 'hf' | 'custom'

export interface StorageConfig {
  provider: StorageProvider
  client: AwsClient
  bucket: string
  endpoint: string
  region: string
  publicBase: string
  forcePathStyle: boolean
}

export function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`missing env var ${name}`)
  return value
}

/** Read the canonical S3_* variable, falling back to the legacy R2_* name for provider r2. */
function storageEnv(provider: StorageProvider, name: string): string | undefined {
  const value = process.env[`S3_${name}`]
  if (value) return value
  if (provider === 'r2') return process.env[`R2_${name}`]
  return undefined
}

function storageEnvName(provider: StorageProvider, name: string): string {
  if (process.env[`S3_${name}`] || provider !== 'r2' || !process.env[`R2_${name}`]) return `S3_${name}`
  return `R2_${name}`
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, '')
}

const PROVIDERS: readonly StorageProvider[] = ['r2', 's3', 'gcs', 'hf', 'custom']

function inferProvider(): StorageProvider {
  const explicit = process.env.S3_PROVIDER ?? process.env.STORAGE_PROVIDER
  if (explicit) {
    const provider = explicit.toLowerCase() as StorageProvider
    if (!PROVIDERS.includes(provider)) {
      throw new Error(`unknown S3_PROVIDER "${explicit}" (expected ${PROVIDERS.join(', ')})`)
    }
    return provider
  }
  const endpoint = process.env.S3_ENDPOINT ?? ''
  if (endpoint.includes('r2.cloudflarestorage.com') || endpoint.includes('.r2.dev')) return 'r2'
  if (endpoint.includes('storage.googleapis.com')) return 'gcs'
  if (endpoint.includes('s3.hf.co')) return 'hf'
  if (endpoint) return 'custom'
  // Legacy .env files set only R2_* variables.
  if (process.env.R2_ACCOUNT_ID || process.env.R2_ENDPOINT || process.env.R2_BUCKET) return 'r2'
  return 's3'
}

function defaultRegion(provider: StorageProvider): string {
  switch (provider) {
    case 'r2':
    case 'gcs':
    case 'custom':
      return 'auto'
    case 's3':
    case 'hf':
      return 'us-east-1'
  }
}

function resolveEndpoint(provider: StorageProvider, region: string): string {
  const explicit = storageEnv(provider, 'ENDPOINT')
  if (explicit) return trimSlash(explicit)

  switch (provider) {
    case 'r2': {
      const accountId = process.env.R2_ACCOUNT_ID ?? process.env.S3_ACCOUNT_ID
      if (!accountId) throw new Error('missing env var R2_ACCOUNT_ID (or set S3_ENDPOINT)')
      return `https://${accountId}.r2.cloudflarestorage.com`
    }
    case 's3':
      return `https://s3.${region}.amazonaws.com`
    case 'gcs':
      return 'https://storage.googleapis.com'
    case 'hf': {
      const namespace = process.env.HF_NAMESPACE ?? process.env.S3_NAMESPACE
      if (!namespace) {
        throw new Error('missing env var HF_NAMESPACE (or set S3_ENDPOINT, e.g. https://<namespace>.s3.hf.co)')
      }
      return `https://${namespace}.s3.hf.co`
    }
    case 'custom':
      throw new Error('missing env var S3_ENDPOINT (required for S3_PROVIDER=custom)')
  }
}

function hfNamespaceFromEndpoint(endpoint: string): string | undefined {
  const hostMatch = /^https?:\/\/([a-z0-9.-]+)\.s3\.hf\.co$/i.exec(endpoint)
  if (hostMatch) return hostMatch[1]
  const pathMatch = /^https?:\/\/s3\.hf\.co\/([^/]+)$/i.exec(endpoint)
  if (pathMatch) return pathMatch[1]
  return undefined
}

function resolvePublicBase(
  provider: StorageProvider,
  bucket: string,
  region: string,
  endpoint: string,
): string | undefined {
  const explicit = storageEnv(provider, 'PUBLIC_URL')
  if (explicit) return trimSlash(explicit)

  switch (provider) {
    case 'r2':
      // R2 public URLs are a per-bucket dev URL or a custom domain; there is no derivable default.
      return undefined
    case 's3':
      return `https://${bucket}.s3.${region}.amazonaws.com`
    case 'gcs':
      return `https://storage.googleapis.com/${bucket}`
    case 'hf': {
      const namespace = process.env.HF_NAMESPACE ?? process.env.S3_NAMESPACE ?? hfNamespaceFromEndpoint(endpoint)
      if (!namespace) return undefined
      return `https://huggingface.co/buckets/${namespace}/${bucket}/resolve`
    }
    case 'custom':
      return undefined
  }
}

/**
 * Resolve S3-compatible storage configuration from the environment.
 *
 * Canonical variables (any provider):
 *   S3_PROVIDER, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
 *   S3_REGION, S3_ENDPOINT, S3_PUBLIC_URL, S3_FORCE_PATH_STYLE
 * Provider-specific helpers:
 *   R2_ACCOUNT_ID (r2), HF_NAMESPACE (hf)
 * The legacy R2_* names (R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY,
 * R2_ENDPOINT, R2_PUBLIC_URL) are still accepted when S3_PROVIDER=r2 or when
 * the provider is inferred as r2.
 */
export function storageConfig(options: { requirePublicUrl?: boolean } = {}): StorageConfig {
  const provider = inferProvider()

  const bucket = storageEnv(provider, 'BUCKET')
  if (!bucket) throw new Error(`missing env var ${storageEnvName(provider, 'BUCKET')}`)

  const region = process.env.S3_REGION ?? defaultRegion(provider)
  const endpoint = resolveEndpoint(provider, region)

  const publicBase = resolvePublicBase(provider, bucket, region, endpoint)
  if (!publicBase && options.requirePublicUrl !== false) {
    throw new Error(
      'missing env var S3_PUBLIC_URL (the public read base URL for the bucket, no trailing slash)',
    )
  }

  const accessKeyName = storageEnvName(provider, 'ACCESS_KEY_ID')
  const secretKeyName = storageEnvName(provider, 'SECRET_ACCESS_KEY')
  const client = new AwsClient({
    accessKeyId: requiredEnv(accessKeyName),
    secretAccessKey: requiredEnv(secretKeyName),
    service: 's3',
    region,
  })

  const forcePathStyle = (process.env.S3_FORCE_PATH_STYLE ?? 'true').toLowerCase() !== 'false'
  return { provider, client, bucket, endpoint, region, publicBase: publicBase ?? '', forcePathStyle }
}

/** Bucket URL used for bucket-level S3 API calls such as PutBucketCors. */
export function bucketUrl(cfg: StorageConfig): string {
  if (cfg.forcePathStyle) return `${cfg.endpoint}/${cfg.bucket}`
  const u = new URL(cfg.endpoint)
  u.hostname = `${cfg.bucket}.${u.hostname}`
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
}

export function objectUrl(cfg: StorageConfig, key: string): string {
  const cleanKey = key.replace(/^\/+/, '')
  if (cfg.forcePathStyle) return `${cfg.endpoint}/${cfg.bucket}/${cleanKey}`
  return `${bucketUrl(cfg)}/${cleanKey}`
}

export async function walkFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walkFiles(full)))
    else if (entry.isFile()) out.push(full)
  }
  return out.sort()
}

/** Upload one object; Content-Type is application/octet-stream for every data file. */
export async function putObject(cfg: StorageConfig, key: string, file: string): Promise<number> {
  const body = await readFile(file)
  const { size } = await stat(file)
  const res = await cfg.client.fetch(objectUrl(cfg, key), {
    method: 'PUT',
    body,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(size),
    },
  })
  if (!res.ok) {
    throw new Error(`upload failed for ${file}: ${res.status} ${await res.text()}`)
  }
  return size
}

/**
 * Upload a local file or directory tree.
 *   file -> <prefix>/<basename>
 *   dir  -> <prefix>/<relative path under dir>
 */
export async function uploadPath(
  localPath: string,
  prefix: string,
  log: (line: string) => void = () => {},
): Promise<void> {
  const cfg = storageConfig()
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, '')
  const info = await stat(localPath)
  if (info.isDirectory()) {
    const files = await walkFiles(localPath)
    if (files.length === 0) throw new Error(`no files under ${localPath}`)
    for (const file of files) {
      const rel = relative(localPath, file).split(sep).join('/')
      const key = cleanPrefix ? `${cleanPrefix}/${rel}` : rel
      const size = await putObject(cfg, key, file)
      log(`uploaded ${file} (${size} bytes) -> ${cfg.publicBase}/${key}`)
    }
    log(`uploaded ${files.length} files from ${localPath}`)
  } else {
    const name = localPath.split('/').pop()!
    const key = cleanPrefix ? `${cleanPrefix}/${name}` : name
    const size = await putObject(cfg, key, localPath)
    log(`uploaded ${localPath} (${size} bytes) -> ${cfg.publicBase}/${key}`)
  }
}
