import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminScope, assertPostPermission, canCreateTags, UnauthorizedError, ForbiddenError } from '@/lib/auth'
import { calculateReadingTime } from '@/lib/reading-time'
import { ErrorCode, createErrorResponse } from '@/lib/errors'
import { generateUniqueSlug } from '@/lib/slug'
import { resolveCategoryIds, resolveTagIds } from '@/lib/post-relations'
import { MissingTagScopeError } from '@/lib/post-permissions'
import { validatePostInput } from '@/lib/post-input'

/**
 * GET /api/admin/posts
 * Get all posts (including unpublished) - requires authentication
 */
export async function GET(request: NextRequest) {
  try {
    // Require admin authentication for all requests
    await requireAdminScope('posts:read')

    const searchParams = request.nextUrl.searchParams
    const published = searchParams.get('published')
    const limitParam = searchParams.get('limit')
    const limit = limitParam ? parseInt(limitParam, 10) : undefined

    const posts = await prisma.post.findMany({
      where: published === 'false' ? {} : published === 'true' ? { published: true } : {},
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        title: true,
        slug: true,
        excerpt: true,
        featuredImage: true,
        published: true,
        createdAt: true,
        updatedAt: true,
        views: true,
        content: true, // Need content to calculate reading time
        author: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
          },
        },
        tags: {
          select: {
            id: true,
            name: true,
            slug: true,
          },
        },
        categories: {
          select: {
            id: true,
            name: true,
            slug: true,
          },
        },
      },
    })

    // Add reading time and remove content before sending response
    const postsWithReadingTime = posts.map(post => {
      const { content, ...postWithoutContent } = post
      return {
        ...postWithoutContent,
        readingTime: calculateReadingTime(content),
      }
    })

    return NextResponse.json(postsWithReadingTime || [])
  } catch (error) {
    // Handle authentication/authorization errors
    if (error instanceof UnauthorizedError) {
      return NextResponse.json(
        createErrorResponse(error.code, error.message),
        { status: 401 }
      )
    }
    if (error instanceof ForbiddenError) {
      return NextResponse.json(
        createErrorResponse(error.code, error.message),
        { status: 403 }
      )
    }

    console.error('Error fetching posts:', error)
    return NextResponse.json(
      createErrorResponse(ErrorCode.INTERNAL_ERROR, 'Failed to fetch posts'),
      { status: 500 }
    )
  }
}

/**
 * POST /api/admin/posts
 * Create a new post - requires admin authentication
 */
export async function POST(request: NextRequest) {
  try {
    // Check if user is admin (throws UnauthorizedError or ForbiddenError if not)
    const session = await requireAdminScope('posts:write')

    const user = await prisma.user.findUnique({
      where: { email: session.user.email! }
    })

    if (!user) {
      return NextResponse.json(
        createErrorResponse(ErrorCode.USER_NOT_FOUND, 'User not found'),
        { status: 404 }
      )
    }

    const body = await request.json()

    const invalid = validatePostInput(body)
    if (invalid) {
      return NextResponse.json(
        createErrorResponse(ErrorCode.INVALID_INPUT, invalid),
        { status: 400 }
      )
    }

    const { title, content, excerpt, featuredImage, published, tags, categories } = body

    // Scoped tokens need posts:publish to create a published post
    assertPostPermission(session, 'create', { willBePublished: published === true })

    // Validate required fields
    if (!title || !content) {
      return NextResponse.json(
        createErrorResponse(ErrorCode.INVALID_INPUT, 'Title and content are required'),
        { status: 400 }
      )
    }

    // Generate unique slug from title
    const slug = await generateUniqueSlug(title)

    // Resolve tag/category names to IDs (case-insensitive on name, with slug
    // fallback for legacy tags whose name and slug got out of sync).
    // Tokens need tags:write to create new ones.
    const allowCreate = canCreateTags(session)
    const [tagIds, categoryIds] = await Promise.all([
      resolveTagIds(tags, { allowCreate }),
      resolveCategoryIds(categories, { allowCreate }),
    ])

    const post = await prisma.post.create({
      data: {
        title,
        slug,
        content,
        excerpt,
        featuredImage: featuredImage || null,
        published: published ?? false,
        authorId: user.id,
        tags: { connect: tagIds },
        categories: { connect: categoryIds },
      },
      include: {
        // Never `author: true`: it would return the author's password hash
        author: { select: { id: true, name: true, email: true, image: true } },
        tags: true,
        categories: true,
      }
    })

    return NextResponse.json(post)
  } catch (error) {
    // Handle authentication/authorization errors
    if (error instanceof UnauthorizedError) {
      return NextResponse.json(
        createErrorResponse(error.code, error.message),
        { status: 401 }
      )
    }
    if (error instanceof ForbiddenError) {
      return NextResponse.json(
        createErrorResponse(error.code, error.message),
        { status: 403 }
      )
    }
    if (error instanceof MissingTagScopeError) {
      return NextResponse.json(
        createErrorResponse(ErrorCode.FORBIDDEN, error.message),
        { status: 403 }
      )
    }

    // Handle Prisma errors
    if (error && typeof error === 'object' && 'code' in error) {
      const prismaError = error as { code: string; meta?: { target?: string[] } }
      
      if (prismaError.code === 'P2002') {
        // Unique constraint violation
        const target = prismaError.meta?.target
        return NextResponse.json(
          createErrorResponse(
            ErrorCode.INVALID_INPUT,
            `A ${target?.[0] === 'slug' ? 'post with a similar title' : target?.[0] || 'record'} already exists`
          ),
          { status: 409 }
        )
      }
    }

    console.error('Error creating post:', error)
    return NextResponse.json(
      createErrorResponse(ErrorCode.INTERNAL_ERROR, 'Failed to create post'),
      { status: 500 }
    )
  }
}
