import { scopeAllows, type ServiceAccountScope } from './service-account-scopes'

export type PostAction = 'read' | 'create' | 'update' | 'delete'

export interface PostPermissionContext {
  currentlyPublished?: boolean
  willBePublished?: boolean
}

/**
 * The single post-permission policy shared by the REST admin API and the MCP server.
 *
 * Returns the scopes the caller is missing for `action` (empty when allowed).
 * `scopes === undefined` means an interactive admin session, which has full access.
 *
 * Without `posts:publish` a token is strictly drafts-only: it can neither publish,
 * unpublish, edit nor delete a post that is (or would become) published.
 */
export function missingPostScopes(
  scopes: readonly string[] | undefined,
  action: PostAction,
  ctx: PostPermissionContext = {}
): ServiceAccountScope[] {
  if (scopes === undefined) return []

  const required: ServiceAccountScope[] = []
  switch (action) {
    case 'read':
      required.push('posts:read')
      break
    case 'create':
      required.push('posts:write')
      if (ctx.willBePublished) required.push('posts:publish')
      break
    case 'update':
      required.push('posts:write')
      if (ctx.currentlyPublished || ctx.willBePublished) required.push('posts:publish')
      break
    case 'delete':
      required.push('posts:delete')
      if (ctx.currentlyPublished) required.push('posts:publish')
      break
  }

  return required.filter((scope) => !scopeAllows(scopes, scope))
}

/**
 * A service-account token tried to create a tag or category it may not create:
 * attaching existing ones needs only the post scopes, creating new ones needs `tags:write`.
 */
export class MissingTagScopeError extends Error {
  constructor(kind: 'tag' | 'category', name: string) {
    super(`Missing required scope tags:write to create the new ${kind} "${name}"`)
    this.name = 'MissingTagScopeError'
  }
}
