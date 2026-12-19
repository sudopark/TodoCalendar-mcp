import { describe, expect, it } from 'vitest'
import { tools } from '../../src/tools/index.js'

describe('tools registry', () => {
  it('등록된 tool 모두 — 키는 각 tool의 name과 일치', () => {
    expect(Object.keys(tools).sort()).toEqual([
      'branch_schedule_repeating',
      'clear_foremost_event',
      'complete_todo',
      'create_schedule',
      'create_tag',
      'create_todo',
      'delete_done_todo',
      'delete_event_detail',
      'delete_schedule',
      'delete_tag',
      'delete_todo',
      'describe_tool',
      'exclude_schedule_occurrence',
      'get_done_todos',
      'get_event_details',
      'get_expanded_schedules',
      'get_expanded_todos',
      'get_foremost_event',
      'get_schedules',
      'get_tags',
      'get_todos',
      'replace_done_todo',
      'replace_schedule_occurrence',
      'replace_tag',
      'replace_todo',
      'revert_done_todo',
      'set_event_detail',
      'set_foremost_event',
      'update_schedule',
      'update_todo',
    ])
  })

  it('각 entry는 ToolDefinition 모양 — name·description·scopes·schemas·execute', () => {
    for (const [key, tool] of Object.entries(tools)) {
      expect(tool.name).toBe(key)
      expect(typeof tool.description).toBe('string')
      expect(tool.description.length).toBeGreaterThan(0)
      expect(typeof tool.docs).toBe('string')
      expect(tool.docs.length).toBeGreaterThan(0)
      // description은 탐색용 요약 — docs(전체 가이드)보다 길 수 없다 (#73)
      expect(tool.description.length).toBeLessThanOrEqual(tool.docs.length)
      expect(Array.isArray(tool.scopes)).toBe(true)
      expect(tool.scopes.length).toBeGreaterThan(0)
      expect(tool.inputSchema).toBeDefined()
      expect(tool.outputSchema).toBeDefined()
      expect(typeof tool.execute).toBe('function')
    }
  })

  it('scope 매핑 — get_*와 describe_tool(메타, 무변이)은 read:calendar, 나머지는 write:calendar (set_foremost_event만 둘 다)', () => {
    for (const [key, tool] of Object.entries(tools)) {
      // set_foremost_event만 예외 — pin 전에 대상 종류를 단건 조회로 판별하므로 read도 함께 요구한다.
      const expected =
        key === 'describe_tool' || key.startsWith('get_')
          ? ['read:calendar']
          : key === 'set_foremost_event'
            ? ['read:calendar', 'write:calendar']
            : ['write:calendar']
      expect(tool.scopes).toEqual(expected)
    }
  })

  // 디렉토리 제출 요건 (#72, #95) — 리뷰어가 이 값으로 위험도를 판단한다. OpenAI
  // plugin-guidelines §6.3은 세 hint 전부를 explicit boolean으로 요구하므로 생략 불가.
  it('annotations — 전 tool에 사람이 읽는 title', () => {
    for (const [key, tool] of Object.entries(tools)) {
      expect(tool.annotations.title, key).toBeTypeOf('string')
      expect(tool.annotations.title.length, key).toBeGreaterThan(0)
    }
  })

  it('annotations — 조회 tool은 readOnlyHint true, 나머지는 false', () => {
    for (const [key, tool] of Object.entries(tools)) {
      const isRead = key === 'describe_tool' || key.startsWith('get_')
      expect(tool.annotations.readOnlyHint, key).toBe(isRead)
    }
  })

  // 읽기 tool도 생략 금지 — 스펙 기본값이 true라서 빈 칸은 "파괴적"으로 읽힌다.
  it('annotations — destructiveHint는 읽기 tool까지 전원 명시', () => {
    for (const [key, tool] of Object.entries(tools)) {
      expect(tool.annotations.destructiveHint, key).toBeTypeOf('boolean')
    }
  })

  // MCP 스펙: additive 가 아닌 변경은 파괴적이다. 순수 추가(create_*)만 비파괴.
  it('annotations — destructiveHint true 목록', () => {
    const destructive = Object.entries(tools)
      .filter(([, tool]) => tool.annotations.destructiveHint)
      .map(([key]) => key)
      .sort()
    expect(destructive).toEqual([
      'branch_schedule_repeating',
      'clear_foremost_event',
      // 완료하면 active 목록에서 사라진다. 되돌릴 수 있다는 점은 비파괴의 근거가 아니다.
      'complete_todo',
      'delete_done_todo',
      'delete_event_detail',
      'delete_schedule',
      'delete_tag',
      'delete_todo',
      'exclude_schedule_occurrence',
      // 레코드를 통째로 갈아끼운다 — echo 에서 빠진 필드는 사라진다 (#98).
      'replace_done_todo',
      'replace_schedule_occurrence',
      // 태그를 통째로 갈아끼운다 — 넘기지 않은 color_hex 는 사라진다 (#98).
      'replace_tag',
      'replace_todo',
      // done 레코드를 지우고 active를 재생성한다.
      'revert_done_todo',
      // 생략한 detail 필드가 unset 된다.
      'set_event_detail',
      // 기존 pin을 교체한다.
      'set_foremost_event',
      // PATCH 도 지정한 필드의 이전 값을 덮어쓴다. 반복 규칙을 바꾸면 지난 회차까지 바뀐다.
      'update_schedule',
      'update_todo',
    ])
  })

  // 전 tool이 인증된 계정 범위 안에서만 동작한다 — 열린 외부 세계를 건드리는 tool 없음.
  it('annotations — openWorldHint는 전 tool false', () => {
    for (const [key, tool] of Object.entries(tools)) {
      expect(tool.annotations.openWorldHint, key).toBe(false)
    }
  })

  it('frozen — 런타임에 tool 추가/교체 불가', () => {
    expect(Object.isFrozen(tools)).toBe(true)
  })
})
