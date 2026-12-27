// Apply a bucket CORS policy (S3 PutBucketCors) from a JSON file.
// usage: node --env-file=.env --experimental-strip-types scripts/put-cors.ts [infra/cors.json]
// Works on R2, AWS S3 and other S3-compatible endpoints without installing provider CLIs.
import { readFile } from 'node:fs/promises'
import { bucketUrl, storageConfig } from './lib/storage.ts'

interface CorsRule {
  AllowedOrigins: string[]
  AllowedMethods: string[]
  AllowedHeaders?: string[]
  ExposeHeaders?: string[]
  MaxAgeSeconds?: number
}

const file = process.argv[2] ?? 'infra/cors.json'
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

const cfg = storageConfig({ requirePublicUrl: false })
const res = await cfg.client.fetch(`${bucketUrl(cfg)}?cors`, {
  method: 'PUT',
  body: xml,
  headers: { 'Content-Type': 'application/xml' },
})

if (!res.ok) {
  const body = await res.text()
  console.error(`put-cors failed on ${cfg.provider} (${cfg.endpoint}/${cfg.bucket}): ${res.status} ${body}`)
  if (cfg.provider === 'hf') {
    console.error(
      'Hugging Face Storage Buckets do not expose PutBucketCors through the S3 gateway; ' +
        'configure CORS in the Hub/CDN if your bucket needs it.',
    )
  } else if (cfg.provider === 'gcs') {
    console.error(
      'Cloud Storage S3 interoperability keys must have bucket CORS permissions; ' +
        'you can also set CORS with `gcloud storage buckets update --cors-file`.',
    )
  }
  process.exit(1)
}
console.log(`applied ${rules.length} CORS rule(s) to bucket ${cfg.bucket} (${cfg.provider})`)
