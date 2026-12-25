import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Auth } from '../../src/auth/types.js'
import { InvalidParameterError } from '../../src/openapi/errors.js'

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

const { getTodos } = await import('../../src/tools/todoTools.js')

const auth: Auth = { userId: 'u-1', scopes: ['read:calendar', 'write:calendar'] }

beforeEach(() => {
  openApiSpy.lastAuth = null
  openApiSpy.lastMethod = null
  openApiSpy.lastPath = null
  openApiSpy.lastBody = undefined
  openApiSpy.callCount = 0
  openApiSpy.responseError = null
  // happy-path default — empty Todo[]
  openApiSpy.responsePayload = []
})

describe('get_todos — mode 분기', () => {
  it('current — query string 없이 GET /v2/open/todos/', async () => {
    await getTodos.execute(auth, { mode: 'current' })

    expect(openApiSpy.callCount).toBe(1)
    expect(openApiSpy.lastAuth).toBe(auth)
    expect(openApiSpy.lastMethod).toBe('GET')
    expect(openApiSpy.lastPath).toBe('/v2/open/todos/')
  })

  it('range — lower/upper 쿼리스트링', async () => {
    await getTodos.execute(auth, {
      mode: 'range',
      lower: '2023-11-14T22:13:20Z',
      upper: '2023-11-15T22:13:20Z',
    })

    expect(openApiSpy.lastPath).toBe('/v2/open/todos/?lower=1700000000&upper=1700086400')
  })

  it('uncompleted — refTime 쿼리스트링, /uncompleted 경로', async () => {
    await getTodos.execute(auth, { mode: 'uncompleted', refTime: '2023-11-14T22:13:20Z' })

    expect(openApiSpy.lastPath).toBe('/v2/open/todos/uncompleted?refTime=1700000000')
  })

  it('range — lower/upper 동일 값 허용 (서버에 위임)', async () => {
    await getTodos.execute(auth, {
      mode: 'range',
      lower: '2023-11-14T22:13:20Z',
      upper: '2023-11-14T22:13:20Z',
    })

    expect(openApiSpy.lastPath).toBe('/v2/open/todos/?lower=1700000000&upper=1700000000')
  })
})

describe('get_todos — input validation', () => {
  it('mode 누락 — zod throw, 백엔드 호출 X', async () => {
    await expect(getTodos.execute(auth, {})).rejects.toThrow()
    expect(openApiSpy.callCount).toBe(0)
  })

  it('range mode인데 upper 누락 — zod throw', async () => {
    await expect(
      getTodos.execute(auth, { mode: 'range', lower: '2023-11-14T22:13:20Z' }),
    ).rejects.toThrow()
    expect(openApiSpy.callCount).toBe(0)
  })

  it('uncompleted mode인데 refTime 누락 — zod throw', async () => {
    await expect(getTodos.execute(auth, { mode: 'uncompleted' })).rejects.toThrow()
    expect(openApiSpy.callCount).toBe(0)
  })

  it('알 수 없는 mode — zod throw', async () => {
    await expect(getTodos.execute(auth, { mode: 'past' })).rejects.toThrow()
    expect(openApiSpy.callCount).toBe(0)
  })

  it('Tool 인자에 userId 변조 시도 — 무시되고 auth.userId가 그대로 client에 전달', async () => {
    await getTodos.execute(auth, { mode: 'current', userId: 'attacker' })

    expect(openApiSpy.lastAuth).toBe(auth)
    expect(openApiSpy.lastPath).toBe('/v2/open/todos/')
  })
})

describe('get_todos — 응답 raw 통과', () => {
  it('raw ts 보존 + *_iso 형제 필드 추가', async () => {
    const raw = [
      {
        uuid: 't-1',
        userId: 'u-1',
        name: 'meeting',
        is_current: false,
        create_timestamp: 1_700_000_000,
        event_time: { time_type: 'at', timestamp: 1_700_003_600 },
        repeating: {
          start: 1_700_000_000,
          option: { optionType: 'every_day', interval: 1 },
        },
      },
    ]
    openApiSpy.responsePayload = raw

    const result = await getTodos.execute(auth, { mode: 'current' })

    const r0 = result[0] as Record<string, unknown>
    // raw ts 보존
    expect(r0).toHaveProperty('userId', 'u-1')
    expect(r0?.create_timestamp).toBe(1_700_000_000)
    // *_iso 형제 필드 추가
    expect(r0?.create_timestamp_iso).toBe('2023-11-14T22:13:20.000Z')
    const et = r0?.event_time as Record<string, unknown>
    expect(et?.timestamp).toBe(1_700_003_600)
    expect(et?.timestamp_iso).toBe('2023-11-14T23:13:20.000Z')
    const rep = r0?.repeating as Record<string, unknown>
    expect(rep?.start).toBe(1_700_000_000)
    expect(rep?.start_iso).toBe('2023-11-14T22:13:20.000Z')
  })
})

describe('get_todos — *_iso offset', () => {
  const atTodo = [{ uuid: 't-1', name: 'meeting', event_time: { time_type: 'at', timestamp: 1_700_000_000 } }]
  const timestampIsoOf = (result: unknown): unknown =>
    (result as Record<string, Record<string, unknown>>[])[0]?.event_time?.timestamp_iso

  it('range — lower 의 offset 으로 렌더링', async () => {
    openApiSpy.responsePayload = atTodo
    const result = await getTodos.execute(auth, {
      mode: 'range',
      lower: '2023-11-15T00:00:00+09:00',
      upper: '2023-11-15T23:59:59+09:00',
    })
    expect(timestampIsoOf(result)).toBe('2023-11-15T07:13:20+09:00')
  })

  it('uncompleted — refTime 의 offset 으로 렌더링', async () => {
    openApiSpy.responsePayload = atTodo
    const result = await getTodos.execute(auth, {
      mode: 'uncompleted',
      refTime: '2023-11-15T12:00:00+09:00',
    })
    expect(timestampIsoOf(result)).toBe('2023-11-15T07:13:20+09:00')
  })

  it('current — 시간 입력이 없으니 UTC', async () => {
    openApiSpy.responsePayload = atTodo
    const result = await getTodos.execute(auth, { mode: 'current' })
    expect(timestampIsoOf(result)).toBe('2023-11-14T22:13:20.000Z')
  })
})

describe('get_todos — error 자연어 wrap', () => {
  it('OpenApiError → ToolError, 영어 prefix 보강', async () => {
    openApiSpy.responseError = new InvalidParameterError('lower required')

    await expect(
      getTodos.execute(auth, {
        mode: 'range',
        lower: '2023-11-14T22:13:20Z',
        upper: '2023-11-14T23:13:20Z',
      }),
    ).rejects.toThrow(/The request parameters are invalid\. \(lower required\)/)
  })
})

describe('get_todos — metadata', () => {
  it('name·description·schemas 노출', () => {
    expect(getTodos.name).toBe('get_todos')
    // 슬림 description에도 expanded 구분 안내는 유지 (#73), ISO 시간 정책 상세는 docs로
    expect(getTodos.description).toMatch(/get_expanded_todos/)
    expect(getTodos.docs).toMatch(/ISO 8601/)
    expect(getTodos.inputSchema).toBeDefined()
    expect(getTodos.outputSchema).toBeDefined()
  })

  // 시간이 붙은 todo는 openAPI 응답에 is_current가 없다. outputSchema가 필수로 선언하면
  // 검증하는 클라이언트(Inspector 등)가 정상 응답을 거부한다.
  it('outputSchema가 is_current 없는 todo를 허용 — 검증 클라 회귀', () => {
    const real = [
      {
        uuid: 't-1',
        userId: 'u-1',
        name: 'timed todo',
        create_timestamp: 1_700_000_000,
        event_time: { time_type: 'at', timestamp: 1_700_086_400 },
      },
    ]
    expect(() => getTodos.outputSchema.parse(real)).not.toThrow()
  })
})
