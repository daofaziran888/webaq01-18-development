/**
 * 断面补测办理领域规则测试
 * 覆盖任务链路：SC-07 无底泥 → 下发未领取 → 迟到有效记录到达后的两条裁决路径，
 * 以及未确认不能闭合、重复提交幂等、断面间独立、底泥回写桥接。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  buildSectionBoard,
  dispatchRetest,
  claimRetestOrder,
  submitRetestResult,
  confirmRetestResult,
  closeGapWithLateRecord,
  keepRetestEligible,
  syncRetestFromSedimentRow,
  listRetestOrders,
  listGapClosures,
  sedimentNoOf,
  RETEST_ORDER_KEY,
  GAP_CLOSURE_KEY,
} from '@/domain/section-retest'

function flowRow(section: string, id: number): EntryRow {
  return {
    id, status: '已确认', pending: false, abnormal: false,
    断面编号: section, 流速读数: '1.2', 过流面积: '4.0',
    登记编号: `FL-${section}`, 负责人: '流量员', 生效版本: 'v1', 附注: '',
  }
}

function waterRow(section: string, id: number): EntryRow {
  return {
    id, status: '已确认', pending: false, abnormal: false,
    采样点位: `${section} 断面取水点`, 溶解氧值: '7.6', 浊度读数: '3.2',
    登记编号: `WT-${section}`, 负责人: '水质员', 生效版本: 'v1', 附注: '',
  }
}

function sedimentRow(over: Partial<EntryRow> & { id: number; 断面编号: string }): EntryRow {
  const section = over['断面编号']
  return {
    status: '已确认', pending: false, abnormal: false,
    泥层厚度: '20', 有机质值: '2.5',
    登记编号: `SD-${section}-${over.id}`,
    底泥编号: `SD-${section}-${over.id}`,
    负责人: '采样员', 生效版本: 'v1', 附注: '',
    ...over,
  }
}

function resetWorld(sediment: EntryRow[] = []) {
  saveRows('flow', [flowRow('SC-07', 1), flowRow('SC-08', 2)])
  saveRows('water', [waterRow('SC-07', 1), waterRow('SC-08', 2)])
  saveRows('sediment', sediment)
  saveRows(RETEST_ORDER_KEY, [])
  saveRows(GAP_CLOSURE_KEY, [])
}

function sedRows(): EntryRow[] {
  return listRows('sediment')
}

describe('断面补测：三态联测分析', () => {
  beforeEach(() => resetWorld())

  it('状态1 没有底泥：底泥缺项 missing 且可下发补测', () => {
    const board = buildSectionBoard('SC-07')
    const sedGap = board.gaps.find((g) => g.element === 'sediment')!
    expect(sedGap.status).toBe('missing')
    expect(sedGap.closed).toBe(false)
    expect(sedGap.actions.dispatch).toBe(true)
    expect(board.sediment.effectiveRows).toHaveLength(0)
  })

  it('状态2 已下发未领取：缺项 open-order，原单此刻可领取', () => {
    const dispatched = dispatchRetest({ section: 'SC-07', assignee: '底泥补测组' })
    expect(dispatched.ok).toBe(true)
    const order = dispatched.order!
    expect(order['补测单号']).toBe('BC-SC07-001')
    expect(order.status).toBe('已下发')
    expect(String(order['领取人'] ?? '')).toBe('')

    const board = buildSectionBoard('SC-07')
    const sedGap = board.gaps.find((g) => g.element === 'sediment')!
    expect(sedGap.status).toBe('open-order')
    expect(sedGap.actions.claim).toBe(true)
    expect(board.pendingClaimCount).toBe(1)
  })

  it('状态3 迟到有效记录到达：冲突态同时列出两份来源，保留领取与采用两个动作', () => {
    dispatchRetest({ section: 'SC-07' })
    const late = sedimentRow({
      id: 9, 断面编号: 'SC-07', 登记编号: 'SD-SC07-LATE', 底泥编号: 'SD-SC07-LATE',
      附注: '先前遗漏，迟到的有效底泥记录',
    })
    saveRows('sediment', [late])

    const board = buildSectionBoard('SC-07')
    const sedGap = board.gaps.find((g) => g.element === 'sediment')!
    expect(sedGap.status).toBe('conflict')
    expect(sedGap.lateRecords.map(sedimentNoOf)).toContain('SD-SC07-LATE')
    expect(sedGap.actions.adoptLate).toBe(true)
    expect(sedGap.actions.claim).toBe(true)
    expect(sedGap.actions.keepRetest).toBe(true)
    expect(sedGap.message).toContain('SD-SC07-LATE')
    expect(sedGap.message).toContain('BC-SC07-001')
  })

  it('同断面已有已确认底泥且无补测单时判定 covered，不误报缺项', () => {
    resetWorld([sedimentRow({ id: 1, 断面编号: 'SC-07', 登记编号: 'SD-SC07-OK', 底泥编号: 'SD-SC07-OK' })])
    const board = buildSectionBoard('SC-07')
    const sedGap = board.gaps.find((g) => g.element === 'sediment')!
    expect(sedGap.status).toBe('covered')
    expect(sedGap.closed).toBe(true)
    expect(sedGap.closingNo).toBe('SD-SC07-OK')
  })
})

describe('断面补测：下发/领取/提交/确认 状态机', () => {
  beforeEach(() => resetWorld())

  it('重复下发同一缺项只返回同一份进行中补测单', () => {
    const first = dispatchRetest({ section: 'SC-07' })
    const second = dispatchRetest({ section: 'SC-07' })
    expect(second.ok).toBe(true)
    expect(second.duplicated).toBe(true)
    expect(second.order!.id).toBe(first.order!.id)
    expect(listRetestOrders()).toHaveLength(1)
  })

  it('未领取不能提交结果；领取后提交生成一条待确认底泥记录', () => {
    const { order } = dispatchRetest({ section: 'SC-07' })
    const early = submitRetestResult(order!.id, { thickness: '10' })
    expect(early.ok).toBe(false)
    expect(early.message).toContain('领取')

    const claim = claimRetestOrder(order!.id, '周核验')
    expect(claim.ok).toBe(true)
    expect(claim.order!.status).toBe('已领取')

    const submitted = submitRetestResult(order!.id, { thickness: '24.5', organic: '2.8', person: '周核验' })
    expect(submitted.ok).toBe(true)
    expect(submitted.sedimentNo).toBe('SEDI-RT-0001')
    const linked = sedRows().filter((r) => r['补测单号'] === 'BC-SC07-001')
    expect(linked).toHaveLength(1)
    expect(linked[0].status).toBe('待确认')
    // 待确认期间缺项仍未闭合
    const gap = buildSectionBoard('SC-07').gaps.find((g) => g.element === 'sediment')!
    expect(gap.status).toBe('submitted-pending')
    expect(gap.closed).toBe(false)
  })

  it('相同补测重复提交只生成一份有效结果（幂等）', () => {
    const { order } = dispatchRetest({ section: 'SC-07' })
    claimRetestOrder(order!.id, '周核验')
    const r1 = submitRetestResult(order!.id, { thickness: '24.5' })
    const r2 = submitRetestResult(order!.id, { thickness: '99.9' })
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    expect(r2.duplicated).toBe(true)
    expect(r2.sedimentNo).toBe(r1.sedimentNo)
    const linked = sedRows().filter((r) => r['补测单号'] === 'BC-SC07-001')
    expect(linked).toHaveLength(1)
    expect(String(linked[0]['泥层厚度'])).toBe('24.5')
  })

  it('确认回写底泥后缺项以补测编号闭合，底泥记录变为已确认', () => {
    const { order } = dispatchRetest({ section: 'SC-07' })
    claimRetestOrder(order!.id, '李核验')
    const submitted = submitRetestResult(order!.id, { thickness: '31.2', organic: '3.9' })
    const confirmed = confirmRetestResult(order!.id, '李核验')
    expect(confirmed.ok).toBe(true)
    expect(confirmed.sedimentNo).toBe(submitted.sedimentNo)
    const closedOrder = listRetestOrders().find((o) => o.id === order!.id)!
    expect(closedOrder.status).toBe('已闭环')
    expect(closedOrder['结束方式']).toBe('补测核验')
    const sed = sedRows().find((r) => r['底泥编号'] === submitted.sedimentNo)!
    expect(sed.status).toBe('已确认')
    const gap = buildSectionBoard('SC-07').gaps.find((g) => g.element === 'sediment')!
    expect(gap.status).toBe('closed-retest')
    expect(gap.closingNo).toBe(submitted.sedimentNo)
  })

  it('领取校验领取人非空且不可被他人重复领取', () => {
    const { order } = dispatchRetest({ section: 'SC-07', assignee: '组' })
    expect(claimRetestOrder(order!.id, '  ').ok).toBe(false)
    expect(claimRetestOrder(order!.id, '甲').ok).toBe(true)
    const second = claimRetestOrder(order!.id, '乙')
    expect(second.ok).toBe(false)
    expect(second.message).toContain('甲')
  })
})

describe('冲突裁决：迟到记录 vs 原补测单', () => {
  beforeEach(() => {
    resetWorld()
    dispatchRetest({ section: 'SC-07', orderNo: 'BC-SC07-001' })
    saveRows('sediment', [
      sedimentRow({
        id: 9, 断面编号: 'SC-07', 登记编号: 'SD-SC07-LATE', 底泥编号: 'SD-SC07-LATE',
        附注: '先前遗漏，迟到的有效底泥记录',
      }),
    ])
  })

  it('未确认的迟到记录不能结束缺项', () => {
    saveRows('sediment', [
      sedimentRow({ id: 10, 断面编号: 'SC-07', status: '待确认', 底泥编号: 'SD-UNCONF', 登记编号: 'SD-UNCONF' }),
    ])
    const result = closeGapWithLateRecord('SC-07', 'sediment', 10)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('未确认')
    expect(listRetestOrders()[0].status).toBe('已下发')
  })

  it('路径A：用有效迟到记录结束缺项，原单替代且真实原单失去领取资格', () => {
    const result = closeGapWithLateRecord('SC-07', 'sediment', 'SD-SC07-LATE')
    expect(result.ok).toBe(true)
    expect(result.sedimentNo).toBe('SD-SC07-LATE')

    const order = listRetestOrders()[0]
    expect(order.status).toBe('已替代')
    expect(order['替代底泥编号']).toBe('SD-SC07-LATE')
    expect(order['冲突决策']).toBe('采用迟到记录')

    const claimById = claimRetestOrder(1, '周核验')
    expect(claimById.ok).toBe(false)
    expect(claimById.message).toContain('SD-SC07-LATE')
    expect(claimById.message).toContain('不再具备领取资格')
    const claimByNo = claimRetestOrder('BC-SC07-001', '周核验')
    expect(claimByNo.ok).toBe(false)

    const closures = listGapClosures()
    expect(closures.some((c) => c['底泥编号'] === 'SD-SC07-LATE')).toBe(true)

    const gap = buildSectionBoard('SC-07').gaps.find((g) => g.element === 'sediment')!
    expect(gap.status).toBe('closed-late')
    expect(gap.closed).toBe(true)
  })

  it('路径B：保留原补测资格，领取核验提交确认后由补测结果闭合，迟到记录保留', () => {
    const kept = keepRetestEligible(1)
    expect(kept.ok).toBe(true)
    expect(listRetestOrders()[0]['冲突决策']).toBe('保留补测')

    expect(claimRetestOrder('BC-SC07-001', '李核验').ok).toBe(true)
    const submitted = submitRetestResult(1, { thickness: '30', organic: '3.5' })
    // 迟到记录占用 sediment id=9，回写新记录 id=10 → 编号 SEDI-RT-0010
    expect(submitted.sedimentNo).toBe('SEDI-RT-0010')
    expect(submitted.sedimentNo).not.toBe('SD-SC07-LATE')
    confirmRetestResult(1)

    const gap = buildSectionBoard('SC-07').gaps.find((g) => g.element === 'sediment')!
    expect(gap.status).toBe('closed-retest')
    expect(gap.closingNo).toBe('SEDI-RT-0010')
    const rows = sedRows()
    expect(rows.some((r) => r['底泥编号'] === 'SD-SC07-LATE' && r.status === '已确认')).toBe(true)
    expect(rows.filter((r) => r['补测单号'] === 'BC-SC07-001')).toHaveLength(1)
  })
})

describe('断面独立性与底泥回写桥接', () => {
  beforeEach(() => resetWorld())

  it('SC-07 采用迟到记录替代后，SC-08 原单仍可领取闭环', () => {
    dispatchRetest({ section: 'SC-07', orderNo: 'BC-SC07-001' })
    dispatchRetest({ section: 'SC-08', orderNo: 'BC-SC08-001' })
    saveRows('sediment', [
      sedimentRow({ id: 9, 断面编号: 'SC-07', 底泥编号: 'SD-LATE', 登记编号: 'SD-LATE', 附注: '迟到遗漏' }),
    ])
    const adopt = closeGapWithLateRecord('SC-07', 'sediment', 'SD-LATE')
    expect(adopt.ok).toBe(true)

    const sc08 = listRetestOrders().find((o) => o['补测单号'] === 'BC-SC08-001')!
    expect(sc08.status).toBe('已下发')
    expect(claimRetestOrder('BC-SC08-001', '吴监测').ok).toBe(true)
    expect(submitRetestResult(sc08.id, { thickness: '19' }).ok).toBe(true)
    expect(confirmRetestResult(sc08.id).ok).toBe(true)
    expect(buildSectionBoard('SC-08').gaps.find((g) => g.element === 'sediment')!.status).toBe('closed-retest')
    expect(buildSectionBoard('SC-07').gaps.find((g) => g.element === 'sediment')!.status).toBe('closed-late')
  })

  it('在底泥模块确认带补测单号的记录会桥接回写补测单闭环', () => {
    const { order } = dispatchRetest({ section: 'SC-07' })
    claimRetestOrder(order!.id, '监测员')
    const submitted = submitRetestResult(order!.id, { thickness: '20' })
    // 模拟监测员在 /sediment 页对该待确认记录执行原生「记录底泥」动作 → 状态变为已确认
    const rows = sedRows()
    const idx = rows.findIndex((r) => r.id === submitted.sedimentRowId)
    expect(idx).toBeGreaterThanOrEqual(0)
    rows[idx] = { ...rows[idx], status: '已确认', pending: false }
    saveRows('sediment', rows)
    const fresh = sedRows()[idx]
    const sync = syncRetestFromSedimentRow(fresh)
    expect(sync.changed).toBe(true)
    expect(sync.message).toContain('BC-SC07-001')
    expect(listRetestOrders().find((o) => o.id === order!.id)!.status).toBe('已闭环')
  })
})
