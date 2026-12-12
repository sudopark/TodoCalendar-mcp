import { z } from 'zod'
import type { Auth } from '../auth/types.js'
import { callOpenApi } from '../openapi/client.js'
import { wrapOpenApiError } from './shared/errors.js'
import { buildConfirmRequired, ensureConfirmToken } from './shared/confirm.js'
import {
  confirmableStatusSchema,
  eventTimeInputSchema,
  expandedEventSchema,
  isoToTsField,
  LUNAR_CALENDAR_HINT,
  lunarCalendarField,
  notificationOptionsDocs,
  notificationOptionsInputSchema,
  occurrenceSchema,
  repeatingInputSchema,
  scheduleSchema,
} from './shared/schemas.js'
import { augmentIso } from './shared/time.js'
import type { ToolDefinition } from './shared/tool.js'

const getSchedulesInput = z
  .object({
    lower: isoToTsField.describe('Range start (inclusive). ISO 8601 datetime with offset.'),
    upper: isoToTsField.describe('Range end (inclusive). ISO 8601 datetime with offset.'),
  })
  .describe('Both lower and upper are required (no current/uncompleted modes for schedules).')

type GetSchedulesInput = z.infer<typeof getSchedulesInput>

const getSchedulesOutput = z
  .array(scheduleSchema)
  .describe('List of schedules whose event_time overlaps the requested range.')

type GetSchedulesOutput = z.infer<typeof getSchedulesOutput>

export const getSchedules: ToolDefinition<GetSchedulesInput, GetSchedulesOutput> = {
  name: 'get_schedules',
  scopes: ['read:calendar'],
  annotations: {
    title: 'List schedules',
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  description: `\
List schedules (calendar events) whose ORIGIN event_time overlaps [lower, upper] — raw origin rules only, recurrences NOT expanded. Use get_expanded_schedules for the actual dates recurring events fall on; use this tool to read/edit the series definition itself.`,
  docs: `\
List / fetch / show / get schedules (calendar events / appointments / meetings / time-blocked items) for the authenticated user whose ORIGIN event_time overlaps a time range [lower, upper] (ISO 8601 with offset).

This returns ONLY raw origin events — repeating schedules come back with their recurrence rule and are NOT expanded to actual occurrence dates. If you need the real dates a recurring schedule falls on ("what's on my calendar today / this week / on date X"), use get_expanded_schedules instead. Use this tool when you want the origin rule/metadata itself (e.g. to edit the series).

All input time fields are ISO 8601 strings WITH timezone offset (e.g. "2026-05-22T10:00:00+09:00") — the server converts to Unix seconds. In responses, every absolute-time field has a sibling \`*_iso\` field (UTC ISO; for \`allday\`, a YYYY-MM-DD local date). Raw Unix-second fields are preserved alongside. The 'event_time' field is a tagged union by 'time_type' ('at' | 'period' | 'allday'). The 'repeating.option' field is a discriminated object by 'optionType' (see field description for variants). 'exclude_repeatings' lists occurrence start timestamps that have been removed from the recurrence.`,
  inputSchema: getSchedulesInput,
  outputSchema: getSchedulesOutput,
  execute: async (auth: Auth, args: unknown): Promise<GetSchedulesOutput> => {
    const { lower, upper } = getSchedulesInput.parse(args)
    const qs = new URLSearchParams({ lower: String(lower), upper: String(upper) })
    try {
      return augmentIso(
        await callOpenApi<GetSchedulesOutput>(auth, 'GET', `/v2/open/schedules/?${qs.toString()}`),
      ) as GetSchedulesOutput
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

const getExpandedSchedulesInput = z
  .object({
    lower: isoToTsField.describe('Range start (inclusive). ISO 8601 datetime with offset.'),
    upper: isoToTsField.describe('Range end (inclusive). ISO 8601 datetime with offset.'),
    limit: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Max occurrences per page (default 100, max 500 — values above 500 are clamped server-side).',
      ),
    cursor: z
      .string()
      .optional()
      .describe(
        'Opaque pagination cursor. Pass the previous response `next_cursor` verbatim to get the next page; omit for the first page.',
      ),
    lunar_calendar: lunarCalendarField,
  })
  .describe(
    'Both lower and upper are required. The window `upper - lower` must be <= 1 year (server returns 400 otherwise) — split longer spans into per-year calls.',
  )

type GetExpandedSchedulesInput = z.infer<typeof getExpandedSchedulesInput>

const getExpandedSchedulesOutput = z
  .object({
    events: z
      .record(z.string(), expandedEventSchema)
      .describe(
        'Origin metadata (normalized: uuid/name/is_todo/event_time/repeating), keyed by origin_event_id, one entry per origin appearing on this page.',
      ),
    occurrences: z
      .array(occurrenceSchema)
      .describe('Time-ordered flat list of expanded occurrences for this page.'),
    next_cursor: z
      .string()
      .nullable()
      .describe('Opaque cursor for the next page; null on the last page.'),
  })
  .describe(
    'Normalized expansion response: origin metadata (`events`) separated from per-occurrence rows (`occurrences`). Every absolute-time field carries a sibling `*_iso` (UTC ISO; allday → YYYY-MM-DD local date). Raw Unix-second fields are preserved alongside.',
  )

type GetExpandedSchedulesOutput = z.infer<typeof getExpandedSchedulesOutput>

export const getExpandedSchedules: ToolDefinition<
  GetExpandedSchedulesInput,
  GetExpandedSchedulesOutput
> = {
  name: 'get_expanded_schedules',
  scopes: ['read:calendar'],
  annotations: {
    title: 'List schedule occurrences',
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  description: `\
List schedules over [lower, upper] with repeating events EXPANDED to their actual occurrence dates (server-computed) — use for "what's on my calendar today / this week". Paginated via cursor; window <= 1 year. ${LUNAR_CALENDAR_HINT} Call describe_tool("get_expanded_schedules") for the normalized events/occurrences response shape.`,
  docs: `\
List schedules over a time range [lower, upper] with REPEATING EVENTS EXPANDED to their actual occurrence dates — the server computes each recurrence turn (weekday accrual, month-end skip, leap year, lunar) so you never calculate dates yourself.

USE THIS (not get_schedules) whenever you need the real dates a recurring schedule falls on — e.g. "what's on my calendar today / this week / next month", "when does my weekly meeting actually happen". get_schedules returns ONLY raw origin rules and does NOT expand recurrences.

Response is normalized: 'events' maps origin_event_id → the origin schedule (metadata + repeating rule, one entry per origin); 'occurrences' is a time-ordered flat list of { origin_event_id, turn, event_time } — look up names/tags in 'events'. Paginated: pass the previous 'next_cursor' back via 'cursor' until it is null. Window must be <= 1 year. To advance an occurrence via replace_schedule_occurrence / exclude_schedule_occurrence, take the origin from 'events' and the occurrence's event_time.

${LUNAR_CALENDAR_HINT} The three standards disagree on which day a lunar date lands on in some years, so a wrong guess shifts those occurrences by a day or more; leaving it out keeps the server default ('chinese') instead of asserting a standard the user never stated.

All input time fields are ISO 8601 strings WITH timezone offset (e.g. "2026-05-22T10:00:00+09:00") — the server converts to Unix seconds. In responses, every absolute-time field has a sibling \`*_iso\` field (UTC ISO; for \`allday\`, a YYYY-MM-DD local date). Raw Unix-second fields are preserved alongside.`,
  inputSchema: getExpandedSchedulesInput,
  outputSchema: getExpandedSchedulesOutput,
  execute: async (auth: Auth, args: unknown): Promise<GetExpandedSchedulesOutput> => {
    const { lower, upper, limit, cursor, lunar_calendar } = getExpandedSchedulesInput.parse(args)
    const qs = new URLSearchParams({ lower: String(lower), upper: String(upper) })
    if (limit !== undefined) qs.set('limit', String(limit))
    if (cursor !== undefined) qs.set('cursor', cursor)
    if (lunar_calendar !== undefined) qs.set('lunar_calendar', lunar_calendar)
    try {
      return augmentIso(
        await callOpenApi<GetExpandedSchedulesOutput>(
          auth,
          'GET',
          `/v2/open/schedules/expanded?${qs.toString()}`,
        ),
      ) as GetExpandedSchedulesOutput
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

const scheduleInputSchema = z
  .object({
    name: z.string().min(1).describe('Display name for the schedule (non-empty).'),
    event_time: eventTimeInputSchema.describe(
      "Required. Tagged union by 'time_type' ('at' | 'period' | 'allday'). Unlike todos, schedules must always have a time.",
    ),
    event_tag_id: z
      .string()
      .optional()
      .describe('Optional tag uuid to categorize this schedule.'),
    repeating: repeatingInputSchema.optional().describe('Optional recurrence rule.'),
    notification_options: notificationOptionsInputSchema
      .optional()
      .describe(
        "Optional notification options. Each item is discriminated by 'type_text' and must fit the event's all-day-ness — see describe_tool docs for allowed values.",
      ),
    show_turns: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        'Per-occurrence visibility map for repeating schedules (opaque key→value object). Usually omitted on creation; the server fills defaults.',
      ),
  })
  .describe(
    'Schedule creation payload (used by create_schedule and the `new` field of replace_schedule_occurrence / branch_schedule_repeating). The owner is taken from the auth context — never pass userId here.',
  )

const createScheduleInput = scheduleInputSchema

type CreateScheduleInput = z.infer<typeof createScheduleInput>

const createScheduleOutput = scheduleSchema

type CreateScheduleOutput = z.infer<typeof createScheduleOutput>

export const createSchedule: ToolDefinition<CreateScheduleInput, CreateScheduleOutput> = {
  name: 'create_schedule',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Create schedule',
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  description: `\
Create a new schedule (calendar event) for the authenticated user. Unlike todos, 'event_time' is required. Returns the created schedule with its uuid.`,
  docs: `\
Create a new schedule (calendar event) for the authenticated user. Returns the created schedule with its assigned uuid.

Unlike todos, schedules require an 'event_time'. The 'event_time' field is a tagged union by 'time_type' ('at' | 'period' | 'allday'). The 'repeating.option' field is a discriminated object by 'optionType' (see field description for variants). All input time fields are ISO 8601 strings WITH timezone offset (e.g. "2026-05-22T10:00:00+09:00") — the server converts to Unix seconds. In responses, every absolute-time field has a sibling \`*_iso\` field (UTC ISO; for \`allday\`, a YYYY-MM-DD local date). Raw Unix-second fields are preserved alongside.

${notificationOptionsDocs}`,
  inputSchema: createScheduleInput,
  outputSchema: createScheduleOutput,
  execute: async (auth: Auth, args: unknown): Promise<CreateScheduleOutput> => {
    const body = createScheduleInput.parse(args)
    try {
      return augmentIso(
        await callOpenApi<CreateScheduleOutput>(auth, 'POST', '/v2/open/schedules/', body),
      ) as CreateScheduleOutput
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

const updateScheduleInput = z
  .object({
    schedule_id: z.string().min(1).describe('UUID of the schedule to update.'),
    name: z.string().optional().describe('New display name. Omit to keep unchanged.'),
    event_time: eventTimeInputSchema
      .optional()
      .describe('Replacement event_time. Omit to keep unchanged.'),
    event_tag_id: z
      .string()
      .optional()
      .describe('Tag uuid to reassign this schedule to. Omit to keep unchanged.'),
    repeating: repeatingInputSchema
      .optional()
      .describe('Replacement recurrence rule. Omit to keep unchanged.'),
    notification_options: notificationOptionsInputSchema
      .optional()
      .describe(
        "Replaces the whole notification list (send [] to clear). Omit to keep unchanged. Each item is discriminated by 'type_text' — see describe_tool docs for allowed values.",
      ),
    show_turns: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        'Replacement per-occurrence visibility map (opaque key→value object). Omit to keep unchanged.',
      ),
  })
  .describe(
    'Partial update for an existing schedule (PATCH). All body fields except schedule_id are optional — only the fields you provide are applied.',
  )

type UpdateScheduleInput = z.infer<typeof updateScheduleInput>

const updateScheduleOutput = scheduleSchema

type UpdateScheduleOutput = z.infer<typeof updateScheduleOutput>

export const updateSchedule: ToolDefinition<UpdateScheduleInput, UpdateScheduleOutput> = {
  name: 'update_schedule',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Update schedule',
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  description: `\
Partially update a schedule (PATCH) — only the fields you provide are applied. Note: recurrence-rule changes apply globally (past occurrences too); to change the rule only from a point onward use branch_schedule_repeating.`,
  docs: `\
Partially update a schedule's fields (PATCH). Returns the full updated schedule.

Only the fields you include in the body are applied — omitted fields stay as-is. The 'event_time' field is a tagged union by 'time_type' ('at' | 'period' | 'allday'). The 'repeating.option' field is a discriminated object by 'optionType' (see field description for variants). All input time fields are ISO 8601 strings WITH timezone offset (e.g. "2026-05-22T10:00:00+09:00") — the server converts to Unix seconds. In responses, every absolute-time field has a sibling \`*_iso\` field (UTC ISO; for \`allday\`, a YYYY-MM-DD local date). Raw Unix-second fields are preserved alongside.

${notificationOptionsDocs}`,
  inputSchema: updateScheduleInput,
  outputSchema: updateScheduleOutput,
  execute: async (auth: Auth, args: unknown): Promise<UpdateScheduleOutput> => {
    const { schedule_id, ...body } = updateScheduleInput.parse(args)
    try {
      return augmentIso(
        await callOpenApi<UpdateScheduleOutput>(
          auth,
          'PATCH',
          `/v2/open/schedules/${encodeURIComponent(schedule_id)}`,
          body,
        ),
      ) as UpdateScheduleOutput
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

const excludeScheduleOccurrenceInput = z
  .object({
    schedule_id: z.string().min(1).describe('UUID of the repeating schedule.'),
    exclude_repeatings: isoToTsField.describe(
      "ISO 8601 datetime of the single occurrence to exclude. Must be one of the origin's repeating occurrence start times.",
    ),
  })
  .describe(
    'Body for excluding one occurrence of a repeating schedule. The origin schedule is updated in place — its `exclude_repeatings` array grows by one entry.',
  )

type ExcludeScheduleOccurrenceInput = z.infer<typeof excludeScheduleOccurrenceInput>

const excludeScheduleOccurrenceOutput = scheduleSchema

type ExcludeScheduleOccurrenceOutput = z.infer<typeof excludeScheduleOccurrenceOutput>

export const excludeScheduleOccurrence: ToolDefinition<
  ExcludeScheduleOccurrenceInput,
  ExcludeScheduleOccurrenceOutput
> = {
  name: 'exclude_schedule_occurrence',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Skip one schedule occurrence',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  description: `\
Skip (cancel) a single occurrence of a repeating schedule; the rest of the recurrence continues. To replace the occurrence with a one-off use replace_schedule_occurrence; to change the rule going forward use branch_schedule_repeating.`,
  docs: `\
Skip a single occurrence of a repeating schedule, leaving the rest of the recurrence intact. Returns the updated origin schedule (with the timestamp added to its 'exclude_repeatings').

Decision guide for the agent:
  - Use this when the user wants to cancel/skip just one occurrence and keep the recurrence as-is.
  - To replace that occurrence with a one-off schedule (different fields), use replace_schedule_occurrence instead.
  - To switch the recurrence rule itself from a certain point forward (e.g. daily → weekly starting next Monday), use branch_schedule_repeating.

All input time fields are ISO 8601 strings WITH timezone offset (e.g. "2026-05-22T10:00:00+09:00") — the server converts to Unix seconds. In responses, every absolute-time field has a sibling \`*_iso\` field (UTC ISO; for \`allday\`, a YYYY-MM-DD local date). Raw Unix-second fields are preserved alongside.`,
  inputSchema: excludeScheduleOccurrenceInput,
  outputSchema: excludeScheduleOccurrenceOutput,
  execute: async (
    auth: Auth,
    args: unknown,
  ): Promise<ExcludeScheduleOccurrenceOutput> => {
    const { schedule_id, ...body } = excludeScheduleOccurrenceInput.parse(args)
    try {
      return augmentIso(
        await callOpenApi<ExcludeScheduleOccurrenceOutput>(
          auth,
          'PATCH',
          `/v2/open/schedules/${encodeURIComponent(schedule_id)}/exclude`,
          body,
        ),
      ) as ExcludeScheduleOccurrenceOutput
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

const replaceScheduleOccurrenceInput = z
  .object({
    schedule_id: z.string().min(1).describe('UUID of the origin (repeating) schedule.'),
    new: scheduleInputSchema.describe(
      'Replacement one-off schedule payload (creates a new schedule for the skipped slot). Same shape as create_schedule body.',
    ),
    exclude_repeatings: isoToTsField.describe(
      "ISO 8601 datetime of the occurrence to exclude on the origin. The origin's repeating continues, this single slot is excluded.",
    ),
  })
  .describe(
    'Body for replacing a single occurrence: creates a new schedule AND excludes that occurrence from the origin in one transaction.',
  )

type ReplaceScheduleOccurrenceInput = z.infer<typeof replaceScheduleOccurrenceInput>

export const replaceScheduleOccurrenceOutput = z
  .object({
    updated_origin: scheduleSchema.describe(
      'The origin (repeating) schedule with the excluded occurrence added to `exclude_repeatings`.',
    ),
    new_schedule: scheduleSchema.describe('The newly created one-off replacement schedule.'),
  })
  .describe('Result of replace_schedule_occurrence.')

type ReplaceScheduleOccurrenceOutput = z.infer<typeof replaceScheduleOccurrenceOutput>

export const replaceScheduleOccurrence: ToolDefinition<
  ReplaceScheduleOccurrenceInput,
  ReplaceScheduleOccurrenceOutput
> = {
  name: 'replace_schedule_occurrence',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Replace one schedule occurrence',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  description: `\
Replace a single occurrence of a repeating schedule with a one-off schedule (the origin recurrence continues for other slots). Returns updated_origin and new_schedule. To merely skip the slot use exclude_schedule_occurrence.`,
  docs: `\
Replace a single occurrence of a repeating schedule with a one-off schedule. The origin's recurrence continues for all other occurrences; only this slot is replaced. Returns both the updated origin and the new schedule.

Decision guide for the agent:
  - Use this when the user wants to *replace* one occurrence (different name/time/details) while keeping the rest of the recurrence.
  - To merely cancel/skip an occurrence without a replacement, use exclude_schedule_occurrence.
  - To switch the recurrence rule itself from a certain point forward (e.g. daily → weekly starting next Monday), use branch_schedule_repeating.

The 'event_time' field is a tagged union by 'time_type' ('at' | 'period' | 'allday'). All input time fields are ISO 8601 strings WITH timezone offset (e.g. "2026-05-22T10:00:00+09:00") — the server converts to Unix seconds. In responses, every absolute-time field has a sibling \`*_iso\` field (UTC ISO; for \`allday\`, a YYYY-MM-DD local date). Raw Unix-second fields are preserved alongside.

${notificationOptionsDocs}`,
  inputSchema: replaceScheduleOccurrenceInput,
  outputSchema: replaceScheduleOccurrenceOutput,
  execute: async (
    auth: Auth,
    args: unknown,
  ): Promise<ReplaceScheduleOccurrenceOutput> => {
    const { schedule_id, ...body } = replaceScheduleOccurrenceInput.parse(args)
    try {
      return augmentIso(
        await callOpenApi<ReplaceScheduleOccurrenceOutput>(
          auth,
          'POST',
          `/v2/open/schedules/${encodeURIComponent(schedule_id)}/exclude`,
          body,
        ),
      ) as ReplaceScheduleOccurrenceOutput
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

const branchScheduleRepeatingInput = z
  .object({
    schedule_id: z.string().min(1).describe('UUID of the origin (repeating) schedule.'),
    new: scheduleInputSchema.describe(
      'New schedule that continues from the branch point. Typically a repeating schedule whose `repeating.start` equals the branch point.',
    ),
    end_time: isoToTsField.describe(
      "ISO 8601 datetime at which the origin's recurrence ends and the new schedule takes over.",
    ),
  })
  .describe(
    "Body for branching: caps the origin's recurrence at `end_time` and starts a new schedule for the remainder.",
  )

type BranchScheduleRepeatingInput = z.infer<typeof branchScheduleRepeatingInput>

export const branchScheduleRepeatingOutput = z
  .object({
    new: scheduleSchema.describe('The new schedule that takes over from the branch point.'),
    origin: scheduleSchema.describe(
      "The origin schedule with its recurrence ended at `end_time`.",
    ),
  })
  .describe('Result of branch_schedule_repeating.')

type BranchScheduleRepeatingOutput = z.infer<typeof branchScheduleRepeatingOutput>

export const branchScheduleRepeating: ToolDefinition<
  BranchScheduleRepeatingInput,
  BranchScheduleRepeatingOutput
> = {
  name: 'branch_schedule_repeating',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Split repeating schedule',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  description: `\
Cut a repeating schedule at 'end_time' and start a new schedule from there — past occurrences stay on the origin. Use when the recurrence rule changes from a point onward. Call describe_tool("branch_schedule_repeating") for the decision guide vs update/replace/exclude.`,
  docs: `\
Cut a repeating schedule at a point in time and start a new schedule from there. Past occurrences stay on the origin; from \`end_time\` the new schedule takes over. Response has 'new' (the branch schedule) and 'origin' (the capped origin).

Decision guide for the agent:
  - Use this when the recurrence definition itself changes from a certain point forward (e.g. user says "from next Monday, switch to weekly Tue/Thu instead of daily").
  - update_schedule modifies the recurrence rule globally (affects past occurrences too, because the rule is recomputed from start). Use this branch tool when the rule change should apply only from a point onward and past occurrences must be preserved.
  - To replace only one occurrence while keeping the recurrence, use replace_schedule_occurrence.
  - To skip one occurrence with no replacement, use exclude_schedule_occurrence.

All input time fields are ISO 8601 strings WITH timezone offset (e.g. "2026-05-22T10:00:00+09:00") — the server converts to Unix seconds. In responses, every absolute-time field has a sibling \`*_iso\` field (UTC ISO; for \`allday\`, a YYYY-MM-DD local date). Raw Unix-second fields are preserved alongside.

${notificationOptionsDocs}`,
  inputSchema: branchScheduleRepeatingInput,
  outputSchema: branchScheduleRepeatingOutput,
  execute: async (
    auth: Auth,
    args: unknown,
  ): Promise<BranchScheduleRepeatingOutput> => {
    const { schedule_id, ...body } = branchScheduleRepeatingInput.parse(args)
    try {
      return augmentIso(
        await callOpenApi<BranchScheduleRepeatingOutput>(
          auth,
          'POST',
          `/v2/open/schedules/${encodeURIComponent(schedule_id)}/branch_repeating`,
          body,
        ),
      ) as BranchScheduleRepeatingOutput
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}

const deleteScheduleInput = z
  .object({
    schedule_id: z.string().min(1).describe('UUID of the schedule to delete.'),
    confirmToken: z
      .string()
      .optional()
      .describe(
        'Echo back the token returned by the first call to actually execute the deletion. Omit on the first call to receive a confirmToken.',
      ),
  })
  .describe(
    'Delete a schedule. This is a CONFIRM-gated tool — see the tool description for the two-step flow.',
  )

type DeleteScheduleInput = z.infer<typeof deleteScheduleInput>

const deleteScheduleOutput = confirmableStatusSchema.describe(
  'CONFIRM-gated tool result. First call: { status:"confirm_required", message, confirmToken, action, target } — no backend mutation. Second call (with confirmToken): { status:"ok" } after actual deletion. Note: the openAPI returns HTTP 201 (not 200) for schedule delete — the payload shape is still {status:"ok"}. Any additional fields the openAPI returns are preserved verbatim (raw passthrough).',
)

type DeleteScheduleOutput = z.infer<typeof deleteScheduleOutput>

export const deleteSchedule: ToolDefinition<DeleteScheduleInput, DeleteScheduleOutput> = {
  name: 'delete_schedule',
  scopes: ['write:calendar'],
  annotations: {
    title: 'Delete schedule',
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: false,
  },
  description: `\
Permanently delete a schedule including all repeating occurrences. CONFIRM-gated: first call returns a confirmToken — re-call with it to execute (see server instructions). Call describe_tool("delete_schedule") for smaller-scope alternatives (skip/replace/branch one part).`,
  docs: `\
Permanently delete a schedule (including all of its repeating occurrences if any). CONFIRM-gated: the first call does NOT delete — it returns a confirmToken that must be echoed back to actually execute.

Two-step flow:
  1. Call with { schedule_id }. Response is { status: 'confirm_required', message, confirmToken, action, target }. No backend mutation has happened.
  2. Surface 'message' to the end user. If they approve, re-call with { schedule_id, confirmToken } using the SAME schedule_id. The token expires in 5 minutes and is bound to this user + tool + args.

Decision guide for repeating schedules (pick the smallest scope that matches the user's intent):
  - Skip a single occurrence (no replacement, series continues): exclude_schedule_occurrence.
  - Replace a single occurrence with a one-off (series continues): replace_schedule_occurrence.
  - Switch the recurrence rule itself from a certain point forward (e.g. daily → weekly starting next Monday): branch_schedule_repeating.
  - Remove the entire series outright: this tool (delete_schedule).`,
  inputSchema: deleteScheduleInput,
  outputSchema: deleteScheduleOutput,
  execute: async (auth: Auth, args: unknown): Promise<DeleteScheduleOutput> => {
    const parsed = deleteScheduleInput.parse(args)
    const target = { schedule_id: parsed.schedule_id }

    if (parsed.confirmToken === undefined) {
      return buildConfirmRequired(
        'delete_schedule',
        target,
        auth.userId,
        `This will permanently delete schedule '${parsed.schedule_id}' and all of its occurrences. Re-call delete_schedule with the same arguments plus the returned confirmToken to proceed. The token expires in 5 minutes.`,
      )
    }

    ensureConfirmToken(parsed.confirmToken, 'delete_schedule', target, auth.userId)

    try {
      return await callOpenApi<DeleteScheduleOutput>(
        auth,
        'DELETE',
        `/v2/open/schedules/${encodeURIComponent(parsed.schedule_id)}`,
      )
    } catch (e) {
      return wrapOpenApiError(e)
    }
  },
}
