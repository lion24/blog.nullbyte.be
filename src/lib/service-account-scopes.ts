/**
 * Available scopes for service accounts
 */
export const AVAILABLE_SCOPES = [
  'posts:read',
  'posts:write',
  'posts:publish',
  'posts:delete',
  'tags:read',
  'tags:write',
  'users:read',
  'admin:full',
] as const

export type ServiceAccountScope = (typeof AVAILABLE_SCOPES)[number]

/**
 * Whether the granted scopes include `required`. `admin:full` grants everything.
 */
export function scopeAllows(granted: readonly string[], required: ServiceAccountScope): boolean {
  return granted.includes('admin:full') || granted.includes(required)
}
