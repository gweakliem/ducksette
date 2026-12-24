// Minimal static Range server for local development and the spike measurement.
// Supports GET/HEAD, byte ranges (206), CORS (GitHub Pages origin is a wildcard),
// and Timing-Allow-Origin so the browser exposes transferSize to the page.
// usage: node --experimental-strip-types scripts/serve-data.ts [dir] [port]

import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve, sep } from 'node:path'

const root = resolve(process.argv[2] ?? 'data')
const port = Number(process.argv[3] ?? 8787)

const TYPES: Record<string, string> = {
  '.parquet': 'application/octet-stream',
  '.ducklake': 'application/octet-stream',
  '.json': 'application/json',
  '.csv': 'text/csv',
}

let bytesSent = 0
let requests = 0

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${port}`)
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.(\/|\\|$))+/, '')
  const file = join(root, rel)

  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Range, If-Match, If-None-Match')
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges, ETag')
  res.setHeader('Timing-Allow-Origin', '*')

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' })
    res.end()
    return
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end()
    return
  }

  if (url.pathname === '/__stats') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ requests, bytesSent }))
    return
  }
  if (url.pathname === '/__stats/reset') {
    bytesSent = 0
    requests = 0
    res.writeHead(204).end()
    return
  }

  if (!file.startsWith(root + sep) && file !== root) {
    res.writeHead(403).end()
    return
  }

  let size: number
  try {
    const s = await stat(file)
    if (!s.isFile()) throw new Error('not a file')
    size = s.size
  } catch {
    res.writeHead(404).end()
    return
  }

  const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
  const range = req.headers.range
  const base: Record<string, string | number> = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    ETag: `"${size.toString(16)}"`,
  }

  let start = 0
  let end = size - 1
  let status = 200
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
    if (!m || (m[1] === '' && m[2] === '')) {
      res.writeHead(416, { ...base, 'Content-Range': `bytes */${size}` }).end()
      return
    }
    if (m[1] === '') {
      start = Math.max(0, size - Number(m[2]))
    } else {
      start = Number(m[1])
      end = m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]))
    }
    if (start > end || start >= size) {
      res.writeHead(416, { ...base, 'Content-Range': `bytes */${size}` }).end()
      return
    }
    status = 206
    base['Content-Range'] = `bytes ${start}-${end}/${size}`
  }

  const length = end - start + 1
  base['Content-Length'] = length
  requests++
  console.log(`${req.method} ${url.pathname} range=${range ?? '-'} -> ${status} ${length} bytes`)
  res.writeHead(status, base)
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  bytesSent += length
  createReadStream(file, { start, end }).pipe(res)
})

server.listen(port, () => {
  console.log(`serving ${root} on http://localhost:${port} (Range + CORS + Timing-Allow-Origin)`)
})
