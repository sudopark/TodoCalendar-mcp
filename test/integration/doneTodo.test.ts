import type { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { completeTodo, createTodo } from '../../src/tools/todoTools.js'
import {
  deleteDoneTodo,
  getDoneTodos,
  getDoneTodosOutput,
  replaceDoneTodo,
  revertDoneTodo,
  revertDoneTodoOutput,
} from '../../src/tools/doneTodoTools.js'
import type { doneTodoSchema, todoSchema } from '../../src/tools/shared/schemas.js'
import type { Auth } from '../../src/auth/types.js'
import { checkReadiness, warnIfSkipping } from './_setup/readiness.js'
import { makeIntegrationAuth } from './_setup/auth.js'

const readiness = await checkReadiness()
warnIfSkipping('doneTodo', readiness)

type Todo = z.infer<typeof todoSchema>
type DoneTodo = z.infer<typeof doneTodoSchema>
type GetDoneTodosResult = z.infer<typeof getDoneTodosOutput>
type RevertDoneTodoResult = z.infer<typeof revertDoneTodoOutput>

// done-todo는 active todo를 complete해서 만든다. 각 it의 fixture로 한 줄 헬퍼.
// 의존: createTodo / completeTodo — 이 둘 중 하나가 회귀하면 doneTodo it 전체가 cascade fail.
// 의식적 trade-off (swagger 면을 우회하는 raw firestore write 대신 정규 호출).
const seedDoneTodo = async (auth: Auth, name: string): Promise<DoneTodo> => {
  const created = (await createTodo.execute(auth, { name })) as Todo
  const completed = (await completeTodo.execute(auth, {
    todo_id: created.uuid,
    origin: created,
  })) as { done: DoneTodo }
  return completed.done
}

describe.skipIf(!readiness.ready)('integration: done-todo happy path', () => {
  it('get_done_todos — 시드 done이 페이지 array에 포함', async () => {
    const auth = makeIntegrationAuth()
    await seedDoneTodo(auth, 'in-page')

    const page = (await getDoneTodos.execute(auth, { size: 10 })) as GetDoneTodosResult
    expect(page.some((d) => d.name === 'in-page')).toBe(true)
  })

  it('replace_done_todo — name 갱신', async () => {
    const auth = makeIntegrationAuth()
    const done = await seedDoneTodo(auth, 'before-update')

    const replaced = (await replaceDoneTodo.execute(auth, {
      done: { ...done, name: 'after-update' },
    })) as DoneTodo
    expect(replaced.uuid).toBe(done.uuid)
    expect(replaced.name).toBe('after-update')
  })

  // #98 회귀 가드: openAPI PUT 이 done 문서를 통째로 갈아끼운다. done_at 이 빠지면 레코드가
  // done_at 으로 정렬하는 get_done_todos 에서 사라져 사용자 눈에 완료 기록이 소실된다.
  // done_at·origin_event_id 는 DoneTodoPatchInput 스키마 밖이지만 openAPI 가 body 를
  // whitelist 하지 않아 그대로 저장된다 — 그 전제가 깨지면 이 테스트가 먼저 터진다.
  it('replace_done_todo — rename 후에도 done_at·origin이 보존돼 목록에 남는다', async () => {
    const auth = makeIntegrationAuth()
    const seeded = await seedDoneTodo(auth, 'preserve-done-at')

    const page = (await getDoneTodos.execute(auth, { size: 50 })) as GetDoneTodosResult
    const stored = page.find((d) => d.uuid === seeded.uuid)
    expect(stored).toBeDefined()
    expect(typeof stored?.done_at).toBe('number')

    const replaced = (await replaceDoneTodo.execute(auth, {
      done: { ...stored, name: 'preserved' },
    })) as DoneTodo
    expect(replaced.name).toBe('preserved')
    expect(replaced.done_at).toBe(stored?.done_at)
    expect(replaced.origin_event_id).toBe(stored?.origin_event_id)

    const after = (await getDoneTodos.execute(auth, { size: 50 })) as GetDoneTodosResult
    const stillListed = after.find((d) => d.uuid === seeded.uuid)
    expect(stillListed?.name).toBe('preserved')
    expect(stillListed?.done_at).toBe(stored?.done_at)
  })

  it('replace_done_todo — event_time override(ISO)가 ts로 저장된다', async () => {
    const auth = makeIntegrationAuth()
    const seeded = await seedDoneTodo(auth, 'retime-done')

    const page = (await getDoneTodos.execute(auth, { size: 50 })) as GetDoneTodosResult
    const stored = page.find((d) => d.uuid === seeded.uuid)

    const replaced = (await replaceDoneTodo.execute(auth, {
      done: stored,
      event_time: { time_type: 'at', timestamp: '2026-05-22T10:00:00+09:00' },
    })) as DoneTodo
    expect(replaced.event_time).toMatchObject({ time_type: 'at', timestamp: 1_779_411_600 })
    expect(replaced.done_at).toBe(stored?.done_at)
  })

  it('replace_done_todo — done.userId를 바꿔 보내도 소유자는 그대로다', async () => {
    const auth = makeIntegrationAuth()
    const other = makeIntegrationAuth()
    const done = await seedDoneTodo(auth, 'owned')

    await replaceDoneTodo.execute(auth, { done: { ...done, userId: other.userId } })

    const mine = (await getDoneTodos.execute(auth, { size: 50 })) as GetDoneTodosResult
    const others = (await getDoneTodos.execute(other, { size: 50 })) as GetDoneTodosResult
    expect(mine.some((d) => d.uuid === done.uuid)).toBe(true)
    expect(others).toEqual([])
  })

  it('revert_done_todo — done을 active todo로 복귀 (auth user 면 round-trip)', async () => {
    const auth = makeIntegrationAuth()
    const done = await seedDoneTodo(auth, 'to-revert')

    const result = (await revertDoneTodo.execute(auth, {
      done_todo_id: done.uuid,
    })) as RevertDoneTodoResult
    expect(typeof result.todo.uuid).toBe('string')
    expect(result.todo.userId).toBe(auth.userId)
  })

  it('delete_done_todo — status:ok 반환', async () => {
    const auth = makeIntegrationAuth()
    const done = await seedDoneTodo(auth, 'to-delete')

    const result = (await deleteDoneTodo.execute(auth, {
      done_todo_id: done.uuid,
    })) as { status: string }
    expect(result.status).toBe('ok')
  })
})
