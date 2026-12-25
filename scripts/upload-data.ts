// Upload a local file or a directory tree to R2.
// usage: upload-data.ts <local-file-or-dir> [key-prefix]
//   file -> <prefix>/<basename>
//   dir  -> <prefix>/<relative path under dir>

import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { AwsClient } from 'aws4fetch'

const env = (k: string): string => {
  const v = process.env[k]
  if (!v) throw new Error(`missing env var ${k}`)
  return v
}

const accountId = env('R2_ACCOUNT_ID')
const bucket = env('R2_BUCKET')
const endpoint = process.env.R2_ENDPOINT ?? `https://${accountId}.r2.cloudflarestorage.com`
const publicBase = env('R2_PUBLIC_URL').replace(/\/+$/, '')

const [target, prefix = 'taxi'] = process.argv.slice(2)
if (!target) {
  console.error('usage: upload-data.ts <local-file-or-dir> [key-prefix]')
  process.exit(1)
}

const client = new AwsClient({
  accessKeyId: env('R2_ACCESS_KEY_ID'),
  secretAccessKey: env('R2_SECRET_ACCESS_KEY'),
  service: 's3',
  region: 'auto',
})

async function put(key: string, file: string): Promise<void> {
  const body = await readFile(file)
  const { size } = await stat(file)
  const url = `${endpoint.replace(/\/+$/, '')}/${bucket}/${key}`
  const res = await client.fetch(url, {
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
  console.log(`uploaded ${file} (${size} bytes) -> ${publicBase}/${key}`)
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(full)))
    else if (entry.isFile()) out.push(full)
  }
  return out.sort()
}

const cleanPrefix = prefix.replace(/\/+$/, '')
const info = await stat(target)
try {
  if (info.isDirectory()) {
    const files = await walk(target)
    if (files.length === 0) throw new Error(`no files under ${target}`)
    for (const file of files) {
      const rel = relative(target, file).split(sep).join('/')
      await put(`${cleanPrefix}/${rel}`, file)
    }
    console.log(`uploaded ${files.length} files from ${target}`)
  } else {
    await put(`${cleanPrefix}/${basename(target)}`, target)
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}
