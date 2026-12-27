// Upload a local file or a directory tree to the configured S3-compatible bucket.
// usage: upload-data.ts <local-file-or-dir> [key-prefix]
//   file -> <prefix>/<basename>
//   dir  -> <prefix>/<relative path under dir>

import { uploadPath } from './lib/storage.ts'

const [target, prefix = 'taxi'] = process.argv.slice(2)
if (!target) {
  console.error('usage: upload-data.ts <local-file-or-dir> [key-prefix]')
  process.exit(1)
}

try {
  await uploadPath(target, prefix, console.log)
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}
