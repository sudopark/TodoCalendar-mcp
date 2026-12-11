import type { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { createTag, deleteTag, getTags, replaceTag } from '../../src/tools/tagTools.js'
import type { eventTagSchema } from '../../src/tools/shared/schemas.js'
import { checkReadiness, warnIfSkipping } from './_setup/readiness.js'
import { makeIntegrationAuth } from './_setup/auth.js'

const readiness = await checkReadiness()
warnIfSkipping('tag', readiness)

type EventTag = z.infer<typeof eventTagSchema>

describe.skipIf(!readiness.ready)('integration: tag happy path', () => {
  it('create_tag — 새 tag 생성 후 uuid·userId 반환', async () => {
    const auth = makeIntegrationAuth()
    const created = (await createTag.execute(auth, {
      name: 'integration-create',
      color_hex: '#ff8800',
    })) as EventTag
    expect(created).toMatchObject({ userId: auth.userId, name: 'integration-create' })
    expect(typeof created.uuid).toBe('string')
  })

  it('get_tags — 시드 tag가 응답 array에 포함', async () => {
    const auth = makeIntegrationAuth()
    await createTag.execute(auth, { name: 'in-list' })

    const list = (await getTags.execute(auth, {})) as EventTag[]
    expect(list.some((t) => t.name === 'in-list')).toBe(true)
  })

  it('replace_tag — name 갱신, uuid 보존', async () => {
    const auth = makeIntegrationAuth()
    const created = (await createTag.execute(auth, { name: 'before' })) as EventTag

    const replaced = (await replaceTag.execute(auth, {
      tag_id: created.uuid,
      name: 'after',
      color_hex: null,
    })) as EventTag
    expect(replaced.uuid).toBe(created.uuid)
    expect(replaced.name).toBe('after')
  })

  // #98 회귀 가드: 색을 가진 태그를 rename 할 때 색이 살아남는지. 색 없이 만든 태그로
  // 테스트하면 보존을 검증할 값이 없어 이 버그가 그대로 통과한다.
  it('replace_tag — color_hex를 되돌려 넘기면 rename 후에도 색이 보존된다', async () => {
    const auth = makeIntegrationAuth()
    const created = (await createTag.execute(auth, {
      name: 'colored-before',
      color_hex: '#ff8800',
    })) as EventTag
    expect(created.color_hex).toBe('#ff8800')

    const replaced = (await replaceTag.execute(auth, {
      tag_id: created.uuid,
      name: 'colored-after',
      color_hex: created.color_hex ?? null,
    })) as EventTag
    expect(replaced.name).toBe('colored-after')
    expect(replaced.color_hex).toBe('#ff8800')

    // 응답만이 아니라 저장된 문서가 색을 들고 있는지 확인한다.
    const list = (await getTags.execute(auth, {})) as EventTag[]
    const stored = list.find((t) => t.uuid === created.uuid)
    expect(stored?.color_hex).toBe('#ff8800')
  })

  it('replace_tag — color_hex: null 로 색을 명시적으로 비운다', async () => {
    const auth = makeIntegrationAuth()
    const created = (await createTag.execute(auth, {
      name: 'clear-color',
      color_hex: '#00ff00',
    })) as EventTag

    const replaced = (await replaceTag.execute(auth, {
      tag_id: created.uuid,
      name: 'clear-color',
      color_hex: null,
    })) as EventTag
    expect(replaced.color_hex ?? null).toBeNull()
  })

  it('delete_tag — status:ok 반환', async () => {
    const auth = makeIntegrationAuth()
    const created = (await createTag.execute(auth, { name: 'to-delete' })) as EventTag

    const result = (await deleteTag.execute(auth, { tag_id: created.uuid })) as {
      status: string
    }
    expect(result.status).toBe('ok')
  })
})
