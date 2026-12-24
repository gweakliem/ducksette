import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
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

const [file, prefix = 'taxi'] = process.argv.slice(2)
if (!file) {
  console.error('usage: upload-data.ts <local-file> [key-prefix]')
  process.exit(1)
}

const key = `${prefix.replace(/\/+$/, '')}/${basename(file)}`
const body = await readFile(file)
const { size } = await stat(file)

const client = new AwsClient({
  accessKeyId: env('R2_ACCESS_KEY_ID'),
  secretAccessKey: env('R2_SECRET_ACCESS_KEY'),
  service: 's3',
  region: 'auto',
})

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
  console.error(`upload failed: ${res.status} ${await res.text()}`)
  process.exit(1)
}
console.log(`uploaded ${file} (${size} bytes) -> ${publicBase}/${key}`)
