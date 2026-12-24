/**
 * Auth and model allowlist for /api/ai/copilot, using the real `@/lib/auth`.
 */
import type { NextRequest } from 'next/server'
import { getServerSession } from 'next-auth'
import { headers } from 'next/headers'
import { Role } from '@prisma/client'
import { createOpenAI } from '@ai-sdk/openai'
import { generateText } from 'ai'
import { POST } from './route'
import { verifyBearerToken } from '@/lib/verify-bearer-token'
import { prisma } from '@/lib/prisma'
import { ErrorCode } from '@/lib/errors'

jest.mock('next-auth', () => ({ getServerSession: jest.fn() }))
jest.mock('next/headers', () => ({ headers: jest.fn() }))
jest.mock('@/lib/verify-bearer-token', () => ({ verifyBearerToken: jest.fn() }))
jest.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }))
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }))
jest.mock('ai', () => ({ generateText: jest.fn() }))

const mockProvider = jest.fn((modelId: string) => ({ modelId }))
const mockGenerateText = generateText as jest.Mock

const request = (body: object) => ({ json: async () => body, signal: undefined }) as unknown as NextRequest

describe('POST /api/ai/copilot', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.OPENAI_API_KEY = 'sk-test'
    ;(createOpenAI as jest.Mock).mockReturnValue(mockProvider)
    mockGenerateText.mockResolvedValue({ text: 'continued.' })
    ;(headers as jest.Mock).mockResolvedValue({ get: () => null })
  })

  afterAll(() => {
    delete process.env.OPENAI_API_KEY
  })

  it('returns 401 without auth, before calling OpenAI', async () => {
    ;(getServerSession as jest.Mock).mockResolvedValue(null)

    const response = await POST(request({ prompt: 'Hello' }))
    const data = await response.json()

    expect(response.status).toBe(401)
    expect(data.error.code).toBe(ErrorCode.UNAUTHORIZED)
    expect(createOpenAI).not.toHaveBeenCalled()
    expect(mockGenerateText).not.toHaveBeenCalled()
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

    const response = await POST(request({ prompt: 'Hello' }))
    const data = await response.json()

    expect(response.status).toBe(403)
    expect(data.error.code).toBe(ErrorCode.FORBIDDEN)
    expect(mockGenerateText).not.toHaveBeenCalled()
  })

  describe('with an admin session', () => {
    beforeEach(() => {
      ;(getServerSession as jest.Mock).mockResolvedValue({ user: { email: 'admin@example.com', role: Role.ADMIN } })
    })

    it('falls back to the default model for an unknown model', async () => {
      const response = await POST(request({ prompt: 'Hello', model: 'gpt-4-32k-very-expensive' }))

      expect(response.status).toBe(200)
      expect(mockProvider).toHaveBeenCalledWith('gpt-4o-mini')
      expect(mockGenerateText).toHaveBeenCalledWith(expect.objectContaining({ model: { modelId: 'gpt-4o-mini' } }))
    })

    it('uses an allowlisted model, with or without the openai/ prefix the UI sends', async () => {
      await POST(request({ prompt: 'Hello', model: 'openai/gpt-4.1-mini' }))
      expect(mockProvider).toHaveBeenLastCalledWith('gpt-4.1-mini')

      await POST(request({ prompt: 'Hello', model: 'o3-mini' }))
      expect(mockProvider).toHaveBeenLastCalledWith('o3-mini')
    })

    it('rejects non-OpenAI models from the UI list', async () => {
      await POST(request({ prompt: 'Hello', model: 'google/gemini-2.5-pro' }))

      expect(mockProvider).toHaveBeenCalledWith('gpt-4o-mini')
    })
  })
})
