import { z } from 'zod'
import type { Auth } from '../auth/types.js'
import { callOpenApi } from '../openapi/client.js'
import { wrapOpenApiError } from './shared/errors.js'
import { eventTagSchema, statusOkSchema } from './shared/schemas.js'
import type { ToolDefinition } from './shared/tool.js'

const getTagsInput = z.object({}).describe('No parameters — returns all tags for the caller.')

type GetTagsInput = z.infer<typeof getTagsInput>

const getTagsOutput = z.array(eventTagSchema).describe('All event tags owned by the caller.')

type GetTagsOutput = z.infer<typeof getTagsOutput>

export const getTags: ToolDefinition<GetTagsInput, GetTagsOutput> = {
  name: 'get_tags',
  scopes: ['read:calendar'],
  annotations: {
    title: 'List tags',
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  description:
    'List all event tags (categories / labels) belonging to the authenticated user — call before creating or updating todos/schedules with a tag to discover available tag ids.',
  docs: 'List / fetch / show / get all event tags (categories / labels / groupings) belonging to the authenticated user — call before creating or updating todos/schedules with a tag to discover available tag ids. Tags are reusable labels assigned to todos and schedules.',
  inputSchema: getTagsInput,
  outputSchema: getTagsOutput,
  execute: async (auth: Auth, args: unknown): Promise<GetTagsOutput> => {
    getTagsInput.parse(args)
    try {
      return await callOpenApi<GetTagsOutput>(auth, 'GET', '/v2/open/tags/')
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

const createTagInput = z
  .object({
    name: z.string().min(1).describe('Display name for the new tag (non-empty).'),
    color_hex: z
      .string()
      .optional()
      .describe(
        'Optional hex color code (e.g. "#ff8800"). Omit to use the server-side default color.',
      ),
  })
  .describe('Body for creating a new event tag. The owner is taken from the auth context.')

type CreateTagInput = z.infer<typeof createTagInput>

const createTagOutput = eventTagSchema

type CreateTagOutput = z.infer<typeof createTagOutput>

// 이미 슬림해서 탐색용 요약(description)과 전체 가이드(docs)가 동일 — const로 drift 방지 (PR #74 리뷰).
const CREATE_TAG_DESCRIPTION =
  'Create a new event tag (category) for the authenticated user. Returns the created tag with its assigned uuid.'

export const createTag: ToolDefinition<CreateTagInput, CreateTagOutput> = {
  name: 'create_tag',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Create tag',
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  description: CREATE_TAG_DESCRIPTION,
  docs: CREATE_TAG_DESCRIPTION,
  inputSchema: createTagInput,
  outputSchema: createTagOutput,
  execute: async (auth: Auth, args: unknown): Promise<CreateTagOutput> => {
    const body = createTagInput.parse(args)
    try {
      return await callOpenApi<CreateTagOutput>(auth, 'POST', '/v2/open/tags/', body)
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

// openAPI PUT 이 문서를 통째로 교체해 생략한 색이 지워지므로 color_hex 는 required 다.
const replaceTagInput = z
  .object({
    tag_id: z.string().min(1).describe('UUID of the tag to replace.'),
    name: z
      .string()
      .min(1)
      .describe(
        "The tag's display name after this call (non-empty). Must be unique among the caller's tags — the server rejects duplicates.",
      ),
    color_hex: z
      .string()
      .nullable()
      .describe(
        'The tag\'s hex color after this call (e.g. "#ff8800"), or null for no color. Required, not optional: this call replaces the whole tag, so read the current value from get_tags and pass it back whenever you only mean to rename.',
      ),
  })
  .describe(
    'Full replacement body for an event tag: the stored tag becomes exactly these fields. Read the tag from get_tags first so you can send back whatever you are not changing.',
  )

type ReplaceTagInput = z.infer<typeof replaceTagInput>

const replaceTagOutput = eventTagSchema

type ReplaceTagOutput = z.infer<typeof replaceTagOutput>

const REPLACE_TAG_DESCRIPTION = `\
Replace an event tag's name and color (uuid is unchanged). Send BOTH fields every time — this is a whole-tag replacement, not a patch, so read the tag from get_tags and pass back the value you are not changing. Names must be unique among the caller's tags.`

export const replaceTag: ToolDefinition<ReplaceTagInput, ReplaceTagOutput> = {
  name: 'replace_tag',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Replace tag',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  description: REPLACE_TAG_DESCRIPTION,
  docs: `\
Replace an event tag's name and color. The tag's uuid stays the same, and todos/schedules referencing it keep pointing at it.

This is a REPLACEMENT, not a patch: the stored tag becomes exactly { name, color_hex }. Both are required inputs for that reason — to rename a tag without losing its color, read the tag from get_tags and pass its current 'color_hex' back. Pass null to deliberately clear the color.

Names must be unique among the caller's tags; a duplicate is rejected with DuplicatedName (400). For a partial edit of a todo or schedule use update_todo / update_schedule instead — those endpoints are genuine patches.`,
  inputSchema: replaceTagInput,
  outputSchema: replaceTagOutput,
  execute: async (auth: Auth, args: unknown): Promise<ReplaceTagOutput> => {
    const { tag_id, ...body } = replaceTagInput.parse(args)
    try {
      return await callOpenApi<ReplaceTagOutput>(
        auth,
        'PUT',
        `/v2/open/tags/${encodeURIComponent(tag_id)}`,
        body,
      )
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

const deleteTagInput = z
  .object({
    tag_id: z.string().min(1).describe('UUID of the tag to delete.'),
  })
  .describe(
    'Delete a single event tag by id. The openAPI exposes only single-target deletion — there is no bulk variant that also deletes events carrying the tag.',
  )

type DeleteTagInput = z.infer<typeof deleteTagInput>

const deleteTagOutput = statusOkSchema

type DeleteTagOutput = z.infer<typeof deleteTagOutput>

const DELETE_TAG_DESCRIPTION =
  "Delete an event tag belonging to the authenticated user. Returns { status: 'ok' }. Events that referenced the tag are NOT deleted — only the tag itself is removed."

export const deleteTag: ToolDefinition<DeleteTagInput, DeleteTagOutput> = {
  name: 'delete_tag',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Delete tag',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  description: DELETE_TAG_DESCRIPTION,
  docs: DELETE_TAG_DESCRIPTION,
  inputSchema: deleteTagInput,
  outputSchema: deleteTagOutput,
  execute: async (auth: Auth, args: unknown): Promise<DeleteTagOutput> => {
    const { tag_id } = deleteTagInput.parse(args)
    try {
      return await callOpenApi<DeleteTagOutput>(
        auth,
        'DELETE',
        `/v2/open/tags/${encodeURIComponent(tag_id)}`,
      )
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}
