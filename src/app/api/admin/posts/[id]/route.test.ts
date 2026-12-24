/**
 * Scope enforcement for /api/admin/posts/[id], using the real `@/lib/auth`
 * with a service-account bearer token.
 */
import { NextRequest } from 'next/server'
import { getServerSession } from 'next-auth'
import { headers } from 'next/headers'
import { Role } from '@prisma/client'
import { GET, PUT, DELETE } from './route'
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
    post: { findUnique: jest.fn(), update: jest.fn(), delete: jest.fn() },
  },
}))
jest.mock('@/lib/slug', () => ({ generateUniqueSlug: jest.fn() }))
jest.mock('@/lib/post-relations', () => ({
  resolveTagIds: jest.fn(),
  resolveCategoryIds: jest.fn(),
}))

const mockPostFindUnique = prisma.post.findUnique as jest.Mock
const mockPostUpdate = prisma.post.update as jest.Mock
const mockPostDelete = prisma.post.delete as jest.Mock

const DRAFTS_ONLY = ['posts:read', 'posts:write', 'posts:delete']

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
  ;(prisma.user.findUnique as jest.Mock).mockResolvedValue({
    id: 'user-1',
    email: 'admin@example.com',
    role: Role.ADMIN,
    name: 'Admin',
    image: null,
  })
}

const params = { params: Promise.resolve({ id: 'post-1' }) }

function putRequest(body: object) {
  return { json: async () => body } as NextRequest
}

describe('/api/admin/posts/[id] scope enforcement', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(generateUniqueSlug as jest.Mock).mockResolvedValue('my-post')
    ;(resolveTagIds as jest.Mock).mockResolvedValue([])
    ;(resolveCategoryIds as jest.Mock).mockResolvedValue([])
    mockPostUpdate.mockResolvedValue({ id: 'post-1' })
    mockPostDelete.mockResolvedValue({ id: 'post-1' })
  })

  describe('GET', () => {
    it('rejects a token without posts:read', async () => {
      useBearerToken(['posts:write'])

      const response = await GET({} as NextRequest, params)

      expect(response.status).toBe(403)
      expect(mockPostFindUnique).not.toHaveBeenCalled()
    })
  })

  describe('PUT', () => {
    const body = { title: 'Edited', content: '# Edited' }

    it('returns 403 for a drafts-only token editing a published post, without writing', async () => {
      useBearerToken(DRAFTS_ONLY)
      mockPostFindUnique.mockResolvedValue({ id: 'post-1', published: true })

      const response = await PUT(putRequest(body), params)
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data.error.code).toBe(ErrorCode.FORBIDDEN)
      expect(data.error.message).toContain('posts:publish')
      expect(mockPostUpdate).not.toHaveBeenCalled()
      expect(resolveTagIds).not.toHaveBeenCalled()
    })

    it('returns 403 for a drafts-only token publishing a draft', async () => {
      useBearerToken(DRAFTS_ONLY)
      mockPostFindUnique.mockResolvedValue({ id: 'post-1', published: false })

      const response = await PUT(putRequest({ ...body, published: true }), params)

      expect(response.status).toBe(403)
      expect(mockPostUpdate).not.toHaveBeenCalled()
    })

    it('lets a drafts-only token edit a draft', async () => {
      useBearerToken(DRAFTS_ONLY)
      mockPostFindUnique.mockResolvedValue({ id: 'post-1', published: false })

      const response = await PUT(putRequest(body), params)

      expect(response.status).toBe(200)
      expect(mockPostUpdate).toHaveBeenCalledTimes(1)
      expect(mockPostUpdate.mock.calls[0][0].where).toEqual({ id: 'post-1', published: false })
    })

    it('returns 409 when a drafts-only edit loses the race to a publish', async () => {
      useBearerToken(DRAFTS_ONLY)
      mockPostFindUnique.mockResolvedValue({ id: 'post-1', published: false })
      mockPostUpdate.mockRejectedValue(Object.assign(new Error('not found'), { code: 'P2025' }))

      const response = await PUT(putRequest(body), params)

      expect(response.status).toBe(409)
    })

    it('lets a token with posts:publish edit a published post', async () => {
      useBearerToken([...DRAFTS_ONLY, 'posts:publish'])
      mockPostFindUnique.mockResolvedValue({ id: 'post-1', published: true })

      const response = await PUT(putRequest(body), params)

      expect(response.status).toBe(200)
      expect(mockPostUpdate).toHaveBeenCalledTimes(1)
    })
  })

  describe('DELETE', () => {
    it('returns 403 for a drafts-only token deleting a published post, without deleting', async () => {
      useBearerToken(DRAFTS_ONLY)
      mockPostFindUnique.mockResolvedValue({ id: 'post-1', published: true })

      const response = await DELETE({} as NextRequest, params)
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data.error.message).toContain('posts:publish')
      expect(mockPostDelete).not.toHaveBeenCalled()
    })

    it('returns 403 for a token without posts:delete, before loading the post', async () => {
      useBearerToken(['posts:read', 'posts:write'])

      const response = await DELETE({} as NextRequest, params)

      expect(response.status).toBe(403)
      expect(mockPostFindUnique).not.toHaveBeenCalled()
      expect(mockPostDelete).not.toHaveBeenCalled()
    })

    it('lets a drafts-only token delete a draft', async () => {
      useBearerToken(DRAFTS_ONLY)
      mockPostFindUnique.mockResolvedValue({ id: 'post-1', published: false })

      const response = await DELETE({} as NextRequest, params)

      expect(response.status).toBe(200)
      // Draft guard: only matches while the post is still unpublished
      expect(mockPostDelete).toHaveBeenCalledWith({ where: { id: 'post-1', published: false } })
    })

    it('returns 409 when a drafts-only delete loses the race to a publish', async () => {
      useBearerToken(DRAFTS_ONLY)
      mockPostFindUnique.mockResolvedValue({ id: 'post-1', published: false })
      mockPostDelete.mockRejectedValue(Object.assign(new Error('not found'), { code: 'P2025' }))

      const response = await DELETE({} as NextRequest, params)

      expect(response.status).toBe(409)
    })

    it('does not guard deletes by a token with posts:publish', async () => {
      useBearerToken([...DRAFTS_ONLY, 'posts:publish'])
      mockPostFindUnique.mockResolvedValue({ id: 'post-1', published: true })

      const response = await DELETE({} as NextRequest, params)

      expect(response.status).toBe(200)
      expect(mockPostDelete).toHaveBeenCalledWith({ where: { id: 'post-1' } })
    })
  })

  describe('author fields', () => {
    it('never selects the whole author row (it holds the password hash)', async () => {
      useBearerToken(['posts:read'])
      mockPostFindUnique.mockResolvedValue({ id: 'post-1', published: true })

      await GET({} as NextRequest, params)

      const args = mockPostFindUnique.mock.calls[0][0]
      expect(args.include.author).toEqual({ select: { id: true, name: true, email: true, image: true } })
    })

    it('does not return the author password from PUT', async () => {
      useBearerToken([...DRAFTS_ONLY, 'posts:publish'])
      mockPostFindUnique.mockResolvedValue({ id: 'post-1', published: true })

      await PUT(putRequest({ title: 'Edited', content: '# Edited' }), params)

      const args = mockPostUpdate.mock.calls[0][0]
      expect(args.include.author).toEqual({ select: { id: true, name: true, email: true, image: true } })
    })
  })
})
