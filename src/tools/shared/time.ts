// ISO 8601 ↔ Unix epoch seconds 변환 + 출력 augment. 비즈니스 로직 없음 — 단순 표현 변환.

export const tsToUtcIso = (ts: number): string => new Date(ts * 1000).toISOString()

const pad2 = (n: number): string => String(n).padStart(2, '0')

const formatOffset = (offsetSeconds: number): string => {
  const sign = offsetSeconds < 0 ? '-' : '+'
  const abs = Math.abs(offsetSeconds)
  return `${sign}${pad2(Math.floor(abs / 3600))}:${pad2(Math.floor((abs % 3600) / 60))}`
}

// 주어진 offset 의 벽시계 시각 + offset 표기. offset 0 은 기존 UTC 표기(Z)를 유지한다.
export const tsToOffsetIso = (ts: number, offsetSeconds: number): string =>
  offsetSeconds === 0
    ? tsToUtcIso(ts)
    : new Date((ts + offsetSeconds) * 1000).toISOString().slice(0, 19) + formatOffset(offsetSeconds)

// allday 등 tz가 알려진 ts를 로컬 날짜(YYYY-MM-DD)로. seconds_from_gmt는 UTC 동쪽이 양수.
export const tsToLocalDate = (ts: number, secondsFromGmt: number): string =>
  new Date((ts + secondsFromGmt) * 1000).toISOString().slice(0, 10)

const OFFSET_RE = /(?:(Z)|([+-])(\d{2}):(\d{2}))$/

// ISO 문자열 끝의 offset을 초로. Z=0, +09:00=32400. offset 없으면 throw (allday는 offset 필수).
export const parseOffsetSeconds = (iso: string): number => {
  const m = OFFSET_RE.exec(iso)
  if (m === null) throw new Error(`ISO datetime missing timezone offset: ${iso}`)
  if (m[1] === 'Z') return 0
  const sign = m[2] === '-' ? -1 : 1
  const hours = Number(m[3])
  const minutes = Number(m[4])
  return sign * (hours * 3600 + minutes * 60)
}

const isNum = (v: unknown): v is number => typeof v === 'number'

// 응답을 재귀 walk하며 알려진 시간 구조에만 *_iso 형제 필드를 additive로 추가.
// raw ts는 그대로 보존. zod 안 씀(§6: outputSchema.parse 금지).
export const augmentIso = (value: unknown, offsetSeconds = 0): unknown => {
  if (Array.isArray(value)) return value.map((v) => augmentIso(v, offsetSeconds))
  if (value === null || typeof value !== 'object') return value

  const toIso = (ts: number): string => tsToOffsetIso(ts, offsetSeconds)
  const obj = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) out[k] = augmentIso(v, offsetSeconds)

  // event_time (time_type 디스크리미네이터)
  if (obj.time_type === 'at' && isNum(obj.timestamp)) {
    out.timestamp_iso = toIso(obj.timestamp)
  } else if (obj.time_type === 'period' && isNum(obj.period_start) && isNum(obj.period_end)) {
    out.period_start_iso = toIso(obj.period_start)
    out.period_end_iso = toIso(obj.period_end)
  } else if (
    obj.time_type === 'allday' &&
    isNum(obj.period_start) &&
    isNum(obj.period_end) &&
    isNum(obj.seconds_from_gmt)
  ) {
    out.period_start_iso = tsToLocalDate(obj.period_start, obj.seconds_from_gmt)
    out.period_end_iso = tsToLocalDate(obj.period_end, obj.seconds_from_gmt)
  }

  // repeating (start + option 동시 존재로 식별)
  if (isNum(obj.start) && 'option' in obj) {
    out.start_iso = toIso(obj.start)
    if (isNum(obj.end)) out.end_iso = toIso(obj.end)
  }

  // top-level scalar ts
  if (isNum(obj.create_timestamp)) out.create_timestamp_iso = toIso(obj.create_timestamp)
  if (isNum(obj.done_at)) out.done_at_iso = toIso(obj.done_at)

  // exclude_repeatings: number[]
  if (Array.isArray(obj.exclude_repeatings)) {
    out.exclude_repeatings_iso = obj.exclude_repeatings
      .filter(isNum)
      .map(toIso)
  }

  return out
}

// 조회 응답 *_iso 를 렌더링할 offset. openAPI raw 엔 사용자 timezone 이 없어 요청 시간 입력의 offset 을 쓴다.
// 입력 필드가 없으면 0(UTC). 호출 전에 inputSchema.parse 로 ISO 형식이 검증돼 있어야 한다.
export const requestOffsetSeconds = (args: unknown, field: string): number => {
  const iso = (args as Record<string, unknown>)[field]
  return typeof iso === 'string' ? parseOffsetSeconds(iso) : 0
}

// augmentIso 의 역 — 입력으로 되돌아온 페이로드에서 *_iso 파생 필드만 재귀적으로 제거한다.
// openAPI 스키마에 `_iso` 로 끝나는 필드는 없다(전부 raw ts). echo 통로(complete_todo.origin)가
// 이걸 안 벗기면 우리가 만든 표현 필드가 openAPI 를 거쳐 도메인 저장소에 영구 기록된다.
export const stripIso = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stripIso)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([k]) => !k.endsWith('_iso'))
      .map(([k, v]) => [k, stripIso(v)]),
  )
}
