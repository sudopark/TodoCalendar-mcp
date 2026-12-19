import { z } from 'zod'
import { parseOffsetSeconds, stripIso } from './time.js'

const TS_SEC =
  'Unix epoch seconds (UTC). Convert with `new Date(value * 1000)` if a wall-clock representation is needed.'

const eventTimeAt = z.object({
  time_type: z.literal('at'),
  timestamp: z.number().describe(TS_SEC),
})

const eventTimePeriod = z.object({
  time_type: z.literal('period'),
  period_start: z.number().describe(TS_SEC),
  period_end: z.number().describe(TS_SEC),
})

const eventTimeAllDay = z.object({
  time_type: z.literal('allday'),
  period_start: z.number().describe(TS_SEC),
  period_end: z.number().describe(TS_SEC),
  seconds_from_gmt: z.number().describe('Timezone offset in seconds east of UTC.'),
})

export const eventTimeSchema = z
  .discriminatedUnion('time_type', [eventTimeAt, eventTimePeriod, eventTimeAllDay])
  .describe(
    "Tagged union by `time_type`: 'at' (single moment), 'period' (start..end), 'allday' (date range with timezone). Responses include the following `*_iso` siblings: 'at' → timestamp_iso (UTC ISO); 'period' → period_start_iso + period_end_iso (UTC ISO); 'allday' → period_start_iso + period_end_iso (YYYY-MM-DD local date computed from `seconds_from_gmt`). Raw Unix-second fields are preserved alongside.",
  )

export const occurrenceSchema = z
  .object({
    origin_event_id: z
      .string()
      .describe('UUID of the origin event. Look up its full metadata in the response `events` map.'),
    turn: z
      .number()
      .int()
      .describe(
        '1-based occurrence number counted from `repeating.start` (non-repeating events are always 1). Excluded occurrences do NOT consume a turn (subsequent numbers are not shifted). Synthesize a stable occurrence id as `"{origin_event_id}:{turn}"` if needed.',
      ),
    event_time: eventTimeSchema.describe(
      'Computed event_time for THIS occurrence (Unix seconds; `*_iso` siblings added in the response).',
    ),
  })
  .describe(
    'A single expanded occurrence of an event. Lightweight — origin metadata (name, tags, repeating rule) lives once in the response `events` map, keyed by `origin_event_id`.',
  )

const ISO_DESC =
  "ISO 8601 datetime with timezone offset (e.g. \"2026-05-22T10:00:00+09:00\" or \"...Z\"). Server converts to Unix epoch seconds. Use the end user's timezone offset."

// 공통 ISO 8601 → Unix epoch seconds 변환. transform context에 issue를 추가하고 실패 시 z.NEVER.
// offset 필수: naked datetime은 ISO 8601 상 "타임존 미지정"이고 Date.parse가 로컬 TZ로 해석해
// 실행 머신(Cloud Run vs dev)마다 다른 ts가 나옴. UTC도 'Z' 명시 필요.
const isoStringToTs = (s: string, ctx: z.RefinementCtx): number => {
  const ms = Date.parse(s)
  if (Number.isNaN(ms)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `invalid ISO 8601 datetime: ${s}` })
    return z.NEVER
  }
  try {
    parseOffsetSeconds(s)
  } catch (e) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: (e as Error).message })
    return z.NEVER
  }
  return Math.floor(ms / 1000)
}

// ISO 8601 문자열을 받아 Unix epoch seconds로 변환하는 입력 전용 스키마.
// 잘못된 ISO는 zod 검증 에러 → tool이 throw(백엔드 호출 X).
const isoToTs = z.string().transform((s, ctx) => isoStringToTs(s, ctx))

export const isoToTsField = isoToTs.describe(ISO_DESC)

// zod enum이 아니라 optional string — 서버는 목록 밖/누락 값을 400 없이 'chinese'로 계산한다.
// 클라에서 enum으로 막으면 그 fallback 규칙과 어긋나고, 새 기준이 추가될 때 이 패키지가 선행 배포돼야 한다.
export const lunarCalendarField = z
  .string()
  .optional()
  .describe(
    "Lunar calendar standard used to compute lunar repeating occurrences: 'chinese' (UTC+8), 'dangi' (UTC+9, Korean), 'vietnamese' (UTC+7). Omit unless you know the end user's standard — a missing or unrecognized value is computed as 'chinese'. Affects lunar repeating rules only.",
  )

// 두 expanded tool의 description·docs가 공유 — drift 방지.
export const LUNAR_CALENDAR_HINT =
  "Optional 'lunar_calendar' ('chinese' | 'dangi' | 'vietnamese') selects the standard for lunar recurrences; pass it only when the end user's standard is known and leave it out otherwise — never guess."

const eventTimeAtIso = z.object({ time_type: z.literal('at'), timestamp: z.string() })
const eventTimePeriodIso = z.object({
  time_type: z.literal('period'),
  period_start: z.string(),
  period_end: z.string(),
})
const eventTimeAllDayIso = z.object({
  time_type: z.literal('allday'),
  period_start: z.string(),
  period_end: z.string(),
})

// 입력 event_time: ISO 문자열을 받아 openAPI body 모양(ts + allday의 seconds_from_gmt)으로 transform.
export const eventTimeInputSchema = z
  .discriminatedUnion('time_type', [eventTimeAtIso, eventTimePeriodIso, eventTimeAllDayIso])
  .transform((v, ctx) => {
    switch (v.time_type) {
      case 'at':
        return { time_type: 'at' as const, timestamp: isoStringToTs(v.timestamp, ctx) }
      case 'period':
        return {
          time_type: 'period' as const,
          period_start: isoStringToTs(v.period_start, ctx),
          period_end: isoStringToTs(v.period_end, ctx),
        }
      case 'allday': {
        let secondsFromGmt = 0
        try {
          secondsFromGmt = parseOffsetSeconds(v.period_start)
        } catch (e) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: (e as Error).message })
        }
        return {
          time_type: 'allday' as const,
          period_start: isoStringToTs(v.period_start, ctx),
          period_end: isoStringToTs(v.period_end, ctx),
          seconds_from_gmt: secondsFromGmt,
        }
      }
    }
  })
  .describe(
    "Input event_time. Tagged union by `time_type` ('at' | 'period' | 'allday'). All time fields are ISO 8601 strings WITH timezone offset; the server converts to Unix epoch seconds. For 'allday', seconds_from_gmt is derived from the offset (do not pass it).",
  )

// 입력 repeating: start/end를 ISO로 받아 ts로 transform. option은 opaque passthrough.
export const repeatingInputSchema = z
  .object({
    start: z.string(),
    option: z.unknown(),
    end: z.string().nullish(),
    end_count: z.number().nullish(),
  })
  .transform((v, ctx) => ({
    start: isoStringToTs(v.start, ctx),
    option: v.option,
    ...(v.end !== undefined && v.end !== null ? { end: isoStringToTs(v.end, ctx) } : {}),
    ...(v.end_count !== undefined && v.end_count !== null ? { end_count: v.end_count } : {}),
  }))
  .describe(
    'Input recurrence rule. `start`/`end` are ISO 8601 strings (server → Unix seconds). `option` is the discriminated recurrence object (see repeatingSchema description).',
  )

// option은 string처럼 보이지만 실제로는 optionType 디스크리미네이터 object.
// Source of truth: TodoCalendar/Repository/.../EventRepeatingOption+CodableMapper.swift (snapshot 2026-05-10).
const repeatingOptionDescribe = `\
Recurrence rule object discriminated by 'optionType'. Variants:
  - { optionType: 'every_day', interval: int(1..999) }
  - { optionType: 'every_week', interval: int(1..5), dayOfWeek: int[] (1=Sun..7=Sat), timeZone: IANA id }
  - { optionType: 'every_month', interval: int(1..11), monthDaySelection: { days: int[] (1..31) } | { weekOrdinals: ({ isLast: true } | { isLast: false, seq: int })[], weekDays: int[] (1=Sun..7=Sat) }, timeZone: IANA id }
  - { optionType: 'every_year', interval: int(1..99), months: int[] (1..12), weekOrdinals: ({ isLast: true } | { isLast: false, seq: int })[], dayOfWeek: int[] (1=Sun..7=Sat), timeZone: IANA id }
  - { optionType: 'every_year_some_day', interval: int(>=1), month: int(1..12), day: int(1..31), timeZone: IANA id }
  - { optionType: 'lunar_calendar_every_year', month: int(1..12), day: int(1..30), timeZone: IANA id }
NOTE on key naming asymmetry across variants: 'every_month.monthDaySelection' uses 'weekDays' (plural form via 'monthDaySelection.weekDays') while 'every_year' uses 'dayOfWeek' (singular field name, holds an array). Don't confuse the two when round-tripping. Snapshot of TodoCalendar iOS EventRepeatingOption+CodableMapper.swift as of 2026-05-10.`

export const repeatingSchema = z
  .object({
    start: z.number().describe(TS_SEC),
    option: z.unknown().describe(repeatingOptionDescribe),
    end: z.number().nullish().describe(`${TS_SEC} Null if no end date.`),
    end_count: z.number().nullish().describe('Number of occurrences. Null if not capped by count.'),
  })
  .describe('Recurrence rule with start, option payload, and optional end (date or count). Responses also include `start_iso` / `end_iso` (UTC ISO).')

// 모양만 강제한다. 정수 여부·before_seconds 허용값·종일 적합성은 openAPI 가 presets.json 으로 판정 (Functions#364).
// .int() 는 JSON Schema 에 safe-integer 범위를 붙여 쓰기 tool 7개의 tools/list 페이로드를 불린다.
const notificationOptionInput = z.discriminatedUnion('type_text', [
  z.object({ type_text: z.literal('at_time') }),
  z.object({ type_text: z.literal('before'), before_seconds: z.number() }),
  z.object({ type_text: z.literal('allDay9AM') }),
  z.object({ type_text: z.literal('allDay12AM') }),
  z.object({ type_text: z.literal('allDay9AMBefore'), before_seconds: z.number() }),
  z.object({
    type_text: z.literal('custom'),
    custom_components: z
      .object({
        year: z.number(),
        month: z.number(),
        day: z.number(),
        hour: z.number(),
        minute: z.number(),
        second: z.number().optional(),
      })
      .describe("Wall-clock time in the receiving device's local timezone (not an epoch)."),
  }),
])

export const notificationOptionsInputSchema = z
  .array(notificationOptionInput)
  .describe(
    "Notification options discriminated by 'type_text'. Non all-day events: 'at_time' | 'before'. All-day events: 'allDay9AM' | 'allDay12AM' | 'allDay9AMBefore'. Either: 'custom'.",
  )

export const notificationOptionsDocs = `\
Notification options (\`notification_options\`): an array of objects discriminated by 'type_text'. The openAPI rejects (400 InvalidParameter) values outside these presets and options that don't fit the event's all-day-ness.
  - Non all-day events (event_time 'at' | 'period'):
    - { type_text: 'at_time' } — at the start time
    - { type_text: 'before', before_seconds } — before_seconds ∈ 60, 300, 600, 900, 1800, 3600, 7200, 86400, 172800, 604800
  - All-day events (event_time 'allday'):
    - { type_text: 'allDay9AM' } — 09:00 on the day
    - { type_text: 'allDay12AM' } — 12:00 NOON on the day (not midnight)
    - { type_text: 'allDay9AMBefore', before_seconds } — 09:00, N days before; before_seconds ∈ 86400, 172800, 604800
  - Either: { type_text: 'custom', custom_components: { year, month, day, hour, minute, second? } } — integer wall-clock time in the receiving device's local timezone (not an epoch, not ISO).
Todos without event_time are never notified. On update_todo / update_schedule the list is replaced as a whole; when switching event_time between all-day and non all-day, send fitting notification_options in the same call — otherwise the stored options are re-validated against the new event_time and the call fails with 400.`

// 출력은 런타임 unknown — complete_todo origin echo 가 todoSchema 를 parse 하므로 타입을 박으면 저장된 옵션이 거절될 수 있다.
const notificationOptionsOutputField = z
  .array(z.unknown())
  .nullish()
  .describe(
    "Notification options, same shape as the write tools' input: items discriminated by 'type_text' ('at_time' | 'before' + before_seconds | 'allDay9AM' | 'allDay12AM' | 'allDay9AMBefore' + before_seconds | 'custom' + custom_components).",
  )

export const todoSchema = z
  .object({
    uuid: z.string().describe('Stable id used to reference this todo in subsequent calls.'),
    userId: z
      .string()
      .describe(
        'Owner user id as recorded by the openAPI. Typically the authenticated caller; preserved verbatim so consumers can audit/cache the raw payload.',
      ),
    name: z.string(),
    // openAPI는 시간이 붙은 todo 응답에서 이 필드를 생략한다. 필수로 두면 (a) 검증하는
    // 클라이언트가 정상 응답을 거부하고, (b) complete_todo가 get_todos 페이로드를 그대로
    // echo하는 문서화된 경로에서 400으로 막힌다.
    is_current: z
      .boolean()
      .optional()
      .describe(
        'True if this is a "current" (non-time-bound) todo that should always be visible until completed. Absent means not current — the openAPI omits the field for time-bound todos.',
      ),
    create_timestamp: z.number().describe(TS_SEC),
    event_tag_id: z.string().nullish(),
    event_time: eventTimeSchema.optional(),
    repeating: repeatingSchema.optional(),
    notification_options: notificationOptionsOutputField,
    repeating_turn: z
      .string()
      .nullish()
      .describe('For repeating todos: identifier of the specific occurrence (turn).'),
  })
  .describe('A todo item. Raw Unix-second timestamps are preserved; responses also include `create_timestamp_iso` and `event_time` / `repeating` `*_iso` siblings (see those schemas).')

// complete_todo 의 'origin' 은 이전 응답을 서버로 되돌리는 echo 통로다. 구조 검증은 openAPI 몫 —
// todoSchema 를 그대로 입력 게이트로 쓰면 (a) get_expanded_todos 의 events 항목처럼 정규화돼
// 내려온 origin(userId·create_timestamp 없음)을 openAPI 는 받는데 우리가 먼저 거부하고,
// (b) unknown 키가 strip 돼 openAPI 가 새로 내려준 필드가 완료 스냅샷에서 사라진다 (§6 위반).
// 필드 이름·설명은 JSON Schema 에 그대로 남아 LLM 문서 채널은 유지된다. uuid 만 필수로 남긴다 —
// get_todos·events 어느 쪽에서 가져와도 항상 있고, 빈 객체를 origin 으로 보내는 호출을 조기에 끊는다.
export const todoOriginEchoSchema = todoSchema
  .partial()
  .required({ uuid: true })
  .loose()
  .transform(stripIso)

export const doneTodoSchema = z
  .object({
    uuid: z.string().describe('Done-todo id (distinct from the original todo uuid).'),
    userId: z.string(),
    name: z.string(),
    origin_event_id: z
      .string()
      .nullish()
      .describe('UUID of the originating todo, if this was completed from one.'),
    done_at: z.number().nullish().describe(`${TS_SEC} Null if completion time is unknown.`),
    event_time: eventTimeSchema.optional(),
    event_tag_id: z.string().nullish(),
    notification_options: notificationOptionsOutputField,
  })
  .describe('A completed (done) todo. Raw Unix-second timestamps are preserved; responses also include `done_at_iso` and `event_time` `*_iso` siblings.')

// PUT 이 문서를 통째로 교체해 생략한 필드가 지워지므로 전부 required 로 받고 unknown 키도 보존한다.
export const doneTodoEchoSchema = doneTodoSchema
  .extend({
    uuid: z.string().min(1).describe('Id of the done-todo to replace.'),
    event_time: eventTimeSchema.nullable(),
  })
  .required()
  .partial({ userId: true })
  .loose()
  .transform((done) => stripIso(done) as typeof done)

export const scheduleSchema = z
  .object({
    uuid: z.string(),
    userId: z.string(),
    name: z.string(),
    event_tag_id: z.string().nullish(),
    event_time: eventTimeSchema.optional(),
    repeating: repeatingSchema.optional(),
    notification_options: notificationOptionsOutputField,
    show_turns: z
      .record(z.string(), z.unknown())
      .nullish()
      .describe(
        'Per-occurrence visibility map for repeating schedules (opaque key→value object).',
      ),
    exclude_repeatings: z
      .array(z.number())
      .nullish()
      .describe(
        `Occurrence start timestamps that are excluded from the recurrence. Each value is a Unix epoch second. A sibling \`exclude_repeatings_iso: string[]\` (UTC ISO) is included in the response.`,
      ),
  })
  .describe('A schedule (calendar event). Raw Unix-second timestamps are preserved; responses also include `event_time` / `repeating` `*_iso` siblings and `exclude_repeatings_iso` (UTC ISO array).')

// expanded 응답의 `events` 값 — todo/schedule 공통 정규화 객체. openAPI(#244)가 full 엔티티가
// 아니라 uuid/name/is_todo/event_time/repeating만 내려준다 (userId·create_timestamp·is_current·
// event_tag_id 상세·show_turns·exclude_repeatings 등은 occurrence 응답에서 생략). full
// todoSchema/scheduleSchema를 재사용하면 outputSchema 검증 클라(Inspector 등)가 누락 필드로 거부함.
export const expandedEventSchema = z
  .object({
    uuid: z.string().describe('Origin event uuid — matches occurrences[].origin_event_id.'),
    name: z.string(),
    is_todo: z
      .boolean()
      .describe('Discriminator — true → origin is a todo, false → a schedule.'),
    event_tag_id: z.string().nullish().describe('Tag uuid, if categorized. Omitted when untagged.'),
    event_time: eventTimeSchema.optional(),
    repeating: repeatingSchema.optional(),
  })
  .describe(
    'Normalized origin metadata in an expanded response `events` map. Lighter than the full todo/schedule entity — only uuid/name/is_todo/event_time/repeating (userId, create_timestamp, etc. are omitted). Responses also include `event_time`/`repeating` `*_iso` siblings.',
  )

export const eventTagSchema = z
  .object({
    uuid: z.string(),
    userId: z.string(),
    name: z.string(),
    color_hex: z
      .string()
      .nullish()
      .describe('Hex color code (e.g. "#ff8800"). Null if using the default color.'),
  })
  .describe('Event tag/category for grouping todos and schedules.')

export const eventDetailSchema = z
  .object({
    place: z.string().nullish(),
    url: z.string().nullish(),
    memo: z.string().nullish(),
  })
  .describe('Optional metadata attached to a todo or schedule.')

// foremost event = 사용자당 단일 "가장 중요한 이벤트" 포인터. `event`는 `is_todo`로 분기된
// 대상 todo/schedule 원본. 미지정(unset) 상태에선 응답이 빈 객체 `{}` — 전 필드 optional.
// outputSchema는 §6 문서 채널 전용이라 union의 엄밀한 discrimination은 필요 없음 — LLM에
// 모양 힌트만 제공.
export const foremostEventSchema = z
  .object({
    event_id: z.string().optional().describe('UUID of the foremost event (todo or schedule).'),
    is_todo: z
      .boolean()
      .optional()
      .describe('Discriminator — true → `event` is a todo, false → schedule.'),
    event: z
      .union([todoSchema, scheduleSchema])
      .optional()
      .describe('Embedded todo or schedule, discriminated by `is_todo`.'),
  })
  .describe(
    'Foremost event pointer. When set: { event_id, is_todo, event }. When unset: {} (empty object). The embedded `event` has the same shape as the corresponding todo / schedule and includes the same `*_iso` siblings for timestamps.',
  )

// §6 raw passthrough — outputSchema는 LLM에 노출되는 description 채널일 뿐, runtime parse하지 않는다.
// openAPI가 추가 필드를 돌려주더라도 그대로 흘러가야 round-trip·감사로그 무손실 약속이 유지됨.
export const statusOkSchema = z
  .object({
    status: z.string().describe('Operation status string, typically "ok".'),
  })
  .describe(
    'Generic success envelope returned by mutation endpoints that do not echo the entity. Any additional fields the openAPI returns are preserved verbatim (raw passthrough).',
  )

// CONFIRM 게이트 tool의 outputSchema. 두 분기(first call의 confirm_required envelope /
// second call의 status:"ok")를 단일 object로 평탄화. root anyOf을 만들면 Anthropic API
// (input_schema) 거부 + MCP outputSchema silent drop 양쪽 깨짐(#41). runtime parse 안 함(§6)
// 이라 모양은 LLM hint 전용 — status가 discriminator, 분기별 필드는 모두 optional.
export const confirmableStatusSchema = z
  .object({
    status: z
      .enum(['confirm_required', 'ok'])
      .describe(
        'Discriminator. "confirm_required" = first call (no destructive effect — message/confirmToken/action/target are populated). "ok" = second call after actual execution.',
      ),
    message: z
      .string()
      .optional()
      .describe(
        'Populated when status="confirm_required". Human-readable confirmation prompt to surface to the end user before re-calling.',
      ),
    confirmToken: z
      .string()
      .optional()
      .describe(
        'Populated when status="confirm_required". Opaque token to echo back on the next call to actually execute. Expires in 5 minutes. Verification is stateless — re-usable until expiry against the SAME args under the SAME user; re-issue a fresh token if intent changes.',
      ),
    action: z
      .string()
      .optional()
      .describe(
        'Populated when status="confirm_required". The tool name this token is scoped to.',
      ),
    target: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        'Populated when status="confirm_required". The arguments this token is bound to. On re-call, pass the SAME arguments that appear under `target` (alongside `confirmToken`) — do NOT mutate `target` itself.',
      ),
  })
  .describe(
    'CONFIRM-gated tool result. First call: { status:"confirm_required", message, confirmToken, action, target } — no backend mutation. Second call (with confirmToken): { status:"ok" } after actual execution. Any additional fields the openAPI returns on the second call are preserved verbatim (raw passthrough).',
  )
