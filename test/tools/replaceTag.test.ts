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

const { replaceTag } = await import('../../src/tools/tagTools.js')

const auth: Auth = { userId: 'u-1', scopes: ['read:calendar', 'write:calendar'] }

beforeEach(() => {
  openApiSpy.lastAuth = null
  openApiSpy.lastMethod = null
  openApiSpy.lastPath = null
  openApiSpy.lastBody = undefined
  openApiSpy.callCount = 0
  openApiSpy.responseError = null
  openApiSpy.responsePayload = {
    uuid: 'tag-1',
    userId: 'u-1',
    name: 'renamed',
    color_hex: '#ff0000',
  }
})

describe('replace_tag — happy path', () => {
  it('PUT /v2/open/tags/{id} + body {name, color_hex}', async () => {
    await replaceTag.execute(auth, { tag_id: 'tag-1', name: 'renamed', color_hex: '#ff0000' })

    expect(openApiSpy.callCount).toBe(1)
    expect(openApiSpy.lastAuth).toBe(auth)
    expect(openApiSpy.lastMethod).toBe('PUT')
    expect(openApiSpy.lastPath).toBe('/v2/open/tags/tag-1')
    expect(openApiSpy.lastBody).toEqual({ name: 'renamed', color_hex: '#ff0000' })
  })

  it('color_hex: null — 색을 비우는 의도가 body 에 그대로 실린다', async () => {
    await replaceTag.execute(auth, { tag_id: 'tag-1', name: 'work', color_hex: null })

    expect(openApiSpy.lastBody).toEqual({ name: 'work', color_hex: null })
  })

  it('skipCheckDuplicationName 등 LLM 비공개 flag — 인자로 들어와도 strip', async () => {
    await replaceTag.execute(auth, {
      tag_id: 'tag-1',
      name: 'work',
      color_hex: '#00ff00',
      skipCheckDuplicationName: true,
    })

    expect(openApiSpy.lastBody).toEqual({ name: 'work', color_hex: '#00ff00' })
  })

  it('tag_id URL 인코딩', async () => {
    await replaceTag.execute(auth, { tag_id: 'tag/with space', name: 'x', color_hex: null })

    expect(openApiSpy.lastPath).toBe('/v2/open/tags/tag%2Fwith%20space')
  })

  it('raw 응답 그대로 반환 (passthrough)', async () => {
    const raw = {
      uuid: 'tag-1',
      userId: 'u-1',
      name: 'renamed',
      color_hex: null,
      extra_unknown_field: 'kept',
    }
    openApiSpy.responsePayload = raw

    const result = await replaceTag.execute(auth, {
      tag_id: 'tag-1',
      name: 'renamed',
      color_hex: null,
    })

    expect(result).toEqual(raw)
  })
})

describe('replace_tag — input validation', () => {
  // #98 회귀 가드: color_hex 를 optional 로 두면 생략한 호출이 PUT 으로 나가 기존 색을 지운다.
  it('color_hex 누락 — zod throw, 백엔드 호출 X', async () => {
    await expect(replaceTag.execute(auth, { tag_id: 'tag-1', name: 'x' })).rejects.toThrow()
    expect(openApiSpy.callCount).toBe(0)
  })

  it('tag_id 빈 문자열 — zod throw, 백엔드 호출 X', async () => {
    await expect(
      replaceTag.execute(auth, { tag_id: '', name: 'x', color_hex: null }),
    ).rejects.toThrow()
    expect(openApiSpy.callCount).toBe(0)
  })

  it('name 누락 — zod throw', async () => {
    await expect(replaceTag.execute(auth, { tag_id: 'tag-1', color_hex: null })).rejects.toThrow()
    expect(openApiSpy.callCount).toBe(0)
  })

  it('name 빈 문자열 — zod throw', async () => {
    await expect(
      replaceTag.execute(auth, { tag_id: 'tag-1', name: '', color_hex: null }),
    ).rejects.toThrow()
    expect(openApiSpy.callCount).toBe(0)
  })

  it('userId 변조 시도 — body·auth에 흘러가지 않음', async () => {
    await replaceTag.execute(auth, {
      tag_id: 'tag-1',
      name: 'x',
      color_hex: null,
      userId: 'attacker',
    })

    expect(openApiSpy.lastAuth).toBe(auth)
    expect(openApiSpy.lastBody).toEqual({ name: 'x', color_hex: null })
  })
})

describe('replace_tag — error wrap', () => {
  it('OpenApiError(NotFound) → ToolError', async () => {
    openApiSpy.responseError = new NotFoundError('tag missing')

    await expect(
      replaceTag.execute(auth, { tag_id: 'missing', name: 'x', color_hex: null }),
    ).rejects.toThrow(/The requested resource does not exist\. \(tag missing\)/)
  })

  it('OpenApiError(InvalidParameter) → ToolError — name 중복', async () => {
    openApiSpy.responseError = new InvalidParameterError('name conflict')

    await expect(
      replaceTag.execute(auth, { tag_id: 'tag-1', name: 'dup', color_hex: null }),
    ).rejects.toThrow(/The request parameters are invalid\. \(name conflict\)/)
  })
})

describe('replace_tag — metadata', () => {
  it('name·description·schemas 노출', () => {
    expect(replaceTag.name).toBe('replace_tag')
    expect(typeof replaceTag.description).toBe('string')
    expect(replaceTag.description.length).toBeGreaterThan(0)
    expect(replaceTag.inputSchema).toBeDefined()
    expect(replaceTag.outputSchema).toBeDefined()
  })
})
