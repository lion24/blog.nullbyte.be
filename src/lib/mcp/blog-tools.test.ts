import type { AuthInfo, McpServer } from '@modelcontextprotocol/server'
import type { z } from 'zod'
import { registerBlogTools } from './blog-tools'
import { prisma } from '@/lib/prisma'
import { generateUniqueSlug } from '@/lib/slug'
import { resolveCategoryIds, resolveTagIds } from '@/lib/post-relations'
import { MissingTagScopeError } from '@/lib/post-permissions'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    post: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  },
}))
jest.mock('@/lib/slug', () => ({ generateUniqueSlug: jest.fn() }))
jest.mock('@/lib/post-relations', () => ({
  resolveTagIds: jest.fn(),
  resolveCategoryIds: jest.fn(),
}))

type ToolResult = { isError?: boolean; content: { type: string; text: string }[] }
type RegisteredTool = {
  config: { inputSchema: z.ZodType; annotations?: Record<string, boolean> }
  handler: (args: unknown, ctx: unknown) => Promise<ToolResult>
}

const tools = new Map<string, RegisteredTool>()
const fakeServer = {
  registerTool: (name: string, config: RegisteredTool['config'], handler: RegisteredTool['handler']) => {
    tools.set(name, { config, handler })
  },
} as unknown as McpServer
registerBlogTools(fakeServer)

const DRAFTS_ONLY = ['posts:read', 'posts:write', 'posts:delete']
const PUBLISHER = [...DRAFTS_ONLY, 'posts:publish']

function authInfo(scopes: string[]): AuthInfo {
  return { token: 'sa_test', clientId: 'sa-1', scopes, extra: { userId: 'user-1', serviceAccountName: 'Agent' } }
}

/** Call a tool the way the SDK would: validate args with its input schema first. */
async function call(name: string, args: object, auth: AuthInfo | null = authInfo(PUBLISHER)) {
  const tool = tools.get(name)
  if (!tool) throw new Error(`tool ${name} not registered`)
  const parsed = tool.config.inputSchema.parse(args)
  return tool.handler(parsed, { http: auth ? { authInfo: auth } : undefined })
}

const json = (result: ToolResult) => JSON.parse(result.content[0].text)

const mockFindMany = prisma.post.findMany as jest.Mock
const mockFindUnique = prisma.post.findUnique as jest.Mock
const mockCreate = prisma.post.create as jest.Mock
const mockUpdate = prisma.post.update as jest.Mock
const mockDelete = prisma.post.delete as jest.Mock

const storedPost = {
  id: 'post-1',
  title: 'Hello',
  slug: 'hello',
  excerpt: null,
  featuredImage: null,
  published: false,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  tags: [{ name: 'ts' }],
  categories: [{ name: 'dev' }],
}

describe('registerBlogTools', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(generateUniqueSlug as jest.Mock).mockResolvedValue('hello')
    ;(resolveTagIds as jest.Mock).mockResolvedValue([{ id: 'tag-1' }])
    ;(resolveCategoryIds as jest.Mock).mockResolvedValue([{ id: 'cat-1' }])
    mockCreate.mockResolvedValue(storedPost)
    mockUpdate.mockResolvedValue(storedPost)
    mockDelete.mockResolvedValue(storedPost)
  })

  it('registers the five tools with read-only and destructive hints', () => {
    expect([...tools.keys()].sort()).toEqual(['create_post', 'delete_post', 'get_post', 'list_posts', 'update_post'])
    expect(tools.get('list_posts')?.config.annotations).toEqual({ readOnlyHint: true })
    expect(tools.get('get_post')?.config.annotations).toEqual({ readOnlyHint: true })
    expect(tools.get('delete_post')?.config.annotations).toEqual({ destructiveHint: true })
  })

  it('rejects every tool when authInfo is missing', async () => {
    for (const [name, args] of [
      ['list_posts', {}],
      ['get_post', { id: 'post-1' }],
      ['create_post', { title: 'T', content: 'C' }],
      ['update_post', { id: 'post-1' }],
      ['delete_post', { id: 'post-1' }],
    ] as const) {
      const result = await call(name, args, null)
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toMatch(/Unauthorized/)
    }
    expect(mockFindMany).not.toHaveBeenCalled()
    expect(mockFindUnique).not.toHaveBeenCalled()
    expect(mockCreate).not.toHaveBeenCalled()
  })

  describe('list_posts', () => {
    it('lists posts with tag/category names, default limit 50, no content', async () => {
      mockFindMany.mockResolvedValue([storedPost])

      const result = await call('list_posts', {}, authInfo(['posts:read']))

      expect(result.isError).toBeUndefined()
      expect(json(result)).toEqual([
        expect.objectContaining({ id: 'post-1', tags: ['ts'], categories: ['dev'] }),
      ])
      const query = mockFindMany.mock.calls[0][0]
      expect(query).toMatchObject({ where: {}, take: 50 })
      expect(query.select.content).toBeUndefined()
    })

    it('filters exactly on published: false', async () => {
      mockFindMany.mockResolvedValue([])

      await call('list_posts', { published: false, limit: 5 })

      expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { published: false }, take: 5 }))
    })

    it('requires posts:read', async () => {
      const result = await call('list_posts', {}, authInfo(['posts:write']))

      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('posts:read')
      expect(mockFindMany).not.toHaveBeenCalled()
    })
  })

  describe('get_post', () => {
    it('returns the markdown content', async () => {
      mockFindUnique.mockResolvedValue({ ...storedPost, content: '# Hello' })

      const result = await call('get_post', { id: 'post-1' })

      expect(json(result)).toMatchObject({ id: 'post-1', content: '# Hello', tags: ['ts'] })
    })

    it('returns an error result when the post does not exist', async () => {
      mockFindUnique.mockResolvedValue(null)

      const result = await call('get_post', { id: 'missing' })

      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('Post not found')
    })
  })

  describe('create_post', () => {
    it('rejects non-https featured images and oversized inputs', () => {
      const schema = tools.get('create_post')!.config.inputSchema
      const base = { title: 'Hello', content: '# Hello' }

      expect(schema.safeParse({ ...base, featuredImage: 'javascript:alert(1)' }).success).toBe(false)
      expect(schema.safeParse({ ...base, featuredImage: 'http://example.com/a.png' }).success).toBe(false)
      expect(schema.safeParse({ ...base, featuredImage: 'https://example.com/a.png' }).success).toBe(true)
      expect(schema.safeParse({ ...base, featuredImage: ' https://example.com/a.png' }).success).toBe(false)
      expect(schema.safeParse({ ...base, featuredImage: 'https:example.com/a.png' }).success).toBe(false)
      expect(schema.safeParse({ ...base, tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }).success).toBe(false)
      expect(schema.safeParse({ ...base, title: 'x'.repeat(201) }).success).toBe(false)
    })

    it('creates a draft authored by the token creator', async () => {
      const result = await call(
        'create_post',
        { title: 'Hello', content: '# Hello', tags: ['ts'], categories: ['dev'] },
        authInfo(DRAFTS_ONLY)
      )

      expect(result.isError).toBeUndefined()
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            title: 'Hello',
            slug: 'hello',
            content: '# Hello',
            published: false,
            authorId: 'user-1',
            tags: { connect: [{ id: 'tag-1' }] },
            categories: { connect: [{ id: 'cat-1' }] },
          }),
        })
      )
      expect(json(result)).toMatchObject({ id: 'post-1', tags: ['ts'] })
    })

    it('rejects published: true without posts:publish, before any write', async () => {
      const result = await call('create_post', { title: 'Hello', content: '# Hello', published: true, tags: ['x'] }, authInfo(DRAFTS_ONLY))

      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('posts:publish')
      expect(mockCreate).not.toHaveBeenCalled()
      expect(resolveTagIds).not.toHaveBeenCalled()
      expect(generateUniqueSlug).not.toHaveBeenCalled()
    })

    it('allows published: true with posts:publish', async () => {
      await call('create_post', { title: 'Hello', content: '# Hello', published: true })

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ published: true }) })
      )
    })

    it('lets only tokens with tags:write create new tags and categories', async () => {
      await call('create_post', { title: 'Hello', content: '# Hello', tags: ['ts'] }, authInfo(DRAFTS_ONLY))
      expect(resolveTagIds).toHaveBeenLastCalledWith(['ts'], { allowCreate: false })
      expect(resolveCategoryIds).toHaveBeenLastCalledWith(undefined, { allowCreate: false })

      await call('create_post', { title: 'Hello', content: '# Hello', tags: ['ts'] }, authInfo([...DRAFTS_ONLY, 'tags:write']))
      expect(resolveTagIds).toHaveBeenLastCalledWith(['ts'], { allowCreate: true })
    })

    it('returns a tool error naming tags:write for a new tag, without creating the post', async () => {
      ;(resolveTagIds as jest.Mock).mockRejectedValue(new MissingTagScopeError('tag', 'brand-new'))

      const result = await call('create_post', { title: 'Hello', content: '# Hello', tags: ['brand-new'] }, authInfo(DRAFTS_ONLY))

      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('tags:write')
      expect(result.content[0].text).toContain('brand-new')
      expect(mockCreate).not.toHaveBeenCalled()
    })

    it('rejects a token with no author user id', async () => {
      const auth = { ...authInfo(PUBLISHER), extra: {} }

      const result = await call('create_post', { title: 'Hello', content: '# Hello' }, auth)

      expect(result.isError).toBe(true)
      expect(mockCreate).not.toHaveBeenCalled()
    })

    it('hides internal errors from the caller', async () => {
      const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
      mockCreate.mockRejectedValue(new Error('connection to db-host:5432 refused'))

      const result = await call('create_post', { title: 'Hello', content: '# Hello' })

      expect(result.isError).toBe(true)
      expect(result.content[0].text).not.toContain('db-host')
      spy.mockRestore()
    })
  })

  describe('update_post', () => {
    it('sends only the provided fields to prisma', async () => {
      mockFindUnique.mockResolvedValue({ id: 'post-1', published: false })

      const result = await call('update_post', { id: 'post-1', content: '# New body' }, authInfo(DRAFTS_ONLY))

      expect(result.isError).toBeUndefined()
      const { where, data } = mockUpdate.mock.calls[0][0]
      expect(where).toEqual({ id: 'post-1', published: false })
      expect(Object.keys(data).sort()).toEqual(['content', 'updatedAt'])
      expect(data.content).toBe('# New body')
      expect(data.updatedAt).toBeInstanceOf(Date)
      expect(generateUniqueSlug).not.toHaveBeenCalled()
      expect(resolveTagIds).not.toHaveBeenCalled()
    })

    it('returns a tool error for a new category without tags:write, without updating', async () => {
      mockFindUnique.mockResolvedValue({ id: 'post-1', published: false })
      ;(resolveCategoryIds as jest.Mock).mockRejectedValue(new MissingTagScopeError('category', 'brand-new'))

      const result = await call('update_post', { id: 'post-1', categories: ['brand-new'] }, authInfo(DRAFTS_ONLY))

      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('tags:write')
      expect(resolveCategoryIds).toHaveBeenCalledWith(['brand-new'], { allowCreate: false })
      expect(mockUpdate).not.toHaveBeenCalled()
    })

    it('regenerates the slug when the title changes and replaces tags when given', async () => {
      mockFindUnique.mockResolvedValue({ id: 'post-1', published: false })

      await call('update_post', { id: 'post-1', title: 'New title', tags: [], featuredImage: null })

      expect(generateUniqueSlug).toHaveBeenCalledWith('New title', 'post-1')
      const { where, data } = mockUpdate.mock.calls[0][0]
      expect(where).toEqual({ id: 'post-1' })
      expect(data).toMatchObject({ title: 'New title', slug: 'hello', featuredImage: null, tags: { set: [{ id: 'tag-1' }] } })
      expect(data.categories).toBeUndefined()
    })

    it('rejects editing a published post without posts:publish', async () => {
      mockFindUnique.mockResolvedValue({ id: 'post-1', published: true })

      const result = await call('update_post', { id: 'post-1', content: '# Edit' }, authInfo(DRAFTS_ONLY))

      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('posts:publish')
      expect(mockUpdate).not.toHaveBeenCalled()
    })

    it('rejects publishing a draft without posts:publish', async () => {
      mockFindUnique.mockResolvedValue({ id: 'post-1', published: false })

      const result = await call('update_post', { id: 'post-1', published: true }, authInfo(DRAFTS_ONLY))

      expect(result.isError).toBe(true)
      expect(mockUpdate).not.toHaveBeenCalled()
    })

    it('maps a lost publish race (P2025) to a clear error', async () => {
      mockFindUnique.mockResolvedValue({ id: 'post-1', published: false })
      mockUpdate.mockRejectedValue(Object.assign(new Error('Record not found'), { code: 'P2025' }))

      const result = await call('update_post', { id: 'post-1', content: '# Edit' }, authInfo(DRAFTS_ONLY))

      expect(result.isError).toBe(true)
      expect(result.content[0].text).toMatch(/published/)
    })

    it('returns an error result when the post does not exist', async () => {
      mockFindUnique.mockResolvedValue(null)

      const result = await call('update_post', { id: 'missing', content: 'x' })

      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('Post not found')
    })
  })

  describe('delete_post', () => {
    it('deletes a draft with a published: false guard for drafts-only tokens', async () => {
      mockFindUnique.mockResolvedValue({ id: 'post-1', published: false })

      const result = await call('delete_post', { id: 'post-1' }, authInfo(DRAFTS_ONLY))

      expect(json(result)).toEqual({ id: 'post-1', deleted: true })
      expect(mockDelete).toHaveBeenCalledWith({ where: { id: 'post-1', published: false } })
    })

    it('rejects deleting a published post without posts:publish', async () => {
      mockFindUnique.mockResolvedValue({ id: 'post-1', published: true })

      const result = await call('delete_post', { id: 'post-1' }, authInfo(DRAFTS_ONLY))

      expect(result.isError).toBe(true)
      expect(mockDelete).not.toHaveBeenCalled()
    })

    it('requires posts:delete before looking the post up', async () => {
      const result = await call('delete_post', { id: 'post-1' }, authInfo(['posts:read', 'posts:write']))

      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('posts:delete')
      expect(mockFindUnique).not.toHaveBeenCalled()
    })

    it('lets a publisher delete a published post', async () => {
      mockFindUnique.mockResolvedValue({ id: 'post-1', published: true })

      await call('delete_post', { id: 'post-1' })

      expect(mockDelete).toHaveBeenCalledWith({ where: { id: 'post-1' } })
    })
  })
})
