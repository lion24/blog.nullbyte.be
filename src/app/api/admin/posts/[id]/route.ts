import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import {
  requireAdminScope,
  assertPostPermission,
  postWriteWhere,
  canCreateTags,
  isRecordNotFoundError,
  UnauthorizedError,
  ForbiddenError,
} from '@/lib/auth'
import { ErrorCode, createErrorResponse } from '@/lib/errors'
import { generateUniqueSlug } from '@/lib/slug'
import { resolveCategoryIds, resolveTagIds } from '@/lib/post-relations'
import { MissingTagScopeError } from '@/lib/post-permissions'
import { validatePostInput } from '@/lib/post-input'

/**
 * GET /api/admin/posts/[id]
 * Get a single post by ID - requires admin authentication
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // Require admin authentication
    await requireAdminScope('posts:read')

    const { id } = await params;
    const post = await prisma.post.findUnique({
      where: { id },
      include: {
        // Never `author: true`: it would return the author's password hash
        author: { select: { id: true, name: true, email: true, image: true } },
        tags: true,
        categories: true,
      },
    })
    
    if (!post) {
      return NextResponse.json(
        createErrorResponse(ErrorCode.POST_NOT_FOUND, 'Post not found'),
        { status: 404 }
      )
    }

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

    return NextResponse.json(
      createErrorResponse(ErrorCode.INTERNAL_ERROR, 'Failed to fetch post'),
      { status: 500 }
    )
  }
}

/**
 * PUT /api/admin/posts/[id]
 * Update a post - requires admin authentication
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    // Check if user is admin (throws UnauthorizedError or ForbiddenError if not)
    const session = await requireAdminScope('posts:write')

    const post = await prisma.post.findUnique({
      where: { id },
      include: { author: true }
    })

    if (!post) {
      return NextResponse.json(
        createErrorResponse(ErrorCode.POST_NOT_FOUND, 'Post not found'),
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

    // Scoped tokens need posts:publish to touch a published post or change its status
    assertPostPermission(session, 'update', {
      currentlyPublished: post.published,
      willBePublished: published ?? post.published,
    })

    // Generate unique slug from title (exclude current post from uniqueness check)
    const slug = await generateUniqueSlug(title, id)

    // Resolve tag/category names to IDs first (case-insensitive on name, with
    // slug fallback). Using `set: [...]` below replaces the post's relations
    // in one update, so the previous "first disconnect all, then reconnect"
    // two-step is unnecessary. Tokens need tags:write to create new ones.
    const allowCreate = canCreateTags(session)
    const [tagIds, categoryIds] = await Promise.all([
      resolveTagIds(tags, { allowCreate }),
      resolveCategoryIds(categories, { allowCreate }),
    ])

    const updatedPost = await prisma.post.update({
      where: postWriteWhere(session, id),
      data: {
        title,
        slug,
        content,
        excerpt,
        featuredImage: featuredImage || null,
        published,
        updatedAt: new Date(), // Manually set updatedAt on content changes
        tags: { set: tagIds },
        categories: { set: categoryIds },
      },
      include: {
        // Never `author: true`: it would return the author's password hash
        author: { select: { id: true, name: true, email: true, image: true } },
        tags: true,
        categories: true,
      }
    })

    return NextResponse.json(updatedPost)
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

    if (isRecordNotFoundError(error)) {
      // Deleted, or published by someone else after the permission check
      return NextResponse.json(
        createErrorResponse(ErrorCode.POST_NOT_FOUND, 'Post was deleted or published before the change could be applied'),
        { status: 409 }
      )
    }

    console.error('Error updating post:', error)
    return NextResponse.json(
      createErrorResponse(ErrorCode.INTERNAL_ERROR, 'Failed to update post'),
      { status: 500 }
    )
  }
}

/**
 * DELETE /api/admin/posts/[id]
 * Delete a post - requires admin authentication
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    // Check if user is admin (throws UnauthorizedError or ForbiddenError if not)
    const session = await requireAdminScope('posts:delete')

    const post = await prisma.post.findUnique({
      where: { id },
      include: { author: true }
    })

    if (!post) {
      return NextResponse.json(
        createErrorResponse(ErrorCode.POST_NOT_FOUND, 'Post not found'),
        { status: 404 }
      )
    }

    // Scoped tokens need posts:publish to delete a published post
    assertPostPermission(session, 'delete', { currentlyPublished: post.published })

    await prisma.post.delete({
      where: postWriteWhere(session, id)
    })

    return NextResponse.json({ message: 'Post deleted successfully' })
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

    if (isRecordNotFoundError(error)) {
      // Deleted, or published by someone else after the permission check
      return NextResponse.json(
        createErrorResponse(ErrorCode.POST_NOT_FOUND, 'Post was deleted or published before the change could be applied'),
        { status: 409 }
      )
    }

    console.error('Error deleting post:', error)
    return NextResponse.json(
      createErrorResponse(ErrorCode.INTERNAL_ERROR, 'Failed to delete post'),
      { status: 500 }
    )
  }
}
