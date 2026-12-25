// Apply a bucket CORS policy (S3 PutBucketCors) from a JSON file.
// usage: node --env-file=.env --experimental-strip-types scripts/put-cors.ts [infra/r2-cors.json]
// Works on R2 (and S3-compatible endpoints) without installing wrangler.
import { readFile } from 'node:fs/promises'
import { AwsClient } from 'aws4fetch'

const env = (k: string): string => {
  const v = process.env[k]
  if (!v) throw new Error(`missing env var ${k}`)
  return v
}

interface CorsRule {
  AllowedOrigins: string[]
  AllowedMethods: string[]
  AllowedHeaders?: string[]
  ExposeHeaders?: string[]
  MaxAgeSeconds?: number
}

const file = process.argv[2] ?? 'infra/r2-cors.json'
const { rules } = JSON.parse(await readFile(file, 'utf8')) as { rules: CorsRule[] }
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const xml =
  '<CORSConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
  rules
    .map((r) => {
      const tags: string[] = []
      for (const o of r.AllowedOrigins) tags.push(`<AllowedOrigin>${escape(o)}</AllowedOrigin>`)
      for (const m of r.AllowedMethods) tags.push(`<AllowedMethod>${escape(m)}</AllowedMethod>`)
      for (const h of r.AllowedHeaders ?? []) tags.push(`<AllowedHeader>${escape(h)}</AllowedHeader>`)
      for (const h of r.ExposeHeaders ?? []) tags.push(`<ExposeHeader>${escape(h)}</ExposeHeader>`)
      if (r.MaxAgeSeconds != null) tags.push(`<MaxAgeSeconds>${r.MaxAgeSeconds}</MaxAgeSeconds>`)
      return `<CORSRule>${tags.join('')}</CORSRule>`
    })
    .join('') +
  '</CORSConfiguration>'

const accountId = env('R2_ACCOUNT_ID')
const bucket = env('R2_BUCKET')
const endpoint = (process.env.R2_ENDPOINT ?? `https://${accountId}.r2.cloudflarestorage.com`).replace(/\/+$/, '')

const client = new AwsClient({
  accessKeyId: env('R2_ACCESS_KEY_ID'),
  secretAccessKey: env('R2_SECRET_ACCESS_KEY'),
  service: 's3',
  region: 'auto',
})

const res = await client.fetch(`${endpoint}/${bucket}?cors`, {
  method: 'PUT',
  body: xml,
  headers: { 'Content-Type': 'application/xml' },
})

if (!res.ok) {
  console.error(`put-cors failed: ${res.status} ${await res.text()}`)
  process.exit(1)
}
console.log(`applied ${rules.length} CORS rule(s) to bucket ${bucket}`)
