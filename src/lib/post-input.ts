import { z } from 'zod'

// Shape checks for the optional fields of a REST post create/update body.
// Title/content presence is checked by the routes themselves.
const HTTPS_URL = 'must be an https URL'
// z.url() trims and tolerates `https:host`; the value is stored as sent, so require the exact form.
const STRICT_HTTPS = /^https:\/\/[^\s/]+\S*$/

/** Checks the raw string first: z.url() normalizes before later checks see it. */
export const httpsUrlSchema = z.string().regex(STRICT_HTTPS, { error: HTTPS_URL })

const namesSchema = z
  .array(
    z.string({ error: 'must be an array of strings' }).max(50, { error: 'entries must be at most 50 characters' }),
    { error: 'must be an array of strings' }
  )
  .max(50, { error: 'must have at most 50 entries' })

const postInputSchema = z.object(
  {
    title: z.string({ error: 'must be a string' }).optional(),
    content: z.string({ error: 'must be a string' }).optional(),
    excerpt: z.string({ error: 'must be a string' }).nullable().optional(),
    published: z.boolean({ error: 'must be a boolean' }).optional(),
    tags: namesSchema.optional(),
    categories: namesSchema.optional(),
    // https only: the URL ends up in <img> and in the article's JSON-LD. Empty or null clears it.
    featuredImage: z
      .union([z.literal(''), z.null(), httpsUrlSchema.pipe(z.url({ protocol: /^https$/, error: HTTPS_URL }))], { error: HTTPS_URL })
      .optional(),
  },
  { error: 'must be a JSON object' }
)

/**
 * Validate a REST post body. Returns an error message, or null when the body is valid.
 */
export function validatePostInput(body: unknown): string | null {
  const result = postInputSchema.safeParse(body)
  if (result.success) return null

  const issue = result.error.issues[0]
  const field = issue.path.length > 0 ? String(issue.path[0]) : ''
  return field ? `Invalid ${field}: ${issue.message}` : `Request body ${issue.message}`
}
