/**
 * Auth and model allowlist for /api/ai/command, using the real `@/lib/auth`.
 * The editor and the AI SDK stream are mocked: only the model choice is checked.
 */
import type { NextRequest } from 'next/server'
import { getServerSession } from 'next-auth'
import { headers } from 'next/headers'
import { Role } from '@prisma/client'
import { createOpenAI } from '@ai-sdk/openai'
import { createUIMessageStream } from 'ai'
import { POST } from './route'
import { verifyBearerToken } from '@/lib/verify-bearer-token'
import { prisma } from '@/lib/prisma'
import { ErrorCode } from '@/lib/errors'

jest.mock('next-auth', () => ({ getServerSession: jest.fn() }))
jest.mock('next/headers', () => ({ headers: jest.fn() }))
jest.mock('@/lib/verify-bearer-token', () => ({ verifyBearerToken: jest.fn() }))
jest.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }))
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }))
jest.mock('ai', () => ({
  createUIMessageStream: jest.fn(() => 'stream'),
  createUIMessageStreamResponse: jest.fn(() => ({ status: 200 })),
  generateObject: jest.fn(),
  streamObject: jest.fn(),
  streamText: jest.fn(),
  tool: jest.fn(),
}))
jest.mock('platejs', () => ({
  createSlateEditor: jest.fn(() => ({ api: { isExpanded: () => false } })),
  nanoid: jest.fn(),
}))
jest.mock('@/components/editor/editor-base-kit', () => ({ BaseEditorKit: [] }))
jest.mock('./prompts', () => ({}))

const mockProvider = jest.fn((modelId: string) => ({ modelId }))

const request = (body: object) => ({ json: async () => body }) as unknown as NextRequest
const body = { ctx: { children: [], selection: null, toolName: 'generate' }, messages: [] }

describe('POST /api/ai/command', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.OPENAI_API_KEY = 'sk-test'
    ;(createOpenAI as jest.Mock).mockReturnValue(mockProvider)
    ;(headers as jest.Mock).mockResolvedValue({ get: () => null })
  })

  afterAll(() => {
    delete process.env.OPENAI_API_KEY
  })

  it('returns 401 without auth, before calling OpenAI', async () => {
    ;(getServerSession as jest.Mock).mockResolvedValue(null)

    const response = await POST(request(body))
    const data = await response.json()

    expect(response.status).toBe(401)
    expect(data.error.code).toBe(ErrorCode.UNAUTHORIZED)
    expect(createOpenAI).not.toHaveBeenCalled()
    expect(createUIMessageStream).not.toHaveBeenCalled()
  })

  it('returns 403 for a token without posts:write', async () => {
    ;(getServerSession as jest.Mock).mockResolvedValue(null)
    ;(headers as jest.Mock).mockResolvedValue({
      get: (name: string) => (name === 'authorization' ? 'Bearer sa_test' : null),
    })
    ;(verifyBearerToken as jest.Mock).mockResolvedValue({
      serviceAccountId: 'sa-1',
      name: 'Reader',
      scopes: ['posts:read'],
      createdById: 'user-1',
    })
    ;(prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: 'user-1',
      email: 'admin@example.com',
      role: Role.ADMIN,
      name: 'Admin',
      image: null,
    })

    const response = await POST(request(body))

    expect(response.status).toBe(403)
    expect(createOpenAI).not.toHaveBeenCalled()
  })

  it('falls back to the default model for an unknown model', async () => {
    ;(getServerSession as jest.Mock).mockResolvedValue({ user: { email: 'admin@example.com', role: Role.ADMIN } })

    const response = await POST(request({ ...body, model: 'anything-the-client-wants' }))

    expect(response.status).toBe(200)
    expect(mockProvider).toHaveBeenCalledWith('gpt-4o-mini')
  })
})
