// Shared R2 / S3 upload helpers (aws4fetch, credentials from env).

import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { AwsClient } from 'aws4fetch'

export function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`missing env var ${name}`)
  return value
}

export interface R2Config {
  client: AwsClient
  bucket: string
  endpoint: string
  publicBase: string
}

export function r2Config(): R2Config {
  const accountId = requiredEnv('R2_ACCOUNT_ID')
  const bucket = requiredEnv('R2_BUCKET')
  const endpoint = (process.env.R2_ENDPOINT || `https://${accountId}.r2.cloudflarestorage.com`).replace(/\/+$/, '')
  const publicBase = requiredEnv('R2_PUBLIC_URL').replace(/\/+$/, '')
  const client = new AwsClient({
    accessKeyId: requiredEnv('R2_ACCESS_KEY_ID'),
    secretAccessKey: requiredEnv('R2_SECRET_ACCESS_KEY'),
    service: 's3',
    region: 'auto',
  })
  return { client, bucket, endpoint, publicBase }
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
export async function putObject(cfg: R2Config, key: string, file: string): Promise<number> {
  const body = await readFile(file)
  const { size } = await stat(file)
  const url = `${cfg.endpoint}/${cfg.bucket}/${key}`
  const res = await cfg.client.fetch(url, {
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
  const cfg = r2Config()
  const cleanPrefix = prefix.replace(/\/+$/, '')
  const info = await stat(localPath)
  if (info.isDirectory()) {
    const files = await walkFiles(localPath)
    if (files.length === 0) throw new Error(`no files under ${localPath}`)
    for (const file of files) {
      const rel = relative(localPath, file).split(sep).join('/')
      const key = `${cleanPrefix}/${rel}`
      const size = await putObject(cfg, key, file)
      log(`uploaded ${file} (${size} bytes) -> ${cfg.publicBase}/${key}`)
    }
    log(`uploaded ${files.length} files from ${localPath}`)
  } else {
    const name = localPath.split('/').pop()!
    const key = `${cleanPrefix}/${name}`
    const size = await putObject(cfg, key, localPath)
    log(`uploaded ${localPath} (${size} bytes) -> ${cfg.publicBase}/${key}`)
  }
}
