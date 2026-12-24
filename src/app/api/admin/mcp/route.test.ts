/**
 * @jest-environment node
 */
/**
 * HTTP-level tests for the MCP endpoint: the real mcp-handler route, auth wrapper
 * and tools, with only the token verifier and Prisma mocked. Uses the 2025-era
 * Streamable HTTP protocol, which the handler serves statelessly (no initialize needed).
 */
import { Role } from '@prisma/client'
import { POST } from './route'
import { GET as getProtectedResourceMetadata } from '@/app/.well-known/oauth-protected-resource/route'
import { verifyBearerToken } from '@/lib/verify-bearer-token'
import { prisma } from '@/lib/prisma'

jest.mock('@/lib/verify-bearer-token', () => ({ verifyBearerToken: jest.fn() }))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    post: { findMany: jest.fn(), create: jest.fn() },
  },
}))

const ORIGIN = 'https://blog.example'
const MCP_URL = `${ORIGIN}/api/admin/mcp`
const TOKEN = `sa_${'a'.repeat(64)}`

const mockVerifyBearerToken = verifyBearerToken as jest.Mock
const mockPostFindMany = prisma.post.findMany as jest.Mock
const mockPostCreate = prisma.post.create as jest.Mock

let nextId = 1

function rpc(method: string, params: object, authorization?: string) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2025-06-18',
  }
  if (authorization) headers.authorization = authorization
  return POST(
    new Request(MCP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    })
  )
}

/** The JSON-RPC message of a response, sent either as JSON or as one SSE event. */
async function message(response: Response) {
  const text = await response.text()
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const data = text.split('\n').find((line) => line.startsWith('data: '))
    if (!data) throw new Error(`no SSE data in: ${text}`)
    return JSON.parse(data.slice('data: '.length))
  }
  return JSON.parse(text)
}

function useToken(scopes: string[]) {
  mockVerifyBearerToken.mockImplementation(async (header: string) =>
    header === `Bearer ${TOKEN}`
      ? { serviceAccountId: 'sa-1', name: 'Agent', scopes, createdById: 'user-1' }
      : null
  )
}

describe('MCP route over HTTP', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: 'user-1', role: Role.ADMIN })
    mockPostFindMany.mockResolvedValue([])
  })

  it('returns 401 with a WWW-Authenticate challenge when Authorization is missing', async () => {
    const response = await rpc('tools/list', {})

    expect(response.status).toBe(401)
    const challenge = response.headers.get('www-authenticate')
    expect(challenge).toMatch(/^Bearer /)
    expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`)
    expect(mockVerifyBearerToken).not.toHaveBeenCalled()
  })

  it('returns 401 for an invalid token', async () => {
    useToken(['posts:read'])

    const response = await rpc('tools/list', {}, `Bearer sa_${'b'.repeat(64)}`)

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain('invalid_token')
  })

  it('lets a posts:read token list tools and call list_posts', async () => {
    useToken(['posts:read'])

    const list = await message(await rpc('tools/list', {}, `Bearer ${TOKEN}`))
    expect(list.result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      'create_post',
      'delete_post',
      'get_post',
      'list_posts',
      'update_post',
    ])

    mockPostFindMany.mockResolvedValue([
      { id: 'post-1', title: 'Hello', published: false, tags: [{ name: 'ts' }], categories: [] },
    ])
    const call = await message(
      await rpc('tools/call', { name: 'list_posts', arguments: { limit: 5 } }, `Bearer ${TOKEN}`)
    )

    expect(call.result.isError).toBeFalsy()
    expect(JSON.parse(call.result.content[0].text)).toEqual([
      expect.objectContaining({ id: 'post-1', tags: ['ts'] }),
    ])
    expect(mockPostFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 5 }))
  })

  it('returns a tool error for create_post with only posts:read, without writing', async () => {
    useToken(['posts:read'])

    const call = await message(
      await rpc('tools/call', { name: 'create_post', arguments: { title: 'Hi', content: '# Hi' } }, `Bearer ${TOKEN}`)
    )

    expect(call.result.isError).toBe(true)
    expect(call.result.content[0].text).toContain('posts:write')
    expect(mockPostCreate).not.toHaveBeenCalled()
  })
})

describe('/.well-known/oauth-protected-resource', () => {
  const previousSiteUrl = process.env.NEXT_PUBLIC_SITE_URL
  beforeAll(() => {
    process.env.NEXT_PUBLIC_SITE_URL = ORIGIN
  })
  afterAll(() => {
    process.env.NEXT_PUBLIC_SITE_URL = previousSiteUrl
  })

  it('names the MCP endpoint as the resource, with no authorization servers', async () => {
    const response = getProtectedResourceMetadata(new Request(`${ORIGIN}/.well-known/oauth-protected-resource`))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ resource: MCP_URL, authorization_servers: [] })
  })

  it('takes the resource from the configured site URL, not forwarding headers', async () => {
    const response = getProtectedResourceMetadata(
      new Request(`${ORIGIN}/.well-known/oauth-protected-resource`, {
        headers: { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
      })
    )

    expect((await response.json()).resource).toBe(MCP_URL)
  })
})
