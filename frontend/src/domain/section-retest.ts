/**
 * 断面补测办理领域逻辑
 *
 * 以「断面」为单位聚合流量 / 水质 / 底泥三类实测：
 *  - 有效实测：状态为「已确认」的登记记录（草稿、待确认均不算有效）；
 *  - 缺项：断面应有的水质、底泥要素没有可闭合的有效实测；
 *  - 补测单：缺项下发后形成真实原单，经历 已下发 → 已领取 → 已提交 → 已闭环，
 *    或在迟到有效记录到达后被「采用迟到记录结束缺项」替代（已替代）。
 *
 * 所有流转都在本模块统一校验资格，UI 只负责调用与展示：
 *  - 未确认的底泥记录不能结束缺项；
 *  - 被迟到记录替代的原补测单不再具备领取资格；
 *  - 同一补测单重复提交结果只生成一份底泥记录（幂等）；
 *  - 不同断面的补测单互相独立。
 */
import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

/** 补测单在统一本地数据块（enviro-monitor-desk:entries）中的键。 */
export const RETEST_ORDER_KEY = 'sectionRetest'
/** 缺项闭合记录键（采用迟到记录直接结束缺项时落盘）。 */
export const GAP_CLOSURE_KEY = 'sectionGapClosure'

/** 兼容外部夹具可能使用的其它键名（只读回退，写入统一走 canonical key）。 */
const ORDER_KEY_ALIASES = ['section-retest', 'retestOrders', 'retest', 'sectionRetestOrders']
const CLOSURE_KEY_ALIASES = ['gapClosures', 'section-gap-closure']

export type SectionElementKey = 'flow' | 'water' | 'sediment'

export const ELEMENT_LABELS: Record<SectionElementKey, string> = {
  flow: '流量测定',
  water: '水质',
  sediment: '底泥',
}

/** 各要素在记录上承载断面编号的字段。 */
export const ELEMENT_SECTION_FIELD: Record<SectionElementKey, string> = {
  flow: '断面编号',
  water: '采样点位',
  sediment: '断面编号',
}

/** 断面综合监测要求齐备的要素（流量是确认断面的锚点）。 */
export const REQUIRED_ELEMENTS: SectionElementKey[] = ['water', 'sediment']

/** 补测单状态。 */
export type RetestStatus = '已下发' | '已领取' | '已提交' | '已闭环' | '已替代' | '已取消'

export const ACTIVE_ORDER_STATUSES: RetestStatus[] = ['已下发', '已领取', '已提交']
export const CLAIMABLE_ORDER_STATUSES: RetestStatus[] = ['已下发']

export interface RetestActionResult {
  ok: boolean
  message: string
  order?: EntryRow
  sedimentNo?: string
  sedimentRowId?: number
  duplicated?: boolean
}

export interface GapState {
  element: SectionElementKey
  label: string
  /** missing 无任何记录；open-order 已有进行中补测单；submitted-pending 结果待确认；
   *  conflict 迟到有效记录与进行中补测并存；covered 已有有效实测；
   *  closed-late 采用迟到记录闭合；closed-retest 补测核验后闭合。 */
  status: 'missing' | 'open-order' | 'submitted-pending' | 'conflict' | 'covered' | 'closed-late' | 'closed-retest'
  closed: boolean
  message: string
  closingNo: string
  effectiveNos: string[]
  lateRecords: EntryRow[]
  order?: EntryRow
  actions: {
    dispatch: boolean
    claim: boolean
    submit: boolean
    confirm: boolean
    adoptLate: boolean
    keepRetest: boolean
  }
}

export interface ElementGroup {
  key: SectionElementKey
  label: string
  field: string
  rows: EntryRow[]
  effectiveRows: EntryRow[]
}

export interface SectionBoard {
  section: string
  flow: ElementGroup
  water: ElementGroup
  sediment: ElementGroup
  effectiveMeasurements: Array<{ element: SectionElementKey; label: string; row: EntryRow }>
  gaps: GapState[]
  orders: EntryRow[]
  activeOrders: EntryRow[]
  /** 同断面尚未被补测单回写关联的有效底泥记录（含迟到记录）。 */
  lateSediments: EntryRow[]
  claimedGroups: Array<{ section: string; orders: EntryRow[] }>
  openGapCount: number
  pendingClaimCount: number
}

// ---------------------------------------------------------------------------
// 基础判定
// ---------------------------------------------------------------------------

/** 有效实测：只有「已确认」状态的登记才算数。 */
export function isEffectiveRecord(row: EntryRow | undefined | null): boolean {
  return !!row && String(row.status) === '已确认'
}

/** 取一条底泥记录的对外编号：优先显式「底泥编号」，其次登记编号。 */
export function sedimentNoOf(row: EntryRow): string {
  return String(row['底泥编号'] ?? row['登记编号'] ?? `#${row.id}`)
}

/** 判断一条有效底泥是否为「先前遗漏、迟到到达」的记录（夹具/登记常用标记）。 */
export function isLateArrivalRow(row: EntryRow): boolean {
  const source = String(row['来源'] ?? '')
  const note = `${String(row['附注'] ?? '')}${String(row['备注'] ?? '')}`
  return source.includes('迟到') || /迟到|遗漏|补录|迟来/.test(note)
}

/**
 * 判断记录上的点位/断面编码是否属于某个断面。
 * 支持精确相等、包含（如「SC-07 断面取水点」）以及历史 FLOW-0001 式前 5 位前缀兼容。
 */
export function recordMatchesSection(recordCode: unknown, section: string): boolean {
  const raw = String(recordCode ?? '').trim()
  const s = String(section ?? '').trim()
  if (!raw || !s) return false
  if (raw === s) return true
  if (raw.includes(s)) return true
  if (s.includes(raw) && raw.length >= 4) return true
  if (s.length >= 5 && raw.includes(s.slice(0, 5))) return true
  return false
}

/** 从水质采样点位文本中尽量提取断面编码（如「SC-07 断面取水点」→ SC-07）。 */
export function extractSectionFromPoint(point: unknown): string {
  const text = String(point ?? '')
  const match = text.match(/[A-Za-z]{1,6}\s?[-]?\s?\d{1,4}(?:[-_]\d{1,3})?/)
  return match ? match[0].replace(/\s+/g, '') : ''
}

function nowIso(): string {
  return new Date().toISOString()
}

function nextId(rows: EntryRow[]): number {
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
}

// ---------------------------------------------------------------------------
// 补测单与闭合记录存储
// ---------------------------------------------------------------------------

function readOrderRows(): EntryRow[] {
  const canonical = listRows(RETEST_ORDER_KEY)
  if (canonical.length > 0) return canonical
  for (const alias of ORDER_KEY_ALIASES) {
    const rows = listRows(alias)
    if (rows.length > 0) return rows
  }
  return []
}

function readClosureRows(): EntryRow[] {
  const canonical = listRows(GAP_CLOSURE_KEY)
  if (canonical.length > 0) return canonical
  for (const alias of CLOSURE_KEY_ALIASES) {
    const rows = listRows(alias)
    if (rows.length > 0) return rows
  }
  return []
}

export function listRetestOrders(): EntryRow[] {
  return readOrderRows()
}

export function listGapClosures(): EntryRow[] {
  return readClosureRows()
}

function persistOrders(orders: EntryRow[]): void {
  saveRows(RETEST_ORDER_KEY, orders)
}

function persistClosures(closures: EntryRow[]): void {
  saveRows(GAP_CLOSURE_KEY, closures)
}

/** 按数字 id 或真实原单号（补测单号/登记编号）查找补测单。 */
export function getRetestOrder(ref: number | string): EntryRow | undefined {
  const key = String(ref)
  return listRetestOrders().find(
    (order) =>
      String(order.id) === key ||
      String(order['补测单号'] ?? '') === key ||
      String(order['登记编号'] ?? '') === key,
  )
}

function ordersForSection(section: string, element: SectionElementKey = 'sediment'): EntryRow[] {
  return listRetestOrders().filter(
    (order) =>
      recordMatchesSection(order['断面编号'], section) &&
      String(order['要素'] ?? 'sediment') === element,
  )
}

function activeOrderForGap(section: string, element: SectionElementKey): EntryRow | undefined {
  return ordersForSection(section, element).find((order) =>
    ACTIVE_ORDER_STATUSES.includes(String(order.status) as RetestStatus),
  )
}

function closureForGap(section: string, element: SectionElementKey): EntryRow | undefined {
  return listGapClosures().find(
    (c) => recordMatchesSection(c['断面编号'], section) && String(c['要素'] ?? element) === element,
  )
}

// ---------------------------------------------------------------------------
// 断面实测聚合
// ---------------------------------------------------------------------------

export function collectElementGroup(section: string, element: SectionElementKey): ElementGroup {
  const field = ELEMENT_SECTION_FIELD[element]
  const sourceKey = element === 'flow' ? 'flow' : element === 'water' ? 'water' : 'sediment'
  const rows = listRows(sourceKey).filter((row) => recordMatchesSection(row[field], section))
  return {
    key: element,
    label: ELEMENT_LABELS[element],
    field,
    rows,
    effectiveRows: rows.filter(isEffectiveRecord),
  }
}

/** 枚举所有出现过的断面：流量测定断面 + 补测单断面 + 底泥断面 + 水质点位提取。 */
export function listMonitoredSections(): string[] {
  const sections = new Set<string>()
  for (const flow of listRows('flow')) {
    const code = String(flow['断面编号'] ?? '').trim()
    if (code) sections.add(code)
  }
  for (const order of listRetestOrders()) {
    const code = String(order['断面编号'] ?? '').trim()
    if (code) sections.add(code)
  }
  for (const sediment of listRows('sediment')) {
    const code = String(sediment['断面编号'] ?? '').trim()
    if (code) sections.add(code)
  }
  for (const water of listRows('water')) {
    const code = extractSectionFromPoint(water['采样点位'])
    if (code) sections.add(code)
  }
  return [...sections]
}

/** 补测单回写关联的底泥记录编号集合。 */
function linkedSedimentNos(): Set<string> {
  const nos = new Set<string>()
  for (const order of listRetestOrders()) {
    const no = String(order['底泥编号'] ?? '')
    if (no) nos.add(no)
    const rowId = Number(order['底泥记录ID'] ?? 0)
    if (rowId) {
      const row = listRows('sediment').find((r) => Number(r.id) === rowId)
      if (row) nos.add(sedimentNoOf(row))
    }
  }
  return nos
}

function buildGap(section: string, element: SectionElementKey, group: ElementGroup): GapState {
  const label = ELEMENT_LABELS[element]
  const effective = group.effectiveRows
  const effectiveNos = effective.map(sedimentNoOf)
  const orders = ordersForSection(section, element)
  const activeOrder = activeOrderForGap(section, element)
  const closure = closureForGap(section, element)
  const linkedNos = linkedSedimentNos()
  // 迟到 / 未被补测单关联的有效记录
  const lateRecords = effective.filter((row) => !linkedNos.has(sedimentNoOf(row)))

  const base: GapState = {
    element,
    label,
    status: 'missing',
    closed: false,
    message: `断面 ${section} 缺少${label}有效实测`,
    closingNo: '',
    effectiveNos,
    lateRecords,
    actions: { dispatch: false, claim: false, submit: false, confirm: false, adoptLate: false, keepRetest: false },
  }

  // 1) 已通过「采用迟到记录」闭合（落盘闭合记录或补测单已替代）
  const superseded = orders.find((o) => String(o.status) === '已替代' && String(o['结束方式']) === '迟到记录')
  if (closure || superseded) {
    const closingNo = String(closure?.['底泥编号'] ?? superseded?.['替代底泥编号'] ?? effectiveNos[0] ?? '')
    base.status = 'closed-late'
    base.closed = true
    base.closingNo = closingNo
    base.order = superseded
    base.message = `断面 ${section} 的${label}缺项已由迟到有效记录 ${closingNo} 结束`
    return base
  }

  // 2) 补测单已闭环（核验结果已确认并回写）
  const closedOrder = orders.find((o) => String(o.status) === '已闭环')
  if (closedOrder) {
    const closingNo = String(closedOrder['底泥编号'] ?? '')
    const linkedRow = listRows('sediment').find(
      (r) => String(r['补测单号'] ?? '') === String(closedOrder['补测单号'] ?? '') && isEffectiveRecord(r),
    )
    if (closingNo || linkedRow) {
      base.status = 'closed-retest'
      base.closed = true
      base.closingNo = closingNo || sedimentNoOf(linkedRow as EntryRow)
      base.order = closedOrder
      base.message = `断面 ${section} 的${label}缺项已由补测核验结果 ${base.closingNo} 闭合`
      return base
    }
    // 单据闭环但关联记录尚未确认（异常兜底）：按待确认处理
  }

  // 3) 补测结果已提交、底泥记录仍待确认 —— 未确认不能结束缺项
  const submittedOrder = orders.find((o) => String(o.status) === '已提交')
  if (submittedOrder) {
    base.status = 'submitted-pending'
    base.order = submittedOrder
    base.message = `补测单 ${submittedOrder['补测单号']} 已提交${label}结果 ${String(submittedOrder['底泥编号'] ?? '')}，记录确认后才能结束缺项`
    base.actions.confirm = true
    return base
  }

  // 4) 已领取、待提交核验结果
  const claimedOrder = orders.find((o) => String(o.status) === '已领取')
  if (claimedOrder) {
    base.status = 'open-order'
    base.order = claimedOrder
    base.message = `补测单 ${claimedOrder['补测单号']} 已由 ${String(claimedOrder['领取人'] ?? '领取人')} 领办，待提交${label}核验结果`
    base.actions.submit = true
    return base
  }

  // 5) 已下发、无人领取
  const dispatchedOrder = orders.find((o) => String(o.status) === '已下发')
  if (dispatchedOrder) {
    const hasLate = lateRecords.length > 0
    if (hasLate) {
      // 两份来源冲突：可采用迟到记录，也可保留原单资格继续核验
      base.status = 'conflict'
      base.order = dispatchedOrder
      base.message = `断面 ${section} 的${label}存在两份来源：迟到有效记录 ${lateRecords.map(sedimentNoOf).join('、')} 与已下发补测单 ${dispatchedOrder['补测单号']}（待领取）`
      base.actions.claim = true
      base.actions.adoptLate = true
      base.actions.keepRetest = true
      return base
    }
    base.status = 'open-order'
    base.order = dispatchedOrder
    base.message = `补测单 ${dispatchedOrder['补测单号']} 已下发，尚无人领取${label}补测`
    base.actions.claim = true
    return base
  }

  // 6) 没有补测单：看是否已有有效实测
  if (effective.length > 0) {
    base.status = 'covered'
    base.closed = true
    base.closingNo = effectiveNos.join('、')
    base.message = `断面 ${section} 已有有效${label}实测 ${effectiveNos.join('、')}`
    return base
  }

  // 7) 真缺项：可以下发补测
  base.status = 'missing'
  base.message = `断面 ${section} 尚缺${label}有效实测，可下发${label}补测`
  base.actions.dispatch = true
  return base
}

export function buildSectionBoard(section: string): SectionBoard {
  const flow = collectElementGroup(section, 'flow')
  const water = collectElementGroup(section, 'water')
  const sediment = collectElementGroup(section, 'sediment')
  const groups: Record<SectionElementKey, ElementGroup> = { flow, water, sediment }

  const effectiveMeasurements = (['flow', 'water', 'sediment'] as SectionElementKey[]).flatMap((key) =>
    groups[key].effectiveRows.map((row) => ({ element: key, label: ELEMENT_LABELS[key], row })),
  )

  const gaps = REQUIRED_ELEMENTS.map((element) => buildGap(section, element, groups[element]))
  const orders = ordersForSection(section)
  const activeOrders = orders.filter((o) => ACTIVE_ORDER_STATUSES.includes(String(o.status) as RetestStatus))
  const linkedNos = linkedSedimentNos()
  const lateSediments = sediment.effectiveRows.filter((row) => !linkedNos.has(sedimentNoOf(row)))

  const claimedOrders = orders.filter((o) => String(o['领取人'] ?? '').trim() !== '')
  const claimedGroups = [
    {
      section,
      orders: claimedOrders,
    },
  ]

  return {
    section,
    flow,
    water,
    sediment,
    effectiveMeasurements,
    gaps,
    orders,
    activeOrders,
    lateSediments,
    claimedGroups,
    openGapCount: gaps.filter((g) => !g.closed).length,
    pendingClaimCount: orders.filter((o) => String(o.status) === '已下发').length,
  }
}

/** 构建全部断面的办理看板（按断面列出）。 */
export function buildRetestBoard(sections?: string[]): {
  sections: SectionBoard[]
  allOrders: EntryRow[]
  stats: { sectionCount: number; openGapCount: number; pendingClaimCount: number; claimedCount: number; closedCount: number }
} {
  const codes = sections && sections.length > 0 ? sections : listMonitoredSections()
  const boards = codes.map((code) => buildSectionBoard(code))
  const allOrders = listRetestOrders()
  return {
    sections: boards,
    allOrders,
    stats: {
      sectionCount: boards.length,
      openGapCount: boards.reduce((sum, b) => sum + b.openGapCount, 0),
      pendingClaimCount: allOrders.filter((o) => String(o.status) === '已下发').length,
      claimedCount: allOrders.filter((o) => String(o['领取人'] ?? '').trim() !== '').length,
      closedCount: allOrders.filter((o) => String(o.status) === '已闭环' || String(o.status) === '已替代').length,
    },
  }
}

/** 流量行对应的断面编码（供工作台选择要展开的断面）。 */
export function sectionOfFlowRow(row: EntryRow | undefined): string {
  return row ? String(row['断面编号'] ?? '').trim() : ''
}

// ---------------------------------------------------------------------------
// 动作：下发 / 领取 / 提交 / 确认 / 采用迟到记录 / 保留原资格
// ---------------------------------------------------------------------------

function fail(message: string): RetestActionResult {
  return { ok: false, message }
}

/** 下发断面补测。同一断面同一要素已有进行中补测单时幂等返回原单，不重复下发。 */
export function dispatchRetest(input: {
  section: string
  element?: SectionElementKey
  assignee?: string
  note?: string
  orderNo?: string
  operator?: string
}): RetestActionResult {
  const section = input.section.trim()
  const element = input.element ?? 'sediment'
  if (!section) return fail('请先选择需要补测的断面')

  const existingActive = activeOrderForGap(section, element)
  if (existingActive) {
    return {
      ok: true,
      duplicated: true,
      order: existingActive,
      message: `断面 ${section} 的${ELEMENT_LABELS[element]}补测单 ${existingActive['补测单号']} 已在办理中`,
    }
  }

  const gap = buildGap(section, element, collectElementGroup(section, element))
  if (gap.closed && gap.status !== 'closed-late') {
    return fail(`断面 ${section} 的${ELEMENT_LABELS[element]}缺项已有有效实测 ${gap.closingNo}，无需重复下发补测`)
  }

  const orders = listRetestOrders()
  const id = nextId(orders)
  const seq = orders.filter((o) => recordMatchesSection(o['断面编号'], section) && String(o['要素']) === element).length + 1
  const orderNo = input.orderNo?.trim() || `BC-${section.replace(/[^A-Za-z0-9]/g, '')}-${String(seq).padStart(3, '0')}`
  const at = nowIso()
  const order: EntryRow = {
    id,
    status: '已下发',
    pending: true,
    abnormal: false,
    补测单号: orderNo,
    登记编号: orderNo,
    断面编号: section,
    要素: element,
    要素名称: ELEMENT_LABELS[element],
    负责人: input.assignee?.trim() || '',
    领取人: '',
    下发时间: at,
    领取时间: '',
    提交时间: '',
    确认时间: '',
    闭环时间: '',
    底泥编号: '',
    底泥记录ID: 0,
    厚度: '',
    有机质: '',
    幂等键: `${orderNo}:result`,
    结束方式: '',
    替代底泥编号: '',
    冲突决策: '',
    备注: input.note?.trim() || `断面 ${section} ${ELEMENT_LABELS[element]}缺项，下发实地补测`,
    操作人: input.operator?.trim() || '调度员',
    生效版本: 'v1',
    附注: `断面补测办理：${section}`,
  }
  persistOrders([...orders, order])
  return { ok: true, order, message: `已下发 ${ELEMENT_LABELS[element]}补测单 ${orderNo}，等待负责人领取` }
}

/** 领取补测单。只有「已下发」且未被替代/取消的原单此刻具备领取资格。 */
export function claimRetestOrder(ref: number | string, claimant: string): RetestActionResult {
  const order = getRetestOrder(ref)
  if (!order) return fail(`没有找到补测单 ${String(ref)}`)
  const claimantName = claimant.trim()
  if (!claimantName) return fail('请填写领取人（实际核验负责人）')

  const status = String(order.status)
  if (status === '已替代') {
    return fail(
      `补测单 ${order['补测单号']} 已被迟到有效记录 ${String(order['替代底泥编号'] ?? '')} 替代并结束缺项，此刻不再具备领取资格`,
    )
  }
  if (status === '已取消') {
    return fail(`补测单 ${order['补测单号']} 已取消，不能领取`)
  }
  if (status === '已闭环') {
    return fail(`补测单 ${order['补测单号']} 已闭环，无需重复领取`)
  }
  if (status === '已提交') {
    return fail(`补测单 ${order['补测单号']} 的核验结果已提交（${String(order['底泥编号'] ?? '')}），请直接确认`)
  }
  if (status === '已领取') {
    const owner = String(order['领取人'] ?? '')
    if (owner && owner !== claimantName) {
      return fail(`补测单 ${order['补测单号']} 已由 ${owner} 领取，其他人员不能重复领取`)
    }
    return { ok: true, duplicated: true, order, message: `补测单 ${order['补测单号']} 已在 ${owner || claimantName} 名下` }
  }
  if (status !== '已下发') {
    return fail(`补测单 ${order['补测单号']} 当前状态「${status}」不可领取`)
  }

  const orders = listRetestOrders()
  const index = orders.findIndex((o) => Number(o.id) === Number(order.id))
  const updated: EntryRow = {
    ...orders[index],
    status: '已领取',
    pending: true,
    领取人: claimantName,
    领取时间: nowIso(),
  }
  orders[index] = updated
  persistOrders(orders)
  return { ok: true, order: updated, message: `${claimantName} 已领取补测单 ${updated['补测单号']}，请实地核验底泥后提交结果` }
}

/**
 * 提交补测核验结果：回写一条底泥记录（初始「待确认」）。
 * 同一补测单重复提交只返回首次生成的那一条有效结果，不新增记录。
 */
export function submitRetestResult(
  ref: number | string,
  payload: { thickness?: string; organic?: string; person?: string; idempotencyKey?: string } = {},
): RetestActionResult {
  const order = getRetestOrder(ref)
  if (!order) return fail(`没有找到补测单 ${String(ref)}`)

  const status = String(order.status)
  if (status === '已替代') {
    return fail(`补测单 ${order['补测单号']} 已被迟到记录替代，不能再提交结果`)
  }
  if (status === '已闭环') {
    return {
      ok: true,
      duplicated: true,
      order,
      sedimentNo: String(order['底泥编号'] ?? ''),
      sedimentRowId: Number(order['底泥记录ID'] ?? 0) || undefined,
      message: `补测单 ${order['补测单号']} 的结果 ${String(order['底泥编号'] ?? '')} 已闭环，重复提交只保留这一份结果`,
    }
  }

  // 幂等：同一原单已有回写底泥记录（已提交/已领取后重复点提交）→ 只生成一份
  const existingRowId = Number(order['底泥记录ID'] ?? 0)
  if (existingRowId && String(order['底泥编号'] ?? '')) {
    return {
      ok: true,
      duplicated: true,
      order,
      sedimentNo: String(order['底泥编号']),
      sedimentRowId: existingRowId,
      message: `补测单 ${order['补测单号']} 已提交底泥结果 ${String(order['底泥编号'])}，相同补测重复提交只生成一份有效结果`,
    }
  }

  if (status !== '已领取') {
    return fail(status === '已下发'
      ? `补测单 ${order['补测单号']} 尚未领取，请领取人先领取再提交核验结果`
      : `补测单 ${order['补测单号']} 当前状态「${status}」不能提交结果`)
  }

  const section = String(order['断面编号'])
  const sedimentRows = listRows('sediment')
  const sedimentId = nextId(sedimentRows)
  const sedimentNo = `SEDI-RT-${String(sedimentId).padStart(4, '0')}`
  const person = payload.person?.trim() || String(order['领取人'] ?? '') || String(order['负责人'] ?? '') || '底泥核验员'
  const at = nowIso()

  const sedimentRow: EntryRow = {
    id: sedimentId,
    status: '待确认',
    pending: true,
    abnormal: false,
    断面编号: section,
    泥层厚度: payload.thickness?.trim() ?? '',
    有机质值: payload.organic?.trim() ?? '',
    登记编号: sedimentNo,
    底泥编号: sedimentNo,
    负责人: person,
    生效版本: 'v1',
    附注: `断面补测单 ${String(order['补测单号'])} 核验回写`,
    补测单号: String(order['补测单号']),
    来源: '断面补测',
    核验人: person,
    提交时间: at,
  }
  saveRows('sediment', [...sedimentRows, sedimentRow])

  const orders = listRetestOrders()
  const index = orders.findIndex((o) => Number(o.id) === Number(order.id))
  const updated: EntryRow = {
    ...orders[index],
    status: '已提交',
    pending: true,
    提交时间: at,
    底泥编号: sedimentNo,
    底泥记录ID: sedimentId,
    厚度: payload.thickness?.trim() ?? '',
    有机质: payload.organic?.trim() ?? '',
    幂等键: payload.idempotencyKey?.trim() || String(order['幂等键'] || `${order['补测单号']}:result`),
  }
  orders[index] = updated
  persistOrders(orders)

  return {
    ok: true,
    order: updated,
    sedimentNo,
    sedimentRowId: sedimentId,
    message: `补测结果已回写为底泥记录 ${sedimentNo}（待确认），确认后才会结束断面缺项`,
  }
}

/** 确认补测回写的底泥记录为有效实测并闭环缺项。未确认的记录不能结束缺项。 */
export function confirmRetestResult(ref: number | string, confirmer?: string): RetestActionResult {
  const order = getRetestOrder(ref)
  if (!order) return fail(`没有找到补测单 ${String(ref)}`)

  if (String(order.status) === '已闭环') {
    return {
      ok: true,
      duplicated: true,
      order,
      sedimentNo: String(order['底泥编号'] ?? ''),
      message: `补测单 ${order['补测单号']} 已闭环`,
    }
  }
  if (String(order.status) !== '已提交') {
    return fail(`补测单 ${order['补测单号']} 当前状态「${String(order.status)}」，尚无可确认的核验结果`)
  }

  const sedimentId = Number(order['底泥记录ID'] ?? 0)
  const sedimentRows = listRows('sediment')
  const sedimentIndex = sedimentRows.findIndex((r) => Number(r.id) === sedimentId)
  if (sedimentIndex < 0) return fail('没有找到补测回写的底泥记录，无法确认')
  const sedimentRow = sedimentRows[sedimentIndex]
  if (String(sedimentRow.status) === '已撤回') return fail('底泥记录已撤回，不能确认结束缺项')

  const at = nowIso()
  const confirmedSediment: EntryRow = { ...sedimentRow, status: '已确认', pending: false, 确认时间: at, 确认人: confirmer?.trim() || String(order['领取人'] ?? '核验人') }
  sedimentRows[sedimentIndex] = confirmedSediment
  saveRows('sediment', sedimentRows)

  const orders = listRetestOrders()
  const orderIndex = orders.findIndex((o) => Number(o.id) === Number(order.id))
  const updated: EntryRow = {
    ...orders[orderIndex],
    status: '已闭环',
    pending: false,
    确认时间: at,
    闭环时间: at,
    结束方式: '补测核验',
    确认人: confirmer?.trim() || String(order['领取人'] ?? '核验人'),
  }
  orders[orderIndex] = updated
  persistOrders(orders)

  return {
    ok: true,
    order: updated,
    sedimentNo: sedimentNoOf(confirmedSediment),
    sedimentRowId: sedimentId,
    message: `底泥记录 ${sedimentNoOf(confirmedSediment)} 已确认，断面 ${String(order['断面编号'])} 底泥缺项闭环`,
  }
}

/**
 * 用迟到的有效记录结束本次缺项：
 *  - 迟到记录必须是「已确认」的有效底泥；
 *  - 同断面进行中的原补测单被替代（已替代），不再具备领取/办理资格；
 *  - 落盘一条缺项闭合记录，联测视图据此展示闭合结果与底泥编号。
 */
export function closeGapWithLateRecord(
  section: string,
  element: SectionElementKey | 'sediment' | string,
  sedimentRef: number | string,
  operator?: string,
): RetestActionResult {
  const sec = section.trim()
  const el: SectionElementKey = (element as SectionElementKey) || 'sediment'
  const sedimentRows = listRows('sediment')
  const sediment = sedimentRows.find(
    (r) => Number(r.id) === Number(sedimentRef) || sedimentNoOf(r) === String(sedimentRef) || String(r['登记编号']) === String(sedimentRef),
  )
  if (!sediment) return fail(`没有找到迟到的底泥记录 ${String(sedimentRef)}`)
  if (!recordMatchesSection(sediment['断面编号'], sec)) {
    return fail(`底泥记录 ${sedimentNoOf(sediment)} 不属于断面 ${sec}`)
  }
  if (!isEffectiveRecord(sediment)) {
    return fail(`迟到底泥记录 ${sedimentNoOf(sediment)} 尚未确认，未确认的记录不能结束缺项`)
  }

  const at = nowIso()
  const lateNo = sedimentNoOf(sediment)

  // 替代同断面同要素所有进行中的补测单
  const orders = listRetestOrders()
  let supersededCount = 0
  for (let i = 0; i < orders.length; i += 1) {
    const o = orders[i]
    if (
      recordMatchesSection(o['断面编号'], sec) &&
      String(o['要素'] ?? 'sediment') === el &&
      ACTIVE_ORDER_STATUSES.includes(String(o.status) as RetestStatus)
    ) {
      orders[i] = {
        ...o,
        status: '已替代',
        pending: false,
        闭环时间: at,
        结束方式: '迟到记录',
        替代底泥编号: lateNo,
        冲突决策: '采用迟到记录',
        备注: `${String(o['备注'] ?? '')}｜迟到有效记录 ${lateNo} 到达，采用该记录结束缺项，原补测单终止办理`.trim(),
      }
      supersededCount += 1
    }
  }
  persistOrders(orders)

  const closures = readClosureRows()
  const existingClosure = closures.find((c) => recordMatchesSection(c['断面编号'], sec) && String(c['要素'] ?? el) === el)
  const closure: EntryRow = {
    id: existingClosure ? Number(existingClosure.id) : nextId(closures),
    status: '已闭环',
    pending: false,
    abnormal: false,
    断面编号: sec,
    要素: el,
    要素名称: ELEMENT_LABELS[el],
    底泥编号: lateNo,
    底泥记录ID: Number(sediment.id),
    闭合方式: '迟到有效记录',
    操作人: operator?.trim() || '调度员',
    闭合时间: at,
    登记编号: `CLOSURE-${sec.replace(/[^A-Za-z0-9]/g, '')}-${String(existingClosure ? Number(existingClosure.id) : nextId(closures)).padStart(3, '0')}`,
    负责人: operator?.trim() || '调度员',
    生效版本: 'v1',
    附注: `采用迟到记录 ${lateNo} 结束断面缺项；替代补测单 ${supersededCount} 份`,
  }
  const nextClosures = existingClosure ? closures.map((c) => (Number(c.id) === Number(existingClosure.id) ? closure : c)) : [...closures, closure]
  persistClosures(nextClosures)

  return {
    ok: true,
    sedimentNo: lateNo,
    message: `已采用迟到有效底泥记录 ${lateNo} 结束断面 ${sec} 的${ELEMENT_LABELS[el]}缺项，${supersededCount} 份原补测单已终止`,
  }
}

/** 明确选择保留原补测单的可办资格（冲突时的另一条路径），记录决策但不改变流转资格。 */
export function keepRetestEligible(ref: number | string, operator?: string): RetestActionResult {
  const order = getRetestOrder(ref)
  if (!order) return fail(`没有找到补测单 ${String(ref)}`)
  if (String(order.status) !== '已下发') {
    return fail(`补测单 ${order['补测单号']} 当前状态「${String(order.status)}」，无需保留领取资格`)
  }
  const orders = listRetestOrders()
  const index = orders.findIndex((o) => Number(o.id) === Number(order.id))
  orders[index] = {
    ...orders[index],
    冲突决策: '保留补测',
    备注: `${String(orders[index]['备注'] ?? '')}｜冲突裁决：保留原补测单可办资格，由领取人实际核验后结束`.trim(),
    操作人: operator?.trim() || String(orders[index]['操作人'] ?? '调度员'),
  }
  persistOrders(orders)
  return { ok: true, order: orders[index], message: `已保留补测单 ${orders[index]['补测单号']} 的领取与核验资格` }
}

/**
 * 桥接：监测员在「底泥记录」模块用原生动作（记录底泥/提交确认）处理了
 * 带补测单号回写的底泥记录时，把状态同步回断面补测单与断面待办。
 * 返回需要展示给用户的提示。
 */
export function syncRetestFromSedimentRow(row: EntryRow): { changed: boolean; message: string; order?: EntryRow } {
  const orderNo = String(row['补测单号'] ?? '')
  if (!orderNo) return { changed: false, message: '' }
  const order = getRetestOrder(orderNo)
  if (!order) return { changed: false, message: '' }

  const orders = listRetestOrders()
  const index = orders.findIndex((o) => Number(o.id) === Number(order.id))
  if (index < 0) return { changed: false, message: '' }
  const at = nowIso()

  if (String(row.status) === '已确认') {
    if (String(orders[index].status) === '已闭环') {
      return { changed: false, message: '' }
    }
    const confirmedNo = sedimentNoOf(row)
    orders[index] = {
      ...orders[index],
      status: '已闭环',
      pending: false,
      底泥编号: String(orders[index]['底泥编号'] ?? confirmedNo),
      确认时间: at,
      闭环时间: at,
      结束方式: '补测核验',
    }
    persistOrders(orders)
    return {
      changed: true,
      order: orders[index],
      message: `底泥记录 ${confirmedNo} 已确认，补测单 ${orderNo} 已回写闭环，断面待办同步更新`,
    }
  }

  if (String(row.status) === '待确认' && String(orders[index].status) === '已领取') {
    orders[index] = {
      ...orders[index],
      status: '已提交',
      pending: true,
      底泥编号: sedimentNoOf(row),
      底泥记录ID: Number(row.id),
      提交时间: at,
    }
    persistOrders(orders)
    return { changed: true, order: orders[index], message: `底泥记录 ${sedimentNoOf(row)} 已提交待确认，补测单 ${orderNo} 进入确认环节` }
  }

  return { changed: false, message: '' }
}
