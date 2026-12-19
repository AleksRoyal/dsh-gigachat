import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createFetch, readSseData } from '../src/http.js'
import { collect } from './helpers.js'

function selfSigned() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-gigachat-ca-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' })
  return { cert: join(dir, 'cert.pem'), key: join(dir, 'key.pem') }
}

describe('createFetch with caFile', () => {
  it('trusts the extra CA and streams the body', async () => {
    const { cert, key } = selfSigned()
    const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
      let body = ''
      req.on('data', d => { body += d })
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'x-echo': `${req.method} ${req.headers.authorization} ${body}` })
        res.write('data: {"a":1}\n\n')
        setTimeout(() => res.end('data: [DONE]\n\n'), 10)
      })
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/chat`
    try {
      await expect(createFetch('')(url, { method: 'GET' })).rejects.toThrow()
      const response = await createFetch(cert)(url, { method: 'POST', headers: { authorization: 'Bearer x' }, body: '{"q":1}' })
      expect(response.status).toBe(200)
      expect(response.headers.get('x-echo')).toBe('POST Bearer x {"q":1}')
      expect(await collect(readSseData(response.body!))).toEqual(['{"a":1}', '[DONE]'])
    } finally {
      server.close()
    }
  })
})
