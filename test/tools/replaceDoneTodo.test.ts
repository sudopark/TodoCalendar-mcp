import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Auth } from '../../src/auth/types.js'
import { InvalidParameterError, NotFoundError } from '../../src/openapi/errors.js'

interface OpenApiSpy {
  lastAuth: Auth | null
  lastMethod: string | null
  lastPath: string | null
  lastBody: unknown
  callCount: number
  responsePayload: unknown
  responseError: Error | null
}

const openApiSpy: OpenApiSpy = {
  lastAuth: null,
  lastMethod: null,
  lastPath: null,
  lastBody: undefined,
  callCount: 0,
  responsePayload: null,
  responseError: null,
}

vi.mock('../../src/openapi/client.js', () => ({
  callOpenApi: async (auth: Auth, method: string, path: string, body?: unknown) => {
    openApiSpy.lastAuth = auth
    openApiSpy.lastMethod = method
    openApiSpy.lastPath = path
    openApiSpy.lastBody = body
    openApiSpy.callCount++
    if (openApiSpy.responseError) throw openApiSpy.responseError
    return openApiSpy.responsePayload
  },
}))

const { replaceDoneTodo } = await import('../../src/tools/doneTodoTools.js')

const auth: Auth = { userId: 'u-1', scopes: ['read:calendar', 'write:calendar'] }

// get_done_todos 가 돌려준 모양 그대로 — *_iso 형제 필드까지 포함해 echo 가 실제로 어떻게
// 들어오는지 재현한다.
const storedDone = {
  uuid: 'done-1',
  userId: 'u-1',
  name: 'gym',
  origin_event_id: 'todo-9',
  done_at: 1_700_000_000,
  done_at_iso: '2023-11-14T22:13:20.000Z',
  event_time: {
    time_type: 'at',
    timestamp: 1_699_000_000,
    timestamp_iso: '2023-11-03T06:26:40.000Z',
  },
  event_tag_id: 'tag-1',
  notification_options: [{ type_text: 'at_time' }],
}

beforeEach(() => {
  openApiSpy.lastAuth = null
  openApiSpy.lastMethod = null
  openApiSpy.lastPath = null
  openApiSpy.lastBody = undefined
  openApiSpy.callCount = 0
  openApiSpy.responseError = null
  openApiSpy.responsePayload = {
    uuid: 'done-1',
    userId: 'u-1',
    name: 'renamed',
  }
})

describe('replace_done_todo — happy path', () => {
  it('PUT /v2/open/todos/dones/{id} + body = done 레코드 전체', async () => {
    await replaceDoneTodo.execute(auth, {
      done: { ...storedDone, name: 'renamed' },
    })

    expect(openApiSpy.callCount).toBe(1)
    expect(openApiSpy.lastAuth).toBe(auth)
    expect(openApiSpy.lastMethod).toBe('PUT')
    expect(openApiSpy.lastPath).toBe('/v2/open/todos/dones/done-1')
    // #98 회귀 가드: done_at·origin_event_id·notification_options 가 body 에 그대로 실려야
    // 전체 교체 PUT 이 완료 기록을 지우지 않는다.
    expect(openApiSpy.lastBody).toEqual({
      uuid: 'done-1',
      userId: 'u-1',
      name: 'renamed',
      origin_event_id: 'todo-9',
      done_at: 1_700_000_000,
      event_time: { time_type: 'at', timestamp: 1_699_000_000 },
      event_tag_id: 'tag-1',
      notification_options: [{ type_text: 'at_time' }],
    })
  })

  it('echo 안의 *_iso 형제 필드는 strip — openAPI 로 ISO 파생값이 되돌아가지 않는다', async () => {
    await replaceDoneTodo.execute(auth, { done: storedDone })

    const sent = openApiSpy.lastBody as Record<string, unknown>
    expect(sent.done_at_iso).toBeUndefined()
    expect(sent.done_at).toBe(1_700_000_000)
    expect(sent.event_time).toEqual({ time_type: 'at', timestamp: 1_699_000_000 })
  })

  it('openAPI 가 새로 내려준 unknown 필드도 echo 로 보존 (§6 raw passthrough)', async () => {
    await replaceDoneTodo.execute(auth, {
      done: { ...storedDone, future_field: 'kept' },
    })

    expect((openApiSpy.lastBody as Record<string, unknown>).future_field).toBe('kept')
  })

  it('event_time override — ISO 입력이 ts 로 변환돼 echo 의 시간을 덮어쓴다', async () => {
    await replaceDoneTodo.execute(auth, {
      done: storedDone,
      event_time: { time_type: 'at', timestamp: '2023-11-14T22:13:20Z' },
    })

    const sent = openApiSpy.lastBody as Record<string, unknown>
    expect(sent.event_time).toEqual({ time_type: 'at', timestamp: 1_700_000_000 })
    expect(sent.done_at).toBe(1_700_000_000)
  })

  it('event_time override(period) — 나머지 필드는 echo 그대로', async () => {
    await replaceDoneTodo.execute(auth, {
      done: storedDone,
      event_time: {
        time_type: 'period',
        period_start: '2023-11-14T22:13:20Z',
        period_end: '2023-11-14T23:13:20Z',
      },
    })

    const sent = openApiSpy.lastBody as Record<string, unknown>
    expect(sent.event_time).toEqual({
      time_type: 'period',
      period_start: 1_700_000_000,
      period_end: 1_700_003_600,
    })
    expect(sent.origin_event_id).toBe('todo-9')
  })

  it('없는 필드는 null 로 보낼 수 있다', async () => {
    const bare = {
      uuid: 'done-1',
      name: 'gym',
      origin_event_id: null,
      done_at: null,
      event_time: null,
      event_tag_id: null,
      notification_options: null,
    }
    await replaceDoneTodo.execute(auth, { done: bare })

    expect(openApiSpy.lastBody).toEqual({ ...bare, userId: 'u-1' })
  })

  it('done.uuid URL 인코딩', async () => {
    await replaceDoneTodo.execute(auth, { done: { ...storedDone, uuid: 'done/with space' } })

    expect(openApiSpy.lastPath).toBe('/v2/open/todos/dones/done%2Fwith%20space')
  })

  it('raw ts 보존 + *_iso 형제 필드 추가 (passthrough)', async () => {
    const raw = {
      uuid: 'done-1',
      userId: 'u-1',
      name: 'renamed',
      done_at: 1_700_000_000,
      extra_unknown_field: 'kept',
    }
    openApiSpy.responsePayload = raw

    const result = await replaceDoneTodo.execute(auth, {
      done: storedDone,
    })
    const r = result as Record<string, unknown>

    expect(r).toMatchObject(raw)
    expect(r.done_at_iso).toBe('2023-11-14T22:13:20.000Z')
  })
})

describe('replace_done_todo — input validation', () => {
  // #98 회귀 가드: 하나라도 optional 이면 생략한 호출이 그 필드를 지운다.
  it.each([
    'uuid',
    'name',
    'origin_event_id',
    'done_at',
    'event_time',
    'event_tag_id',
    'notification_options',
  ])('done.%s 누락 — zod throw, 백엔드 호출 X', async (field) => {
    const partial = Object.fromEntries(Object.entries(storedDone).filter(([k]) => k !== field))

    await expect(replaceDoneTodo.execute(auth, { done: partial })).rejects.toThrow(field)
    expect(openApiSpy.callCount).toBe(0)
  })

  it('done.userId 는 생략할 수 있다 — auth.userId 로 나간다', async () => {
    await replaceDoneTodo.execute(auth, { done: { ...storedDone, userId: undefined } })

    expect((openApiSpy.lastBody as Record<string, unknown>).userId).toBe('u-1')
  })

  it('done 누락 — zod throw', async () => {
    await expect(replaceDoneTodo.execute(auth, {})).rejects.toThrow()
    expect(openApiSpy.callCount).toBe(0)
  })

  it('done.uuid 빈 문자열 — zod throw', async () => {
    await expect(
      replaceDoneTodo.execute(auth, { done: { ...storedDone, uuid: '' } }),
    ).rejects.toThrow()
    expect(openApiSpy.callCount).toBe(0)
  })

  it('event_time override 의 time_type 알 수 없음 — zod throw', async () => {
    await expect(
      replaceDoneTodo.execute(auth, {
        done: storedDone,
        event_time: { time_type: 'never', timestamp: '2023-11-14T22:13:20Z' },
      }),
    ).rejects.toThrow()
    expect(openApiSpy.callCount).toBe(0)
  })

  it('event_time override 의 timestamp 가 잘못된 ISO — zod throw', async () => {
    await expect(
      replaceDoneTodo.execute(auth, {
        done: storedDone,
        event_time: { time_type: 'at', timestamp: 'not-a-date' },
      }),
    ).rejects.toThrow()
    expect(openApiSpy.callCount).toBe(0)
  })

  it('userId 변조 시도 — top-level·done 안 어느 쪽이든 auth.userId로 나간다', async () => {
    await replaceDoneTodo.execute(auth, {
      done: { ...storedDone, userId: 'attacker' },
      userId: 'attacker',
    })

    expect(openApiSpy.lastAuth).toBe(auth)
    expect((openApiSpy.lastBody as Record<string, unknown>).userId).toBe('u-1')
  })
})

describe('replace_done_todo — error wrap', () => {
  it('OpenApiError(NotFound) → ToolError', async () => {
    openApiSpy.responseError = new NotFoundError('done todo missing')

    await expect(replaceDoneTodo.execute(auth, { done: storedDone })).rejects.toThrow(
      /The requested resource does not exist\. \(done todo missing\)/,
    )
  })

  it('OpenApiError(InvalidParameter) → ToolError', async () => {
    openApiSpy.responseError = new InvalidParameterError('event_time invalid')

    await expect(
      replaceDoneTodo.execute(auth, {
        done: storedDone,
        event_time: { time_type: 'at', timestamp: '2023-11-14T22:13:20Z' },
      }),
    ).rejects.toThrow(/The request parameters are invalid\. \(event_time invalid\)/)
  })
})

describe('replace_done_todo — metadata', () => {
  it('name·description·schemas 노출', () => {
    expect(replaceDoneTodo.name).toBe('replace_done_todo')
    expect(typeof replaceDoneTodo.description).toBe('string')
    expect(replaceDoneTodo.description.length).toBeGreaterThan(0)
    expect(replaceDoneTodo.inputSchema).toBeDefined()
    expect(replaceDoneTodo.outputSchema).toBeDefined()
  })
})
