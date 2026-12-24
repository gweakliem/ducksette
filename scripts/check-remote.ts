// Probe a URL for the headers DuckDB-Wasm needs: HTTP 206 to Range, CORS for the SPA
// origin, and exposed Content-Range / Accept-Ranges.
// usage: node --experimental-strip-types scripts/check-remote.ts <url> [origin]

const url = process.argv[2]
const origin = process.argv[3] ?? 'http://localhost:3000'
if (!url) {
  console.error('usage: check-remote.ts <url> [origin]')
  process.exit(1)
}

const res = await fetch(url, {
  method: 'GET',
  headers: { Origin: origin, Range: 'bytes=0-1023' },
})

const header = (name: string) => res.headers.get(name)
const checks: Array<[string, boolean, string]> = [
  ['status 206 Partial Content', res.status === 206, `status=${res.status}`],
  ['Access-Control-Allow-Origin', Boolean(header('access-control-allow-origin')), String(header('access-control-allow-origin'))],
  ['Accept-Ranges: bytes', header('accept-ranges') === 'bytes', String(header('accept-ranges'))],
  ['Content-Range', Boolean(header('content-range')), String(header('content-range'))],
  [
    'exposes Content-Range',
    (header('access-control-expose-headers') ?? '').toLowerCase().includes('content-range'),
    String(header('access-control-expose-headers')),
  ],
  [
    'exposes Accept-Ranges',
    (header('access-control-expose-headers') ?? '').toLowerCase().includes('accept-ranges'),
    String(header('access-control-expose-headers')),
  ],
]

await res.body?.cancel()

let ok = true
for (const [name, pass, detail] of checks) {
  if (!pass) ok = false
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  (${detail})`)
}
console.log(ok ? 'all checks passed' : 'some checks failed')
process.exit(ok ? 0 : 1)
