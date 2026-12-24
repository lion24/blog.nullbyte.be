/**
 * Scope enforcement for POST /api/admin/posts, using the real `@/lib/auth`
 * with a service-account bearer token.
 */
import { NextRequest } from 'next/server'
import { getServerSession } from 'next-auth'
import { headers } from 'next/headers'
import { Role } from '@prisma/client'
import { POST } from './route'
import { prisma } from '@/lib/prisma'
import { verifyBearerToken } from '@/lib/verify-bearer-token'
import { generateUniqueSlug } from '@/lib/slug'
import { resolveCategoryIds, resolveTagIds } from '@/lib/post-relations'
import { ErrorCode } from '@/lib/errors'

jest.mock('next-auth', () => ({ getServerSession: jest.fn() }))
jest.mock('next/headers', () => ({ headers: jest.fn() }))
jest.mock('@/lib/verify-bearer-token', () => ({ verifyBearerToken: jest.fn() }))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    post: { create: jest.fn() },
  },
}))
jest.mock('@/lib/slug', () => ({ generateUniqueSlug: jest.fn() }))
jest.mock('@/lib/post-relations', () => ({
  resolveTagIds: jest.fn(),
  resolveCategoryIds: jest.fn(),
}))

const mockUserFindUnique = prisma.user.findUnique as jest.Mock
const mockPostCreate = prisma.post.create as jest.Mock

function useBearerToken(scopes: string[]) {
  ;(getServerSession as jest.Mock).mockResolvedValue(null)
  ;(headers as jest.Mock).mockResolvedValue({
    get: (name: string) => (name === 'authorization' ? 'Bearer sa_test' : null),
  })
  ;(verifyBearerToken as jest.Mock).mockResolvedValue({
    serviceAccountId: 'sa-1',
    name: 'Agent',
    scopes,
    createdById: 'user-1',
  })
  mockUserFindUnique.mockResolvedValue({
    id: 'user-1',
    email: 'admin@example.com',
    role: Role.ADMIN,
    name: 'Admin',
    image: null,
  })
}

function postRequest(body: object) {
  return { json: async () => body } as NextRequest
}

describe('POST /api/admin/posts scope enforcement', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(generateUniqueSlug as jest.Mock).mockResolvedValue('my-post')
    ;(resolveTagIds as jest.Mock).mockResolvedValue([])
    ;(resolveCategoryIds as jest.Mock).mockResolvedValue([])
    mockPostCreate.mockResolvedValue({ id: 'post-1', title: 'My post', published: false })
  })

  it('rejects a drafts-only token creating a published post, before any write', async () => {
    useBearerToken(['posts:read', 'posts:write'])

    const response = await POST(postRequest({ title: 'My post', content: '# Hi', published: true, tags: ['new'] }))
    const data = await response.json()

    expect(response.status).toBe(403)
    expect(data.error.code).toBe(ErrorCode.FORBIDDEN)
    expect(data.error.message).toContain('posts:publish')
    expect(mockPostCreate).not.toHaveBeenCalled()
    expect(resolveTagIds).not.toHaveBeenCalled()
  })

  it('lets a drafts-only token create a draft', async () => {
    useBearerToken(['posts:read', 'posts:write'])

    const response = await POST(postRequest({ title: 'My post', content: '# Hi' }))

    expect(response.status).toBe(200)
    expect(mockPostCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ published: false }) })
    )
  })

  it('rejects a read-only token', async () => {
    useBearerToken(['posts:read'])

    const response = await POST(postRequest({ title: 'My post', content: '# Hi' }))

    expect(response.status).toBe(403)
    expect(mockPostCreate).not.toHaveBeenCalled()
  })

  it('lets a token with posts:publish create a published post', async () => {
    useBearerToken(['posts:write', 'posts:publish'])

    const response = await POST(postRequest({ title: 'My post', content: '# Hi', published: true }))

    expect(response.status).toBe(200)
    expect(mockPostCreate).toHaveBeenCalledTimes(1)
  })
})
