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

const updateTagInput = z
  .object({
    tag_id: z.string().min(1).describe('UUID of the tag to update.'),
    name: z.string().min(1).describe('Required new display name (non-empty).'),
    color_hex: z
      .string()
      .optional()
      .describe(
        'Optional new hex color code (e.g. "#ff8800"). The endpoint replaces the whole tag, so OMITTING THIS ERASES the tag\'s current color — pass it back to keep it (#98).',
      ),
  })
  .describe(
    'Update an existing event tag. Only name is required; color_hex is optional. The server enforces a duplicate-name guard — pick a unique name.',
  )

type UpdateTagInput = z.infer<typeof updateTagInput>

const updateTagOutput = eventTagSchema

type UpdateTagOutput = z.infer<typeof updateTagOutput>

const UPDATE_TAG_DESCRIPTION = `\
Update an event tag's name and/or color. The tag's uuid stays the same. Names must be unique among the caller's tags. Replaces the whole tag — omitting 'color_hex' erases the current color, so read it from get_tags and pass it back when you only mean to rename (#98).`

export const updateTag: ToolDefinition<UpdateTagInput, UpdateTagOutput> = {
  name: 'update_tag',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Update tag',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  description: UPDATE_TAG_DESCRIPTION,
  docs: UPDATE_TAG_DESCRIPTION,
  inputSchema: updateTagInput,
  outputSchema: updateTagOutput,
  execute: async (auth: Auth, args: unknown): Promise<UpdateTagOutput> => {
    const { tag_id, ...body } = updateTagInput.parse(args)
    try {
      return await callOpenApi<UpdateTagOutput>(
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
