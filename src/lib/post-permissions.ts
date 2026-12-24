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
