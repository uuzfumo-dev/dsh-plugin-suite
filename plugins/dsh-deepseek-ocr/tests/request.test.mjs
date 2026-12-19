import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { requestOcr } from '../lib/request.js'

async function readBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks)
}

async function withServer(handler, run) {
  const server = createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch(error => {
      response.destroy(error)
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await run(`http://127.0.0.1:${port}`)
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

function makeRequest(endpoint, overrides = {}) {
  const controller = new AbortController()
  return {
    endpoint: `${endpoint}/v1/tools/ocr`,
    headers: { authorization: 'Bearer test-key' },
    purpose: 'text_recognition',
    bytes: new TextEncoder().encode('file-bytes'),
    fileName: 'doc.pdf',
    mimeType: 'application/pdf',
    timeoutMs: 2_000,
    maxResponseBytes: 1024 * 1024,
    signal: controller.signal,
    controller,
    ...overrides,
  }
}

const success = {
  id: 'ocr-1',
  object: 'ocr.result',
  created: 1762790000,
  purpose: 'text_recognition',
  page_count: 1,
  pages: [{ index: 0, text: 'hello', finish_reason: 'stop' }],
  usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
}

test('success parses keepalive newlines, multipart fields, and request id', async () => {
  await withServer(async (request, response) => {
    const body = await readBody(request)
    const form = await new Response(body, { headers: { 'content-type': request.headers['content-type'] } }).formData()
    assert.equal(form.get('purpose'), 'text_recognition')
    const file = form.get('file')
    assert.equal(file.name, 'doc.pdf')
    assert.equal(Buffer.from(await file.arrayBuffer()).toString(), 'file-bytes')
    assert.equal(request.headers.authorization, 'Bearer test-key')
    response.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'req-1' })
    response.write('\n\n')
    response.end(JSON.stringify(success))
  }, async endpoint => {
    const outcome = await requestOcr(makeRequest(endpoint))
    assert.equal(outcome.kind, 'result')
    assert.equal(outcome.requestId, 'req-1')
    assert.equal(outcome.result.pages[0].text, 'hello')
  })
})

test('401 is classified before reading the body', async () => {
  await withServer((_request, response) => {
    response.writeHead(401, { 'content-type': 'application/json', 'x-ds-request-id': 'req-401' })
    response.end(JSON.stringify({ error: { message: 'rejected', type: 'authentication_error' } }))
  }, async endpoint => {
    const outcome = await requestOcr(makeRequest(endpoint))
    assert.equal(outcome.kind, 'credentials-rejected')
    assert.equal(outcome.requestId, 'req-401')
  })
})

test('documented upload statuses map to distinct codes', async () => {
  const cases = [
    [402, 'insufficient balance', 'OCR_QUOTA_EXHAUSTED'],
    [408, 'upload too slow', 'OCR_UPLOAD_TIMEOUT'],
    [413, 'file is too large: max 100 MiB', 'OCR_FILE_TOO_LARGE'],
    [429, 'too many concurrent recognitions', 'OCR_RATE_LIMITED'],
    [500, 'Internal Server Error', 'OCR_SERVER_ERROR'],
    [503, 'The OCR service is temporarily unavailable. Please try again later.', 'OCR_SERVER_BUSY'],
    [504, 'gateway timeout', 'OCR_REQUEST_TIMEOUT'],
    [404, 'not found', 'OCR_ENDPOINT_NOT_FOUND'],
    [418, 'teapot', 'OCR_REQUEST_REJECTED'],
  ]
  for (const [status, message, code] of cases) {
    await withServer((_request, response) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message, type: 'test_error', code: 'test_code' } }))
    }, async endpoint => {
      const outcome = await requestOcr(makeRequest(endpoint))
      assert.equal(outcome.kind, 'failed', `status ${status}`)
      assert.equal(outcome.code, code, `status ${status}`)
      assert.equal(outcome.status, status)
      assert.match(outcome.diagnostic, new RegExp(String(status)))
    })
  }
})

test('400 messages map to file-specific codes', async () => {
  const cases = [
    ['The file is password-protected and cannot be processed. Remove the password and upload it again.', 'OCR_FILE_PASSWORD_PROTECTED'],
    ['Failed to recognize the file: the file format is not supported', 'OCR_UNSUPPORTED_FILE'],
    ['Failed to recognize the file: the image could not be decoded', 'OCR_FILE_CORRUPT'],
    ['Failed to recognize the file: the document has more than 1000 pages', 'OCR_TOO_MANY_PAGES'],
    ['something else', 'OCR_REQUEST_REJECTED'],
  ]
  for (const [message, code] of cases) {
    await withServer((_request, response) => {
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message } }))
    }, async endpoint => {
      const outcome = await requestOcr(makeRequest(endpoint))
      assert.equal(outcome.code, code, message)
    })
  }
})

test('200 responses carrying an error object are failures', async () => {
  const cases = [
    [{ message: 'OCR did not finish in time', type: 'gateway_timeout_error', code: 'gateway_timeout_error' }, 'OCR_RECOGNITION_TIMEOUT'],
    [{ message: 'The OCR service is temporarily unavailable. Please try again later.', type: 'service_unavailable' }, 'OCR_SERVER_BUSY'],
    [{ message: 'Internal Server Error', type: 'server_error' }, 'OCR_SERVER_ERROR'],
    [{ message: 'Failed to recognize the file: the file format is not supported', type: 'invalid_request_error' }, 'OCR_UNSUPPORTED_FILE'],
    [{ message: 'The file is password-protected and cannot be processed. Remove the password and upload it again.', type: 'invalid_request_error' }, 'OCR_FILE_PASSWORD_PROTECTED'],
    [{ message: 'Failed to recognize the file: the image could not be decoded', type: 'invalid_request_error' }, 'OCR_FILE_CORRUPT'],
    [{ message: 'Failed to recognize the file: the document has more than 1000 pages', type: 'invalid_request_error' }, 'OCR_TOO_MANY_PAGES'],
    [{ message: 'insufficient balance', type: 'insufficient_quota' }, 'OCR_QUOTA_EXHAUSTED'],
    [{ message: 'rate limit reached', type: 'rate_limit_error' }, 'OCR_RATE_LIMITED'],
    [{ message: 'the request is malformed', type: 'invalid_request_error' }, 'OCR_REQUEST_REJECTED'],
    [{ message: 'some other failure', type: 'other' }, 'OCR_RECOGNITION_FAILED'],
  ]
  for (const [error, code] of cases) {
    await withServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error }))
    }, async endpoint => {
      const outcome = await requestOcr(makeRequest(endpoint))
      assert.equal(outcome.kind, 'failed')
      assert.equal(outcome.code, code)
      assert.equal(outcome.status, 200)
    })
  }
})

test('malformed 200 bodies and schema drift are OCR_RESPONSE_INVALID', async () => {
  await withServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('not json')
  }, async endpoint => {
    const outcome = await requestOcr(makeRequest(endpoint))
    assert.equal(outcome.code, 'OCR_RESPONSE_INVALID')
  })
  await withServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ...success, page_count: 2 }))
  }, async endpoint => {
    const outcome = await requestOcr(makeRequest(endpoint))
    assert.equal(outcome.code, 'OCR_RESPONSE_INVALID')
    assert.match(outcome.diagnostic, /page_count/)
  })
})

test('response over maxResponseBytes is classified', async () => {
  await withServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(success))
  }, async endpoint => {
    const outcome = await requestOcr(makeRequest(endpoint, { maxResponseBytes: 10 }))
    assert.equal(outcome.code, 'OCR_RESPONSE_TOO_LARGE')
  })
})

test('client deadline becomes OCR_REQUEST_TIMEOUT', async () => {
  await withServer(() => {
    // Never answer; the request's own deadline must settle the outcome.
  }, async endpoint => {
    const outcome = await requestOcr(makeRequest(endpoint, { timeoutMs: 60 }))
    assert.equal(outcome.kind, 'failed')
    assert.equal(outcome.code, 'OCR_REQUEST_TIMEOUT')
  })
})

test('a withdrawn credential becomes revoked, not a timeout', async () => {
  await withServer(() => {}, async endpoint => {
    const revoked = new AbortController()
    const request = makeRequest(endpoint, { revoked: revoked.signal, timeoutMs: 5_000 })
    setTimeout(() => revoked.abort(), 20)
    const outcome = await requestOcr(request)
    assert.equal(outcome.kind, 'revoked')
  })
})

test('caller cancellation escapes as AbortError', async () => {
  await withServer(() => {}, async endpoint => {
    const request = makeRequest(endpoint, { timeoutMs: 5_000 })
    setTimeout(() => request.controller.abort(), 20)
    await assert.rejects(() => requestOcr(request), error => error.name === 'AbortError')
  })
})

test('transport failure becomes OCR_SERVICE_UNAVAILABLE with its cause', async () => {
  const outcome = await requestOcr(makeRequest('http://127.0.0.1:1', {
    fetchImpl: async () => {
      throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') })
    },
  }))
  assert.equal(outcome.kind, 'failed')
  assert.equal(outcome.code, 'OCR_SERVICE_UNAVAILABLE')
  assert.match(outcome.diagnostic, /ECONNREFUSED/)
})
