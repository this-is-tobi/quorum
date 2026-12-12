/** A fake server for the few tests that read a streamed reply through the real `fetch`: the one module that uses `node:http`. */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createServer } from 'node:http'
import type { FakeReply, FakeRequest } from './github.ts'

/** The most bytes of a request body a fake JSON server reads: a request over it is dropped. */
const MAX_REQUEST_BYTES = 16 * 1024 * 1024

/**
 * A server on 127.0.0.1, port 0, that hands every request to `handle` and writes with no delay. A handler that
 * throws destroys its connection. `close()` ends every connection, then the server.
 */
export async function fakeServer(
  handle: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
): Promise<{ readonly url: string, readonly close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    Promise.resolve()
      .then(async () => handle(request, response))
      .catch(() => response.destroy())
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => {
        server.close(error => error
          ? reject(error)
          : resolve())
      })
    },
  }
}

/** The whole body of a request, read under `MAX_REQUEST_BYTES`: a body over it throws. */
async function readBody(incoming: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of incoming as AsyncIterable<Buffer>) {
    bytes += chunk.byteLength
    if (bytes > MAX_REQUEST_BYTES) throw new Error('request body over 16 MiB')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** A reply on the wire: JSON when it has a body, with the headers it names and no `date` of the server's own, or the connection dropped. */
function writeReply(incoming: IncomingMessage, response: ServerResponse, reply: FakeReply): void {
  if ('drop' in reply) {
    incoming.socket.destroy()
    return
  }
  response.sendDate = false
  const headers = {
    ...reply.body === undefined
      ? {}
      : { 'content-type': 'application/json; charset=utf-8' },
    ...reply.headers,
  }
  response.writeHead(reply.status, Object.fromEntries(Object.entries(headers).filter((entry): entry is [string, string] => entry[1] !== undefined)))
  response.end(reply.body === undefined
    ? undefined
    : JSON.stringify(reply.body))
}

/**
 * A fake server on 127.0.0.1 that speaks JSON: each request is read, its body under a 16 MiB bound and parsed when there is one
 * (a body that is no JSON is answered with a 400), and handed to `handle` with the server's own origin, and the reply it gives is
 * written. The one place a `FakeRequest` and a `FakeReply` meet `node:http`.
 */
export async function fakeJsonServer(
  handle: (request: FakeRequest, origin: string) => FakeReply | Promise<FakeReply>,
): Promise<{ readonly url: string, readonly close: () => Promise<void> }> {
  let origin = ''
  const server = await fakeServer(async (incoming, response) => {
    const text = await readBody(incoming)
    let body: unknown
    try {
      body = text === ''
        ? undefined
        : JSON.parse(text)
    } catch {
      writeReply(incoming, response, {
        status: 400,
        body: { message: 'Problems parsing JSON' },
      })
      return
    }
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (value !== undefined) {
        headers[name] = Array.isArray(value)
          ? value.join(', ')
          : value
      }
    }
    const reply = await handle({
      method: incoming.method ?? 'GET',
      path: incoming.url ?? '/',
      headers,
      body,
    }, origin)
    writeReply(incoming, response, reply)
  })
  origin = server.url
  return server
}
