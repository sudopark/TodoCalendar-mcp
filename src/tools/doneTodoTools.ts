import { z } from 'zod'
import type { Auth } from '../auth/types.js'
import { callOpenApi } from '../openapi/client.js'
import { wrapOpenApiError } from './shared/errors.js'
import {
  doneTodoEchoSchema,
  doneTodoSchema,
  eventDetailSchema,
  eventTimeInputSchema,
  statusOkSchema,
  todoSchema,
} from './shared/schemas.js'
import { augmentIso } from './shared/time.js'
import type { ToolDefinition } from './shared/tool.js'

const DEFAULT_SIZE = 50
const MAX_SIZE = 200

const getDoneTodosInput = z
  .object({
    size: z
      .number()
      .int()
      .min(1)
      .max(MAX_SIZE)
      .default(DEFAULT_SIZE)
      .describe(
        `Page size (1..${MAX_SIZE}, default ${DEFAULT_SIZE}). The server returns up to this many done-todos.`,
      ),
    // cursor는 이전 응답의 done_at(ts)을 그대로 echo하는 페이지네이션 토큰 — ISO 변환 대상 아님.
    cursor: z
      .number()
      .nullish()
      .describe(
        "Pagination cursor (Unix epoch seconds) — pass the last returned item's `done_at` to fetch items strictly older than that timestamp. Omit on the first call. Null is accepted (treated as no cursor) for round-trip convenience.",
      ),
  })
  .describe("Page size and optional pagination cursor (last item's done_at on the previous page).")

type GetDoneTodosInput = z.infer<typeof getDoneTodosInput>

export const getDoneTodosOutput = z
  .array(doneTodoSchema)
  .describe(
    'Done todos ordered by done_at desc. For pagination, pass the last item\'s done_at as `cursor` on the next call. When the returned array length is < size, no more pages.',
  )

type GetDoneTodosOutput = z.infer<typeof getDoneTodosOutput>

export const getDoneTodos: ToolDefinition<GetDoneTodosInput, GetDoneTodosOutput> = {
  name: 'get_done_todos',
  scopes: ['read:calendar'],
  annotations: {
    title: 'List completed todos',
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  description: `\
List completed (done) todos, newest first, paginated by cursor — pass the last item's raw 'done_at' (Unix seconds, NOT ISO) as 'cursor' for the next page; fewer than 'size' items means no more pages.`,
  docs: `\
List / fetch / show / get completed (done / finished / closed / past) todos for the authenticated user — history of what's been checked off, ordered by completion time (newest first), paginated by cursor.

Response is an array of done todos. For pagination, pass the last item's 'done_at' as 'cursor' on the next call (cursor is excluded — items strictly older than cursor are returned). When the returned array length is less than 'size', there are no more pages. All input time fields are ISO 8601 strings WITH timezone offset (e.g. "2026-05-22T10:00:00+09:00") — the server converts to Unix seconds. In responses, every absolute-time field has a sibling \`*_iso\` field (UTC ISO; for \`allday\`, a YYYY-MM-DD local date). Raw Unix-second fields are preserved alongside. The \`cursor\` pagination field is the raw ts value (Unix seconds) echoed from a previous response's \`done_at\`, not an ISO string.`,
  inputSchema: getDoneTodosInput,
  outputSchema: getDoneTodosOutput,
  execute: async (auth: Auth, args: unknown): Promise<GetDoneTodosOutput> => {
    const { size, cursor } = getDoneTodosInput.parse(args)
    const qs = new URLSearchParams({ size: String(size) })
    if (cursor !== undefined && cursor !== null) qs.set('cursor', String(cursor))
    try {
      return augmentIso(
        await callOpenApi<GetDoneTodosOutput>(auth, 'GET', `/v2/open/todos/dones/?${qs.toString()}`),
      ) as GetDoneTodosOutput
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

const replaceDoneTodoInput = z
  .object({
    done: doneTodoEchoSchema.describe(
      "The complete done-todo record as it should be stored: take the object from get_done_todos, edit 'name' / 'event_tag_id' in place, and pass the whole thing back. Its 'uuid' selects the record to replace. Every field you drop is ERASED — 'done_at' above all, since get_done_todos sorts and paginates on it. Keep raw Unix-second timestamps here; do NOT convert them to ISO.",
    ),
    event_time: eventTimeInputSchema
      .optional()
      .describe(
        "Optional ISO 8601 replacement for the record's event_time. Use this instead of editing 'done.event_time' so you never hand-write epoch seconds. Omit to keep whatever 'done' carries.",
      ),
  })
  .describe(
    "Full replacement body for a completed todo: the stored record becomes exactly 'done', with 'event_time' overridden when supplied.",
  )

type ReplaceDoneTodoInput = z.infer<typeof replaceDoneTodoInput>

const replaceDoneTodoOutput = doneTodoSchema

type ReplaceDoneTodoOutput = z.infer<typeof replaceDoneTodoOutput>

export const replaceDoneTodo: ToolDefinition<ReplaceDoneTodoInput, ReplaceDoneTodoOutput> = {
  name: 'replace_done_todo',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Replace completed todo',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  description: `\
Edit a completed (done) todo by replacing the whole record: pass 'done' = the object from get_done_todos with your edits applied (raw Unix-second timestamps, NOT ISO), optionally overriding the time via the ISO 'event_time' field. Anything missing from 'done' is erased. To bring a completed todo back to the active list use revert_done_todo instead.`,
  docs: `\
Edit a completed (done) todo — its name, tag or event_time. Returns the updated done todo.

This is a REPLACEMENT, not a patch: the openAPI PUT overwrites the whole record with exactly what you send. So the input is the record itself, not a set of changed fields:

  1. Read the record with get_done_todos (or carry it from an earlier response).
  2. Edit 'name' / 'event_tag_id' on that object in place.
  3. Send it back as 'done', entire — including 'done_at', 'origin_event_id' and 'notification_options'. Dropping 'done_at' makes the record vanish from get_done_todos, which orders and paginates by it.

'done' is an echo channel, so its timestamps stay raw Unix seconds — do NOT convert them to ISO. To change the time, leave 'done.event_time' as it came and pass the top-level 'event_time' instead: that one IS an ISO 8601 string with offset (e.g. "2026-05-22T10:00:00+09:00") and the server converts it, so you never compute epoch seconds by hand.

The 'event_time' field is a tagged union by 'time_type' ('at' | 'period' | 'allday'). In responses, every absolute-time field has a sibling \`*_iso\` field (UTC ISO; for \`allday\`, a YYYY-MM-DD local date); raw Unix-second fields are preserved alongside. To bring a done todo back to the active list, use revert_done_todo instead.`,
  inputSchema: replaceDoneTodoInput,
  outputSchema: replaceDoneTodoOutput,
  execute: async (auth: Auth, args: unknown): Promise<ReplaceDoneTodoOutput> => {
    const { done, event_time } = replaceDoneTodoInput.parse(args)
    // openAPI 는 body 의 userId 를 토큰 유저보다 우선하므로 auth 값으로 고정한다 (§3).
    const body = {
      ...done,
      userId: auth.userId,
      ...(event_time === undefined ? {} : { event_time }),
    }
    try {
      return augmentIso(
        await callOpenApi<ReplaceDoneTodoOutput>(
          auth,
          'PUT',
          `/v2/open/todos/dones/${encodeURIComponent(done.uuid)}`,
          body,
        ),
      ) as ReplaceDoneTodoOutput
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

const revertDoneTodoInput = z
  .object({
    done_todo_id: z
      .string()
      .min(1)
      .describe('UUID of the done-todo to revert back to active.'),
  })
  .describe(
    'Revert a previously-completed (done) todo back to the active todo list. The done record is removed and a new active todo is created with any preserved detail.',
  )

type RevertDoneTodoInput = z.infer<typeof revertDoneTodoInput>

export const revertDoneTodoOutput = z
  .object({
    todo: todoSchema.describe('The newly-activated todo created from the reverted done-todo.'),
    detail: eventDetailSchema
      .nullish()
      .describe(
        'Event detail (place/url/memo) carried back to the new active todo. Null when no detail was attached.',
      ),
  })
  .describe('Result of reverting a done-todo: the new active todo and any carried-over detail.')

type RevertDoneTodoOutput = z.infer<typeof revertDoneTodoOutput>

export const revertDoneTodo: ToolDefinition<RevertDoneTodoInput, RevertDoneTodoOutput> = {
  name: 'revert_done_todo',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Restore completed todo',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  description: `\
Revert a completed (done) todo back to the active list (deletes the done record, recreates an active todo). Use when a completion was a mistake or needs to be redone.`,
  docs: `\
Revert a completed (done) todo back to the active list. Returns the new active todo and any carried-over event detail.

This deletes the done-todo record and creates a fresh active todo with the preserved name/event_time/event_tag_id. Use this when a completion was a mistake or needs to be redone.`,
  inputSchema: revertDoneTodoInput,
  outputSchema: revertDoneTodoOutput,
  execute: async (auth: Auth, args: unknown): Promise<RevertDoneTodoOutput> => {
    const { done_todo_id } = revertDoneTodoInput.parse(args)
    try {
      return augmentIso(
        await callOpenApi<RevertDoneTodoOutput>(
          auth,
          'POST',
          `/v2/open/todos/dones/${encodeURIComponent(done_todo_id)}/revert`,
        ),
      ) as RevertDoneTodoOutput
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

const deleteDoneTodoInput = z
  .object({
    done_todo_id: z.string().min(1).describe('UUID of the done-todo to delete.'),
  })
  .describe(
    'Permanently delete a completed (done) todo record. The active list is unaffected. If you want to restore the todo to the active list instead, use revert_done_todo.',
  )

type DeleteDoneTodoInput = z.infer<typeof deleteDoneTodoInput>

const deleteDoneTodoOutput = statusOkSchema

type DeleteDoneTodoOutput = z.infer<typeof deleteDoneTodoOutput>

export const deleteDoneTodo: ToolDefinition<DeleteDoneTodoInput, DeleteDoneTodoOutput> = {
  name: 'delete_done_todo',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Delete completed todo',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  description: `\
Permanently delete a completed (done) todo record — does NOT restore it to the active list (use revert_done_todo for that). Returns { status: 'ok' }.`,
  docs: `\
Permanently delete a completed (done) todo record. Returns { status: 'ok' }.

This does NOT bring the todo back to the active list — for that, use revert_done_todo. Use delete_done_todo only when the record should be purged outright.`,
  inputSchema: deleteDoneTodoInput,
  outputSchema: deleteDoneTodoOutput,
  execute: async (auth: Auth, args: unknown): Promise<DeleteDoneTodoOutput> => {
    const { done_todo_id } = deleteDoneTodoInput.parse(args)
    try {
      return await callOpenApi<DeleteDoneTodoOutput>(
        auth,
        'DELETE',
        `/v2/open/todos/dones/${encodeURIComponent(done_todo_id)}`,
      )
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}
