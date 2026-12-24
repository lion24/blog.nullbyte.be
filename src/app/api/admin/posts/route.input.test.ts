/**
 * Input validation and the tag-creation policy for POST /api/admin/posts and
 * PUT /api/admin/posts/[id], using the real `@/lib/auth` and `@/lib/post-relations`.
 */
import { NextRequest } from 'next/server'
import { getServerSession } from 'next-auth'
import { headers } from 'next/headers'
import { Role } from '@prisma/client'
import { POST } from './route'
import { PUT } from './[id]/route'
import { prisma } from '@/lib/prisma'
import { verifyBearerToken } from '@/lib/verify-bearer-token'
import { ErrorCode } from '@/lib/errors'

jest.mock('next-auth', () => ({ getServerSession: jest.fn() }))
jest.mock('next/headers', () => ({ headers: jest.fn() }))
jest.mock('@/lib/verify-bearer-token', () => ({ verifyBearerToken: jest.fn() }))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    post: { create: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    tag: { findFirst: jest.fn(), create: jest.fn() },
    category: { findFirst: jest.fn(), create: jest.fn() },
  },
}))
jest.mock('@/lib/slug', () => ({
  ...jest.requireActual('@/lib/slug'),
  generateUniqueSlug: jest.fn().mockResolvedValue('my-post'),
}))

const adminUser = { id: 'user-1', email: 'admin@example.com', role: Role.ADMIN, name: 'Admin', image: null }
const mockPostCreate = prisma.post.create as jest.Mock
const mockPostUpdate = prisma.post.update as jest.Mock
const mockTagFindFirst = prisma.tag.findFirst as jest.Mock
const mockTagCreate = prisma.tag.create as jest.Mock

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
}

function useAdminSession() {
  ;(getServerSession as jest.Mock).mockResolvedValue({ user: { email: adminUser.email, role: Role.ADMIN } })
}

const request = (body: unknown) => ({ json: async () => body }) as NextRequest
const params = { params: Promise.resolve({ id: 'post-1' }) }
const DRAFTS_ONLY = ['posts:read', 'posts:write']

describe('admin post input', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser)
    ;(prisma.post.findUnique as jest.Mock).mockResolvedValue({ id: 'post-1', published: false })
    ;(prisma.category.findFirst as jest.Mock).mockResolvedValue({ id: 'cat-1' })
    mockTagCreate.mockResolvedValue({ id: 'tag-new' })
    mockPostCreate.mockResolvedValue({ id: 'post-1' })
    mockPostUpdate.mockResolvedValue({ id: 'post-1' })
  })

  describe('tag creation policy', () => {
    it('rejects an unknown tag for a token without tags:write, before any write', async () => {
      useBearerToken(DRAFTS_ONLY)
      mockTagFindFirst.mockResolvedValue(null)

      const response = await POST(request({ title: 'My post', content: '# Hi', tags: ['brand-new'] }))
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data.error.code).toBe(ErrorCode.FORBIDDEN)
      expect(data.error.message).toContain('tags:write')
      expect(data.error.message).toContain('brand-new')
      expect(mockTagCreate).not.toHaveBeenCalled()
      expect(mockPostCreate).not.toHaveBeenCalled()
    })

    it('attaches an existing tag for a token without tags:write', async () => {
      useBearerToken(DRAFTS_ONLY)
      mockTagFindFirst.mockResolvedValue({ id: 'tag-1' })

      const response = await POST(request({ title: 'My post', content: '# Hi', tags: ['ts'] }))

      expect(response.status).toBe(200)
      expect(mockTagCreate).not.toHaveBeenCalled()
      expect(mockPostCreate).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ tags: { connect: [{ id: 'tag-1' }] } }) })
      )
    })

    it('creates an unknown tag for a token with tags:write', async () => {
      useBearerToken([...DRAFTS_ONLY, 'tags:write'])
      mockTagFindFirst.mockResolvedValue(null)

      const response = await POST(request({ title: 'My post', content: '# Hi', tags: ['brand-new'] }))

      expect(response.status).toBe(200)
      expect(mockTagCreate).toHaveBeenCalledTimes(1)
    })

    it('still creates unknown tags for an admin session', async () => {
      useAdminSession()
      mockTagFindFirst.mockResolvedValue(null)

      const response = await POST(request({ title: 'My post', content: '# Hi', tags: ['brand-new'] }))

      expect(response.status).toBe(200)
      expect(mockTagCreate).toHaveBeenCalledTimes(1)
    })

    it('rejects an unknown tag on PUT for a token without tags:write, without updating', async () => {
      useBearerToken(DRAFTS_ONLY)
      mockTagFindFirst.mockResolvedValue(null)

      const response = await PUT(request({ title: 'My post', content: '# Hi', tags: ['brand-new'] }), params)
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data.error.message).toContain('tags:write')
      expect(mockTagCreate).not.toHaveBeenCalled()
      expect(mockPostUpdate).not.toHaveBeenCalled()
    })
  })

  describe('validation', () => {
    const valid = { title: 'My post', content: '# Hi' }

    it.each([
      ['published as a string', { published: 'true' }, 'published'],
      ['tags not an array', { tags: 'ts,js' }, 'tags'],
      ['tags with a non-string', { tags: ['ts', 1] }, 'tags'],
      ['more than 50 tags', { tags: Array.from({ length: 51 }, (_, i) => `t${i}`) }, 'tags'],
      ['categories not an array', { categories: { name: 'dev' } }, 'categories'],
      ['an http featuredImage', { featuredImage: 'http://example.com/a.png' }, 'featuredImage'],
      ['a javascript: featuredImage', { featuredImage: 'javascript:alert(1)' }, 'featuredImage'],
    ])('POST rejects %s with 400', async (_label, fields, field) => {
      useAdminSession()

      const response = await POST(request({ ...valid, ...fields }))
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error.code).toBe(ErrorCode.INVALID_INPUT)
      expect(data.error.message).toContain(field)
      expect(mockPostCreate).not.toHaveBeenCalled()
    })

    it('rejects a non-boolean published with 400 before the permission check', async () => {
      // A drafts-only token sending published: "true" would otherwise get 403
      useBearerToken(DRAFTS_ONLY)

      const response = await POST(request({ ...valid, published: 'true' }))

      expect(response.status).toBe(400)
      expect(mockPostCreate).not.toHaveBeenCalled()
    })

    it('accepts an https, empty or null featuredImage', async () => {
      useAdminSession()

      for (const featuredImage of ['https://example.com/a.png', '', null]) {
        const response = await POST(request({ ...valid, featuredImage }))
        expect(response.status).toBe(200)
      }
    })

    it.each([
      ['published as a number', { published: 1 }],
      ['tags with a non-string', { tags: [null] }],
      ['an http featuredImage', { featuredImage: 'http://example.com/a.png' }],
    ])('PUT rejects %s with 400', async (_label, fields) => {
      useAdminSession()

      const response = await PUT(request({ ...valid, ...fields }), params)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error.code).toBe(ErrorCode.INVALID_INPUT)
      expect(mockPostUpdate).not.toHaveBeenCalled()
    })
  })
})
