import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../../setup/msw-handlers'
import {
  GRAPH_BATCH_TIMEOUT_MS,
  GRAPH_REQUEST_TIMEOUT_MS,
  GraphClient,
  MAX_COLLECTION_PAGES,
  createGraphClient,
  validateGraphNextLink,
} from '@/lib/graph/client'

// Mock the auth module
vi.mock('@/lib/auth/authUtils', () => ({
  assertActiveAccountMatches: vi.fn(),
  getAccessToken: vi.fn().mockResolvedValue('mock-access-token'),
}))

const GRAPH_BASE = 'https://graph.microsoft.com'

describe('GraphClient', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('constructor', () => {
    it('uses global environment by default', () => {
      const client = new GraphClient()
      // The baseUrl is private, so we test indirectly through requests
      expect(client).toBeDefined()
    })

  })

  describe('get', () => {
    it('requires the confirmed active account before requests', async () => {
      const auth = await import('@/lib/auth/authUtils')
      server.use(http.get(`${GRAPH_BASE}/beta/test`, () => HttpResponse.json({})))
      const client = new GraphClient({ tenantId: 'tenant-123', homeAccountId: 'home-account-123' })

      await client.get('/test')

      expect(auth.assertActiveAccountMatches).toHaveBeenCalledWith('tenant-123', 'home-account-123')
    })

    it('makes GET request with correct headers', async () => {
      let capturedHeaders: Headers | undefined

      server.use(
        http.get(`${GRAPH_BASE}/beta/test`, ({ request }) => {
          capturedHeaders = new Headers(request.headers)
          return HttpResponse.json({ data: 'test' })
        })
      )

      const client = new GraphClient()
      await client.get('/test')

      expect(capturedHeaders!.get('Authorization')).toBe('Bearer mock-access-token')
      expect(capturedHeaders!.get('Content-Type')).toBe('application/json')
    })

    it('returns parsed JSON response', async () => {
      server.use(
        http.get(`${GRAPH_BASE}/beta/users`, () => {
          return HttpResponse.json({ id: '123', displayName: 'Test User' })
        })
      )

      const client = new GraphClient()
      const result = await client.get<{ id: string; displayName: string }>('/users')

      expect(result).toEqual({ id: '123', displayName: 'Test User' })
    })

    it('uses beta version by default', async () => {
      let requestUrl = ''

      server.use(
        http.get(`${GRAPH_BASE}/beta/endpoint`, ({ request }) => {
          requestUrl = request.url
          return HttpResponse.json({})
        })
      )

      const client = new GraphClient()
      await client.get('/endpoint')

      expect(requestUrl).toBe(`${GRAPH_BASE}/beta/endpoint`)
    })

    it('can use v1.0 version', async () => {
      let requestUrl = ''

      server.use(
        http.get(`${GRAPH_BASE}/v1.0/endpoint`, ({ request }) => {
          requestUrl = request.url
          return HttpResponse.json({})
        })
      )

      const client = new GraphClient()
      await client.get('/endpoint', 'v1.0')

      expect(requestUrl).toBe(`${GRAPH_BASE}/v1.0/endpoint`)
    })

    it('throws error on non-OK response', async () => {
      server.use(
        http.get(`${GRAPH_BASE}/beta/error`, () => {
          return HttpResponse.json(
            { error: { code: 'NotFound', message: 'Resource not found' } },
            { status: 404 }
          )
        })
      )

      const client = new GraphClient()

      await expect(client.get('/error')).rejects.toThrow('Resource not found')
    })

    it('includes status code in error', async () => {
      server.use(
        http.get(`${GRAPH_BASE}/beta/forbidden`, () => {
          return HttpResponse.json(
            { error: { code: 'Forbidden', message: 'Access denied' } },
            { status: 403 }
          )
        })
      )

      const client = new GraphClient()

      try {
        await client.get('/forbidden')
        expect.fail('Should have thrown')
      } catch (error) {
        expect((error as Error & { status: number }).status).toBe(403)
      }
    })
  })

  describe('getCollection', () => {
    it('returns array of items from value property', async () => {
      server.use(
        http.get(`${GRAPH_BASE}/beta/groups`, () => {
          return HttpResponse.json({
            value: [
              { id: '1', displayName: 'Group 1' },
              { id: '2', displayName: 'Group 2' },
            ],
          })
        })
      )

      const client = new GraphClient()
      const results = await client.getCollection<{ id: string; displayName: string }>('/groups')

      expect(results).toHaveLength(2)
      expect(results[0].displayName).toBe('Group 1')
      expect(results[1].displayName).toBe('Group 2')
    })

    it('handles pagination with @odata.nextLink', async () => {
      let requestCount = 0

      server.use(
        http.get(`${GRAPH_BASE}/beta/groups`, () => {
          requestCount++
          if (requestCount === 1) {
            return HttpResponse.json({
              value: [{ id: '1' }],
              '@odata.nextLink': `${GRAPH_BASE}/beta/groups?$skiptoken=page2`,
            })
          }
          return HttpResponse.json({
            value: [{ id: '2' }],
          })
        })
      )

      const client = new GraphClient()
      const results = await client.getCollection<{ id: string }>('/groups')

      expect(requestCount).toBe(2)
      expect(results).toHaveLength(2)
      expect(results.map(r => r.id)).toEqual(['1', '2'])
    })

    it('handles empty collections', async () => {
      server.use(
        http.get(`${GRAPH_BASE}/beta/empty`, () => {
          return HttpResponse.json({ value: [] })
        })
      )

      const client = new GraphClient()
      const results = await client.getCollection('/empty')

      expect(results).toEqual([])
    })
  })

  describe('post', () => {
    it('sends POST request with JSON body', async () => {
      let capturedBody: unknown = null

      server.use(
        http.post(`${GRAPH_BASE}/beta/groups`, async ({ request }) => {
          capturedBody = await request.json()
          return HttpResponse.json({ id: 'new-group-id' }, { status: 201 })
        })
      )

      const client = new GraphClient()
      const data = { displayName: 'New Group', mailEnabled: false }
      await client.post('/groups', data)

      expect(capturedBody).toEqual(data)
    })

    it('returns created resource', async () => {
      server.use(
        http.post(`${GRAPH_BASE}/beta/groups`, () => {
          return HttpResponse.json(
            { id: 'created-id', displayName: 'Created Group' },
            { status: 201 }
          )
        })
      )

      const client = new GraphClient()
      const result = await client.post<{ id: string; displayName: string }>(
        '/groups',
        { displayName: 'Created Group' }
      )

      expect(result.id).toBe('created-id')
      expect(result.displayName).toBe('Created Group')
    })

    it('throws on error response', async () => {
      server.use(
        http.post(`${GRAPH_BASE}/beta/groups`, () => {
          return HttpResponse.json(
            { error: { code: 'BadRequest', message: 'Invalid request body' } },
            { status: 400 }
          )
        })
      )

      const client = new GraphClient()

      await expect(client.post('/groups', {})).rejects.toThrow('Invalid request body')
    })
  })

  describe('patch', () => {
    it('sends PATCH request with JSON body', async () => {
      let capturedMethod = ''
      let capturedBody: unknown = null

      server.use(
        http.patch(`${GRAPH_BASE}/beta/groups/123`, async ({ request }) => {
          capturedMethod = request.method
          capturedBody = await request.json()
          return HttpResponse.json({ id: '123', displayName: 'Updated' })
        })
      )

      const client = new GraphClient()
      await client.patch('/groups/123', { displayName: 'Updated' })

      expect(capturedMethod).toBe('PATCH')
      expect(capturedBody).toEqual({ displayName: 'Updated' })
    })

    it('returns updated resource', async () => {
      server.use(
        http.patch(`${GRAPH_BASE}/beta/groups/456`, () => {
          return HttpResponse.json({ id: '456', displayName: 'New Name' })
        })
      )

      const client = new GraphClient()
      const result = await client.patch<{ id: string; displayName: string }>(
        '/groups/456',
        { displayName: 'New Name' }
      )

      expect(result.displayName).toBe('New Name')
    })
  })

  describe('batch', () => {
    it('records only batches dispatched after authentication', async () => {
      const onDispatch = vi.fn()
      const client = new GraphClient(undefined, onDispatch)
      server.use(http.post(`${GRAPH_BASE}/beta/$batch`, () => HttpResponse.json({ responses: [] })))
      await client.batch([])
      expect(onDispatch).not.toHaveBeenCalled()
      const requests = [{ id: '1', method: 'POST' as const, url: '/groups' }]
      await client.batch(requests)
      expect(onDispatch).toHaveBeenCalledExactlyOnceWith(requests)
      const auth = await import('@/lib/auth/authUtils')
      vi.mocked(auth.getAccessToken).mockRejectedValueOnce(new Error('Session expired'))
      await expect(client.batch(requests)).rejects.toThrow('Session expired')
      expect(onDispatch).toHaveBeenCalledTimes(1)
    })

    it('submits the batch request once and does not retry the whole request on transport errors', async () => {
      let requestCount = 0

      server.use(
        http.post(`${GRAPH_BASE}/beta/$batch`, () => {
          requestCount++
          return HttpResponse.json(
            { error: { code: 'ServiceUnavailable', message: 'Try again later' } },
            { status: 503 }
          )
        })
      )

      const client = new GraphClient()

      await expect(
        client.batch([
          {
            id: '1',
            method: 'POST',
            url: '/groups',
            body: { displayName: 'Test Group' },
            headers: { 'Content-Type': 'application/json' },
          },
        ])
      ).rejects.toThrow('Try again later')

      expect(requestCount).toBe(1)
    })
  })

  describe('delete', () => {
    it('sends DELETE request', async () => {
      let capturedMethod = ''

      server.use(
        http.delete(`${GRAPH_BASE}/beta/groups/789`, ({ request }) => {
          capturedMethod = request.method
          return new HttpResponse(null, { status: 204 })
        })
      )

      const client = new GraphClient()
      await client.delete('/groups/789')

      expect(capturedMethod).toBe('DELETE')
    })

    it('handles 204 No Content response', async () => {
      server.use(
        http.delete(`${GRAPH_BASE}/beta/groups/123`, () => {
          return new HttpResponse(null, { status: 204 })
        })
      )

      const client = new GraphClient()
      const result = await client.delete('/groups/123')

      expect(result).toEqual({})
    })

    it('throws on error response', async () => {
      server.use(
        http.delete(`${GRAPH_BASE}/beta/groups/999`, () => {
          return HttpResponse.json(
            { error: { code: 'Forbidden', message: 'Insufficient permissions to delete group' } },
            { status: 403 }
          )
        })
      )

      const client = new GraphClient()

      await expect(client.delete('/groups/999')).rejects.toThrow('Insufficient permissions to delete group')
    })

    it('treats 404 as success (idempotent delete)', async () => {
      server.use(
        http.delete(`${GRAPH_BASE}/beta/groups/already-deleted`, () => {
          return HttpResponse.json(
            { error: { code: 'NotFound', message: 'Group not found' } },
            { status: 404 }
          )
        })
      )

      const client = new GraphClient()
      // Should not throw - 404 is treated as success (resource already deleted)
      const result = await client.delete('/groups/already-deleted')
      expect(result).toBeUndefined()
    })
  })

  describe('error handling', () => {
    it('handles malformed error response', async () => {
      server.use(
        http.get(`${GRAPH_BASE}/beta/malformed`, () => {
          // Use 400 to avoid retry logic (only 429 and 5xx are retried)
          return new HttpResponse('Not JSON', { status: 400 })
        })
      )

      const client = new GraphClient()

      await expect(client.get('/malformed')).rejects.toThrow('Graph API error: 400')
    })

    it('handles network errors via retry logic', async () => {
      let callCount = 0

      server.use(
        http.get(`${GRAPH_BASE}/beta/retry-test`, () => {
          callCount++
          if (callCount < 2) {
            return HttpResponse.json(
              { error: { message: 'Service unavailable' } },
              { status: 503 }
            )
          }
          return HttpResponse.json({ success: true })
        })
      )

      const client = new GraphClient()
      const result = await client.get<{ success: boolean }>('/retry-test')

      expect(result.success).toBe(true)
      expect(callCount).toBe(2)
    })
  })

  describe('getCollection pagination safety', () => {
    it.each([
      ['off-origin host', 'https://evil.example/beta/groups?$skiptoken=2'],
      ['http scheme downgrade', 'http://graph.microsoft.com/beta/groups?$skiptoken=2'],
      ['prefix-spoofed host', 'https://graph.microsoft.com.evil.example/beta/groups?$skiptoken=2'],
      ['embedded credentials', 'https://user:pass@graph.microsoft.com/beta/groups?$skiptoken=2'],
      ['malformed URL', 'not-a-valid-url'],
    ])('rejects %s in @odata.nextLink without following it', async (_label, badNextLink) => {
      let requestCount = 0
      const evilRequests: string[] = []

      server.use(
        http.get(`${GRAPH_BASE}/beta/groups`, () => {
          requestCount++
          return HttpResponse.json({
            value: [{ id: '1' }],
            '@odata.nextLink': badNextLink,
          })
        }),
        http.get('https://evil.example/*', ({ request }) => {
          evilRequests.push(request.url)
          return HttpResponse.json({ value: [] })
        })
      )

      const client = new GraphClient()
      await expect(client.getCollection('/groups')).rejects.toThrow(/@odata\.nextLink/)
      expect(requestCount).toBe(1)
      expect(evilRequests).toHaveLength(0)
    })

    it('accepts a valid Graph @odata.nextLink preserving query parameters', () => {
      const next = `${GRAPH_BASE}/beta/groups?$skiptoken=abc%2B123&%24top=100`
      expect(validateGraphNextLink(next)).toBe(next)
      expect(MAX_COLLECTION_PAGES).toBeGreaterThanOrEqual(100)
    })

    it('allows pagination up to maxPages when the final page has no @odata.nextLink', async () => {
      let page = 0
      server.use(
        http.get(`${GRAPH_BASE}/beta/groups`, () => {
          page++
          return HttpResponse.json({
            value: [{ id: String(page) }],
            ...(page < 2 ? { '@odata.nextLink': `${GRAPH_BASE}/beta/groups?$skiptoken=p${page + 1}` } : {}),
          })
        })
      )

      const client = new GraphClient()
      const results = await client.getCollection<{ id: string }>('/groups', 'beta', 2)

      expect(page).toBe(2)
      expect(results.map(r => r.id)).toEqual(['1', '2'])
    })

    it('throws when @odata.nextLink exceeds maxPages without fetching an extra page', async () => {
      let page = 0
      server.use(
        http.get(`${GRAPH_BASE}/beta/groups`, () => {
          page++
          return HttpResponse.json({
            value: [{ id: String(page) }],
            '@odata.nextLink': `${GRAPH_BASE}/beta/groups?$skiptoken=p${page + 1}`,
          })
        })
      )

      const client = new GraphClient()
      await expect(client.getCollection('/groups', 'beta', 3)).rejects.toThrow(
        /exceeded maximum of 3 pages/
      )
      expect(page).toBe(3)
    })
  })

  describe('request timeouts', () => {
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('attaches AbortSignal.timeout to GET, DELETE, and $batch requests', async () => {
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({ ok: true }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(Response.json({ responses: [] }))

      const client = new GraphClient()
      await client.get('/organization')
      await client.delete('/groups/123')
      await client.batch([{ id: '1', method: 'GET', url: '/organization' }])

      expect(timeoutSpy).toHaveBeenNthCalledWith(1, GRAPH_REQUEST_TIMEOUT_MS)
      expect(timeoutSpy).toHaveBeenNthCalledWith(2, GRAPH_REQUEST_TIMEOUT_MS)
      expect(timeoutSpy).toHaveBeenNthCalledWith(3, GRAPH_BATCH_TIMEOUT_MS)

      for (const call of fetchSpy.mock.calls) {
        expect(call[1]?.signal).toBeInstanceOf(AbortSignal)
      }
    })

    it('retries a GET request after a TimeoutError and recovers on the next attempt', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const timeoutError = new DOMException('The operation timed out.', 'TimeoutError')
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
        .mockRejectedValueOnce(timeoutError)
        .mockResolvedValueOnce(Response.json({ recovered: true }))

      const client = new GraphClient()
      client.setExecutionControls({ wait: vi.fn(async () => 'completed' as const) })

      await expect(client.get<{ recovered: boolean }>('/organization')).resolves.toEqual({
        recovered: true,
      })
      expect(fetchSpy).toHaveBeenCalledTimes(2)
      expect(fetchSpy.mock.calls[0][1]?.signal).not.toBe(fetchSpy.mock.calls[1][1]?.signal)
    })

    it('treats a TimeoutError on POST create as outcome-unknown and verifies tenant state', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const timeoutError = new DOMException('The operation timed out.', 'TimeoutError')
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
        .mockRejectedValueOnce(timeoutError)
        .mockResolvedValueOnce(
          Response.json({ value: [{ id: 'g-timeout-1', displayName: '[IHD] Group Timeout' }] })
        )

      const client = new GraphClient()
      client.setExecutionControls({ wait: vi.fn(async () => 'completed' as const) })

      const created = await client.post<{ id: string }>(
        '/groups',
        { displayName: '[IHD] Group Timeout' },
        'v1.0'
      )

      expect(created.id).toBe('g-timeout-1')
      expect(fetchSpy).toHaveBeenCalledTimes(2)
    })
  })

  describe('createGraphClient', () => {
    it('creates client with default environment', () => {
      const client = createGraphClient()
      expect(client).toBeInstanceOf(GraphClient)
    })

    it('requests DeviceManagementCloudCA.ReadWrite.All only for Cloud PKI CA endpoints', async () => {
      const auth = await import('@/lib/auth/authUtils')
      vi.mocked(auth.getAccessToken).mockClear()
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ value: [] }))

      const client = new GraphClient()
      await client.getCollection('/deviceManagement/cloudCertificationAuthority')
      expect(auth.getAccessToken).toHaveBeenCalledWith(['DeviceManagementCloudCA.ReadWrite.All'])

      vi.mocked(auth.getAccessToken).mockClear()
      await client.getCollection('/deviceManagement/deviceConfigurations')
      expect(auth.getAccessToken).toHaveBeenCalledWith()
    })
  })
})
