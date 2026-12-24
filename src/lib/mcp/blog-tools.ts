import type { AuthInfo, McpServer } from '@modelcontextprotocol/server'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { generateUniqueSlug } from '@/lib/slug'
import { resolveCategoryIds, resolveTagIds } from '@/lib/post-relations'
import {
  MissingTagScopeError,
  missingPostScopes,
  type PostAction,
  type PostPermissionContext,
} from '@/lib/post-permissions'
import { scopeAllows } from '@/lib/service-account-scopes'
import { httpsUrlSchema } from '@/lib/post-input'

/** An expected tool failure whose message is safe to show the caller. */
class ToolError extends Error {}

type ToolContext = { http?: { authInfo?: AuthInfo } }

const listSelect = {
  id: true,
  title: true,
  slug: true,
  excerpt: true,
  published: true,
  createdAt: true,
  updatedAt: true,
  tags: { select: { name: true } },
  categories: { select: { name: true } },
} satisfies Prisma.PostSelect

const postSelect = { ...listSelect, featuredImage: true } satisfies Prisma.PostSelect

type WithRelationNames = { tags: { name: string }[]; categories: { name: string }[] }

function flattenRelations<T extends WithRelationNames>(post: T) {
  return {
    ...post,
    tags: post.tags.map((t) => t.name),
    categories: post.categories.map((c) => c.name),
  }
}

function requireAuthInfo(ctx: ToolContext): AuthInfo {
  const authInfo = ctx.http?.authInfo
  if (!authInfo) {
    throw new ToolError('Unauthorized: a service-account bearer token is required')
  }
  return authInfo
}

function assertAllowed(authInfo: AuthInfo, action: PostAction, ctx: PostPermissionContext = {}) {
  const missing = missingPostScopes(authInfo.scopes, action, ctx)
  if (missing.length > 0) {
    throw new ToolError(`Forbidden: missing required scope(s): ${missing.join(', ')}`)
  }
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

function errorResult(text: string) {
  return { isError: true, content: [{ type: 'text' as const, text }] }
}

/** Run a tool body, returning JSON on success and a safe error message on failure. */
async function run(toolName: string, body: () => Promise<unknown>) {
  try {
    const data = await body()
    return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] }
  } catch (error) {
    if (error instanceof ToolError) return errorResult(error.message)
    if (error instanceof MissingTagScopeError) return errorResult(`Forbidden: ${error.message}`)
    if (isPrismaError(error, 'P2002')) return errorResult('A post with a similar title already exists')
    console.error(`MCP tool ${toolName} failed:`, error)
    return errorResult(`${toolName} failed due to an internal error`)
  }
}

async function findPostState(id: string) {
  const post = await prisma.post.findUnique({ where: { id }, select: { id: true, published: true } })
  if (!post) throw new ToolError(`Post not found: ${id}`)
  return post
}

/** Tokens need tags:write to create new tags/categories; existing ones can always be attached. */
function tagOptions(authInfo: AuthInfo) {
  return { allowCreate: scopeAllows(authInfo.scopes, 'tags:write') }
}

/** Write guard for drafts-only callers: the write only matches while the post is still a draft. */
function draftGuard(authInfo: AuthInfo, id: string): Prisma.PostWhereUniqueInput {
  return scopeAllows(authInfo.scopes, 'posts:publish') ? { id } : { id, published: false }
}

// Bounds keep one call from tying up the function and the DB (tags resolve one query each).
const titleSchema = z.string().min(1).max(200)
const contentSchema = z.string().min(1).max(200_000).describe('Post body in markdown')
const excerptSchema = z.string().max(1000)
const namesSchema = z.array(z.string().max(50)).max(20)
// https only: the URL ends up in <img> and in the article's JSON-LD
const imageUrlSchema = httpsUrlSchema.pipe(z.url({ protocol: /^https$/ }))

const RACE_MESSAGE =
  'Post was deleted or published before the change could be applied; drafts-only tokens cannot modify published posts'

export function registerBlogTools(server: McpServer) {
  server.registerTool(
    'list_posts',
    {
      title: 'List posts',
      description:
        'List blog posts (drafts and published), newest first, without their content. Requires scope posts:read.',
      inputSchema: z.object({
        published: z.boolean().optional().describe('Only published (true) or only drafts (false); omit for all'),
        limit: z.number().int().min(1).max(100).default(50),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ published, limit }, ctx) =>
      run('list_posts', async () => {
        assertAllowed(requireAuthInfo(ctx), 'read')
        const posts = await prisma.post.findMany({
          where: published === undefined ? {} : { published },
          orderBy: { createdAt: 'desc' },
          take: limit,
          select: listSelect,
        })
        return posts.map(flattenRelations)
      })
  )

  server.registerTool(
    'get_post',
    {
      title: 'Get post',
      description: 'Get one blog post by id, including its markdown content. Requires scope posts:read.',
      inputSchema: z.object({ id: z.string().min(1) }),
      annotations: { readOnlyHint: true },
    },
    async ({ id }, ctx) =>
      run('get_post', async () => {
        assertAllowed(requireAuthInfo(ctx), 'read')
        const post = await prisma.post.findUnique({
          where: { id },
          select: { ...postSelect, content: true },
        })
        if (!post) throw new ToolError(`Post not found: ${id}`)
        return flattenRelations(post)
      })
  )

  server.registerTool(
    'create_post',
    {
      title: 'Create post',
      description:
        'Create a blog post. `content` is markdown. Tags and categories are names; new ones are created only with scope tags:write. ' +
        'Requires scope posts:write; creating it with published: true also requires posts:publish.',
      inputSchema: z.object({
        title: titleSchema,
        content: contentSchema,
        excerpt: excerptSchema.optional(),
        featuredImage: imageUrlSchema.optional(),
        tags: namesSchema.optional(),
        categories: namesSchema.optional(),
        published: z.boolean().default(false),
      }),
    },
    async ({ title, content, excerpt, featuredImage, tags, categories, published }, ctx) =>
      run('create_post', async () => {
        const authInfo = requireAuthInfo(ctx)
        assertAllowed(authInfo, 'create', { willBePublished: published })

        const authorId = authInfo.extra?.userId
        if (typeof authorId !== 'string') throw new ToolError('Token has no associated author')

        const slug = await generateUniqueSlug(title)
        const [tagIds, categoryIds] = await Promise.all([
          resolveTagIds(tags, tagOptions(authInfo)),
          resolveCategoryIds(categories, tagOptions(authInfo)),
        ])

        const post = await prisma.post.create({
          data: {
            title,
            slug,
            content,
            excerpt,
            featuredImage: featuredImage || null,
            published,
            authorId,
            tags: { connect: tagIds },
            categories: { connect: categoryIds },
          },
          select: postSelect,
        })
        return flattenRelations(post)
      })
  )

  server.registerTool(
    'update_post',
    {
      title: 'Update post',
      description:
        'Update a blog post. Only the fields you pass change; tags and categories, when passed, replace the existing ones ' +
        '(new names are created only with scope tags:write). ' +
        '`content` is markdown. Requires scope posts:write; editing a published post, or publishing/unpublishing, also requires posts:publish.',
      inputSchema: z.object({
        id: z.string().min(1),
        title: titleSchema.optional(),
        content: contentSchema.optional(),
        excerpt: excerptSchema.optional(),
        featuredImage: imageUrlSchema.nullable().optional().describe('https image URL, or null to remove it'),
        tags: namesSchema.optional(),
        categories: namesSchema.optional(),
        published: z.boolean().optional(),
      }),
    },
    async ({ id, title, content, excerpt, featuredImage, tags, categories, published }, ctx) =>
      run('update_post', async () => {
        const authInfo = requireAuthInfo(ctx)
        assertAllowed(authInfo, 'update')
        const current = await findPostState(id)
        assertAllowed(authInfo, 'update', {
          currentlyPublished: current.published,
          willBePublished: published ?? current.published,
        })

        const data: Prisma.PostUpdateInput = { updatedAt: new Date() }
        if (title !== undefined) {
          data.title = title
          data.slug = await generateUniqueSlug(title, id)
        }
        if (content !== undefined) data.content = content
        if (excerpt !== undefined) data.excerpt = excerpt
        if (featuredImage !== undefined) data.featuredImage = featuredImage
        if (published !== undefined) data.published = published
        if (tags !== undefined) data.tags = { set: await resolveTagIds(tags, tagOptions(authInfo)) }
        if (categories !== undefined) data.categories = { set: await resolveCategoryIds(categories, tagOptions(authInfo)) }

        try {
          const post = await prisma.post.update({ where: draftGuard(authInfo, id), data, select: postSelect })
          return flattenRelations(post)
        } catch (error) {
          if (isPrismaError(error, 'P2025')) throw new ToolError(RACE_MESSAGE)
          throw error
        }
      })
  )

  server.registerTool(
    'delete_post',
    {
      title: 'Delete post',
      description:
        'Permanently delete a blog post. Requires scope posts:delete; deleting a published post also requires posts:publish.',
      inputSchema: z.object({ id: z.string().min(1) }),
      annotations: { destructiveHint: true },
    },
    async ({ id }, ctx) =>
      run('delete_post', async () => {
        const authInfo = requireAuthInfo(ctx)
        assertAllowed(authInfo, 'delete')
        const current = await findPostState(id)
        assertAllowed(authInfo, 'delete', { currentlyPublished: current.published })

        try {
          await prisma.post.delete({ where: draftGuard(authInfo, id) })
        } catch (error) {
          if (isPrismaError(error, 'P2025')) throw new ToolError(RACE_MESSAGE)
          throw error
        }
        return { id, deleted: true }
      })
  )
}
