<template>
  <div class="retest-board" data-testid="section-joint-board">
    <div class="board-head">
      <div class="board-head-text">
        <h3 class="board-title">断面综合监测 · 联测视图</h3>
        <p class="board-sub">
          按断面分开呈现<strong>有效实测</strong>、<strong>缺项</strong>与<strong>待补测负责人</strong>，已领办信息按断面列出；
          底泥补测结果回写断面待办，可从原断面继续办理。
        </p>
      </div>
      <div class="board-head-actions">
        <button class="btn" type="button" data-testid="board-refresh" @click="reload">刷新视图</button>
        <RouterLink
          v-if="embedded && current"
          class="btn primary"
          :to="`/section-retest?section=${encodeURIComponent(current.section)}`"
          data-testid="goto-retest-workbench"
        >
          进入断面补测办理
        </RouterLink>
      </div>
    </div>

    <div v-if="data && data.sections.length > 1" class="section-tabs" role="tablist" aria-label="断面切换">
      <button
        v-for="s in data.sections"
        :key="s.section"
        type="button"
        class="section-tab"
        :class="{ active: s.section === activeCode }"
        :data-testid="`section-tab-${s.section}`"
        :data-section="s.section"
        role="tab"
        :aria-selected="s.section === activeCode"
        @click="selectSection(s.section)"
      >
        {{ s.section }}
        <span v-if="s.openGapCount > 0" class="tab-badge" :data-testid="`section-gap-badge-${s.section}`">{{ s.openGapCount }}</span>
      </button>
    </div>

    <div v-if="notice" class="board-notice" :class="`notice-${notice.kind}`" role="status" data-testid="board-notice">
      {{ notice.text }}
    </div>

    <template v-if="current">
      <div class="section-head" :data-testid="`section-head-${current.section}`">
        <h4 class="section-title">断面 {{ current.section }}</h4>
        <div class="gap-result-pills">
          <span
            v-for="g in current.gaps"
            :key="g.element"
            class="gap-result-pill"
            :class="`gap-${g.status}`"
            :data-testid="`gap-result-${current.section}-${g.element}`"
            :data-status="g.status"
          >
            {{ g.label }}缺项结果：{{ g.closed ? `已闭合（${g.closingNo}）` : gapStatusLabel(g.status) }}
          </span>
        </div>
      </div>

      <!-- ① 有效实测 -->
      <section class="board-block" data-testid="block-valid" aria-labelledby="block-valid-title">
        <header class="block-head">
          <h5 id="block-valid-title">有效实测</h5>
          <span class="block-count" data-testid="valid-count">{{ current.effectiveMeasurements.length }} 条已确认记录</span>
        </header>
        <div v-if="current.effectiveMeasurements.length > 0" class="table-scroll board-table-scroll">
          <table class="data-table compact board-table">
            <thead>
              <tr>
                <th>要素</th>
                <th>断面 / 点位</th>
                <th>实测编号</th>
                <th>关键读数</th>
                <th>负责人</th>
                <th>状态</th>
                <th>来源标记</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="m in current.effectiveMeasurements"
                :key="`${m.element}-${m.row.id}`"
                :data-testid="`valid-row-${m.element}-${m.row.id}`"
              >
                <td>{{ m.label }}</td>
                <td>{{ m.row[elementField(m.element)] ?? '—' }}</td>
                <td class="mono strong">{{ recordNo(m.element, m.row) }}</td>
                <td>{{ reading(m.element, m.row) }}</td>
                <td>{{ m.row['负责人'] ?? '—' }}</td>
                <td><span class="status-pill status-confirmed">{{ m.row.status }}</span></td>
                <td>
                  <span v-if="String(m.row['来源'] ?? '') === '断面补测'" class="tag tag-retest">补测回写</span>
                  <span v-else-if="lateIdSet.has(Number(m.row.id))" class="tag tag-late" data-testid="late-tag">迟到记录</span>
                  <span v-else class="tag tag-normal">登记</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="board-empty" data-testid="valid-empty">该断面暂无「已确认」的有效实测记录（草稿 / 待确认均不计入）</p>
      </section>

      <!-- ② 缺项 -->
      <section class="board-block" data-testid="block-gaps" aria-labelledby="block-gaps-title">
        <header class="block-head">
          <h5 id="block-gaps-title">缺项</h5>
          <span class="block-count" data-testid="gap-open-count">{{ current.openGapCount }} 项未闭合</span>
        </header>
        <div class="gap-cards">
          <article
            v-for="g in current.gaps"
            :key="g.element"
            class="gap-card"
            :class="`gap-card-${g.status}`"
            :data-testid="`gap-${current.section}-${g.element}`"
            :data-status="g.status"
          >
            <div class="gap-card-head">
              <span class="gap-name">{{ g.label }}缺项</span>
              <span class="gap-status-badge" :class="`gap-${g.status}`" data-testid="gap-status-badge">{{ gapStatusLabel(g.status) }}</span>
            </div>
            <p class="gap-message" :data-testid="`gap-message-${current.section}-${g.element}`">{{ g.message }}</p>

            <!-- 冲突路径 A：用迟到的有效记录结束缺项（记录必须已确认） -->
            <div v-if="g.actions.adoptLate && g.lateRecords.length > 0" class="gap-actions adopt-actions">
              <p class="action-hint">两份底泥来源冲突，可选择迟到记录直接结束本次缺项：</p>
              <button
                v-for="late in g.lateRecords"
                :key="late.id"
                type="button"
                class="btn primary small"
                :data-testid="`adopt-late-${late.id}`"
                @click="onAdoptLate(g, late)"
              >
                用迟到记录 {{ sedimentNoOf(late) }} 结束缺项
              </button>
            </div>

            <!-- 冲突路径 B：保留原补测资格 -->
            <div v-if="g.actions.keepRetest && g.order" class="gap-actions">
              <button
                type="button"
                class="btn"
                :data-testid="`keep-retest-${g.order.id}`"
                @click="onKeep(g.order)"
              >
                保留原补测资格，由领取人实际核验后再结束
              </button>
            </div>

            <!-- 真缺项：从缺项直接下发补测 -->
            <div v-if="g.actions.dispatch" class="gap-actions">
              <button
                v-if="!dispatchState(g).open"
                type="button"
                class="btn primary"
                :data-testid="`dispatch-${current.section}-${g.element}`"
                @click="openDispatch(g)"
              >
                下发{{ g.label }}补测
              </button>
              <form v-else class="inline-form dispatch-form" @submit.prevent="onDispatch(g)">
                <label class="inline-field">
                  <span>待补测负责人</span>
                  <input
                    v-model="dispatchState(g).assignee"
                    :data-testid="`dispatch-assignee-${current.section}-${g.element}`"
                    placeholder="如：底泥补测组（可留空，下发后待领取）"
                  />
                </label>
                <label class="inline-field">
                  <span>补测说明</span>
                  <input v-model="dispatchState(g).note" placeholder="实地补测要求（可选）" />
                </label>
                <div class="inline-buttons">
                  <button type="submit" class="btn primary" :data-testid="`confirm-dispatch-${current.section}-${g.element}`">确认下发</button>
                  <button type="button" class="btn ghost" @click="closeDispatch(g)">取消</button>
                </div>
              </form>
            </div>

            <!-- 进行中的原单：引导到下方待补测负责人队列办理 -->
            <div v-if="g.order && !g.closed && (g.status === 'open-order' || g.status === 'conflict' || g.status === 'submitted-pending')" class="gap-actions">
              <button
                type="button"
                class="btn linklike"
                :data-testid="`goto-order-${g.order.id}`"
                @click="scrollToOrder(g.order.id)"
              >
                到补测单 {{ g.order['补测单号'] }} 办理（{{ orderStatusLabel(String(g.order.status)) }}）→
              </button>
            </div>

            <!-- 已闭合缺项的原单摘要 -->
            <div v-if="g.closed && g.order" class="closed-order-summary" :data-testid="`closed-order-${g.order.id}`">
              <span class="tag" :class="g.status === 'closed-late' ? 'tag-late' : 'tag-retest'">
                {{ g.status === 'closed-late' ? '迟到记录闭合' : '补测核验闭合' }}
              </span>
              <span>原补测单：<strong class="mono">{{ g.order['补测单号'] }}</strong></span>
              <span v-if="g.closingNo">实际底泥编号：<strong class="mono" data-testid="gap-closing-no">{{ g.closingNo }}</strong></span>
            </div>
          </article>
        </div>
      </section>

      <!-- ③ 待补测负责人（已下发、尚未领取的真实原单队列） -->
      <section class="board-block" data-testid="block-pending-owners" aria-labelledby="block-pending-title">
        <header class="block-head">
          <h5 id="block-pending-title">待补测负责人</h5>
          <span class="block-count" data-testid="pending-count">{{ pendingOrders.length }} 单已下发待领取</span>
        </header>
        <div v-if="pendingOrders.length > 0" class="order-list">
          <article
            v-for="order in pendingOrders"
            :key="order.id"
            :id="`retest-order-${order.id}`"
            class="order-card order-card-claimable"
            :data-testid="`order-${order.id}`"
            :data-order-no="String(order['补测单号'] ?? '')"
            :data-status="String(order.status)"
          >
            <div class="order-card-head">
              <div class="order-title">
                <span class="order-no mono" data-testid="order-no">{{ order['补测单号'] }}</span>
                <span class="tag">{{ order['要素名称'] || '底泥' }}补测</span>
                <span class="order-status-badge status-dispatched">{{ orderStatusLabel(String(order.status)) }}</span>
              </div>
              <span class="order-section">断面 {{ order['断面编号'] }}</span>
            </div>
            <dl class="order-meta">
              <div><dt>待补测负责人</dt><dd data-testid="order-assignee">{{ String(order['负责人'] ?? '').trim() || '未指定（待领取人认领）' }}</dd></div>
              <div><dt>下发时间</dt><dd>{{ formatTime(String(order['下发时间'] ?? '')) }}</dd></div>
              <div><dt>补测说明</dt><dd>{{ order['备注'] ?? '—' }}</dd></div>
            </dl>
            <div class="order-actions">
              <label class="inline-field claim-field">
                <span>领取人（实际核验人）</span>
                <input
                  :value="claimName(order)"
                  :data-testid="`claimant-${order.id}`"
                  placeholder="填写监测员姓名"
                  @input="claimNames[String(order.id)] = ($event.target as HTMLInputElement).value"
                />
              </label>
              <button
                type="button"
                class="btn primary"
                :data-testid="`claim-${order.id}`"
                @click="onClaim(order)"
              >
                领取补测
              </button>
            </div>
          </article>
        </div>
        <p v-else class="board-empty" data-testid="pending-empty">当前没有「已下发但无人领取」的补测单</p>
      </section>

      <!-- ④ 已领办信息（按断面列出） -->
      <section class="board-block" data-testid="block-claimed" aria-labelledby="block-claimed-title">
        <header class="block-head">
          <h5 id="block-claimed-title">已领办信息（按断面）</h5>
          <span class="block-count" data-testid="claimed-count">{{ claimedOrders.length }} 单已领办</span>
        </header>
        <div v-if="claimedOrders.length > 0" class="claimed-group" :data-testid="`claimed-section-${current.section}`">
          <h6 class="claimed-section-title">断面 {{ current.section }} · 已领办 {{ claimedOrders.length }} 单</h6>
          <div class="order-list">
            <article
              v-for="order in claimedOrders"
              :key="order.id"
              class="order-card"
              :class="`order-card-${String(order.status)}`"
              :data-testid="`order-${order.id}`"
              :data-order-no="String(order['补测单号'] ?? '')"
              :data-status="String(order.status)"
            >
              <div class="order-card-head">
                <div class="order-title">
                  <span class="order-no mono" data-testid="order-no">{{ order['补测单号'] }}</span>
                  <span class="tag">{{ order['要素名称'] || '底泥' }}补测</span>
                  <span class="order-status-badge" :class="orderStatusClass(String(order.status))">{{ orderStatusLabel(String(order.status)) }}</span>
                </div>
                <span class="order-section">断面 {{ order['断面编号'] }}</span>
              </div>
              <dl class="order-meta">
                <div><dt>领取人 / 负责人</dt><dd data-testid="claimed-owner">{{ String(order['领取人'] ?? '') || String(order['负责人'] ?? '—') }}</dd></div>
                <div><dt>领取时间</dt><dd>{{ formatTime(String(order['领取时间'] ?? '')) }}</dd></div>
                <div><dt>实际提交底泥编号</dt><dd class="mono strong" :data-testid="`sediment-no-${order.id}`">{{ String(order['底泥编号'] ?? '') || '尚未提交' }}</dd></div>
                <div v-if="String(order['冲突决策'] ?? '')"><dt>冲突裁决</dt><dd>{{ order['冲突决策'] }}</dd></div>
              </dl>

              <!-- 已领取：填写实地核验结果并提交（幂等） -->
              <form
                v-if="String(order.status) === '已领取'"
                class="inline-form result-form"
                @submit.prevent="onSubmit(order)"
              >
                <label class="inline-field"><span>泥层厚度 (cm)</span>
                  <input v-model="resultState(order).thickness" :data-testid="`result-thickness-${order.id}`" inputmode="decimal" />
                </label>
                <label class="inline-field"><span>有机质值</span>
                  <input v-model="resultState(order).organic" :data-testid="`result-organic-${order.id}`" inputmode="decimal" />
                </label>
                <label class="inline-field"><span>核验人</span>
                  <input v-model="resultState(order).person" :data-testid="`result-person-${order.id}`" />
                </label>
                <div class="inline-buttons">
                  <button type="submit" class="btn primary" :data-testid="`submit-result-${order.id}`">提交核验结果</button>
                </div>
                <p class="form-hint">提交后生成一条「待确认」底泥记录；重复提交同一补测单只保留一份有效结果。</p>
              </form>

              <!-- 已提交待确认：确认后才结束缺项 -->
              <div v-else-if="String(order.status) === '已提交'" class="order-actions">
                <span class="action-hint">底泥记录 {{ String(order['底泥编号']) }} 尚为「待确认」，未确认不能结束缺项。</span>
                <button type="button" class="btn primary" :data-testid="`confirm-result-${order.id}`" @click="onConfirm(order)">
                  确认底泥结果并结束缺项
                </button>
              </div>

              <!-- 已闭环：结果回写完成 -->
              <div v-else-if="String(order.status) === '已闭环'" class="order-done" data-testid="order-closed">
                <span class="tag tag-retest">已回写断面待办</span>
                <span>底泥编号 <strong class="mono">{{ String(order['底泥编号']) }}</strong>，确认时间 {{ formatTime(String(order['确认时间'] ?? '')) }}</span>
              </div>

              <!-- 已替代：被迟到记录结束 -->
              <div v-else-if="String(order.status) === '已替代'" class="order-done">
                <span class="tag tag-late">已被迟到记录替代</span>
                <span>替代底泥编号 <strong class="mono">{{ String(order['替代底泥编号'] ?? '') }}</strong></span>
              </div>
            </article>
          </div>
        </div>
        <p v-else class="board-empty" data-testid="claimed-empty">暂无已领办的补测信息：下发的补测单被领取后会按断面列在这里</p>
      </section>
    </template>

    <p v-else class="board-empty" data-testid="board-empty">暂无可展示的断面监测数据，请先在「流量测定」中确认断面流量。</p>

    <!-- 全部断面已领办总览：不随断面切换，按断面一次性列出 -->
    <section v-if="data && allClaimedRows.length > 0" class="board-block board-all-claimed" data-testid="block-all-claimed">
      <header class="block-head">
        <h5>全部断面已领办总览（按断面）</h5>
        <span class="block-count" data-testid="all-claimed-count">{{ allClaimedRows.length }} 单已领办</span>
      </header>
      <div class="table-scroll board-table-scroll">
        <table class="data-table compact board-table">
          <thead>
            <tr>
              <th>断面</th>
              <th>补测单号（真实原单）</th>
              <th>要素</th>
              <th>领取人</th>
              <th>当前状态</th>
              <th>实际提交底泥编号</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="item in allClaimedRows"
              :key="item.order.id"
              :data-testid="`all-claimed-row-${item.order.id}`"
            >
              <td class="strong">{{ item.section }}</td>
              <td class="mono">{{ item.order['补测单号'] }}</td>
              <td>{{ item.order['要素名称'] || '底泥' }}</td>
              <td>{{ String(item.order['领取人'] ?? '') || String(item.order['负责人'] ?? '—') }}</td>
              <td>{{ orderStatusLabel(String(item.order.status)) }}</td>
              <td class="mono strong">{{ String(item.order['底泥编号'] ?? '') || '尚未提交' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import {
  buildRetestBoard,
  claimRetestOrder,
  closeGapWithLateRecord,
  confirmRetestResult,
  dispatchRetest,
  keepRetestEligible,
  isLateArrivalRow,
  sedimentNoOf,
  submitRetestResult,
  ELEMENT_SECTION_FIELD,
  type GapState,
  type RetestActionResult,
  type SectionBoard,
} from '@/domain/section-retest'
import type { EntryRow } from '@/data/types'

const props = withDefaults(
  defineProps<{
    initialSection?: string
    embedded?: boolean
    refreshTick?: number
  }>(),
  { initialSection: '', embedded: false, refreshTick: 0 },
)

const emit = defineEmits<{ (e: 'changed'): void }>()

const route = useRoute()

const data = ref<ReturnType<typeof buildRetestBoard> | null>(null)
const activeCode = ref<string>(props.initialSection || String(route.query.section ?? '') || '')
const notice = ref<{ kind: 'ok' | 'error'; text: string } | null>(null)

interface DispatchFormState {
  open: boolean
  assignee: string
  note: string
}
interface ResultFormState {
  thickness: string
  organic: string
  person: string
}

const dispatchForms = reactive<Record<string, DispatchFormState>>({})
const claimNames = reactive<Record<string, string>>({})
const resultForms = reactive<Record<string, ResultFormState>>({})

function reload(): void {
  data.value = buildRetestBoard()
  const codes = data.value.sections.map((s) => s.section)
  // 优先保留用户当前切换的断面；仅在首次加载 / 当前断面已不存在时回退到入口指定断面。
  if (activeCode.value && codes.includes(activeCode.value)) {
    return
  }
  const preferred = props.initialSection || String(route.query.section ?? '') || ''
  if (preferred && codes.includes(preferred)) {
    activeCode.value = preferred
  } else {
    activeCode.value = codes[0] ?? ''
  }
}

const current = computed<SectionBoard | null>(
  () => data.value?.sections.find((s) => s.section === activeCode.value) ?? data.value?.sections[0] ?? null,
)

const pendingOrders = computed<EntryRow[]>(() =>
  current.value ? current.value.orders.filter((o) => String(o.status) === '已下发') : [],
)
const claimedOrders = computed<EntryRow[]>(() =>
  current.value ? current.value.orders.filter((o) => String(o['领取人'] ?? '').trim() !== '') : [],
)
const allClaimedRows = computed<Array<{ section: string; order: EntryRow }>>(() => {
  if (!data.value) return []
  return data.value.sections.flatMap((sectionBoard) =>
    sectionBoard.orders
      .filter((o) => String(o['领取人'] ?? '').trim() !== '')
      .map((order) => ({ section: sectionBoard.section, order })),
  )
})
const lateIdSet = computed<Set<number>>(() => {
  const ids = new Set<number>()
  for (const row of current.value?.sediment.effectiveRows ?? []) {
    if (isLateArrivalRow(row)) ids.add(Number(row.id))
  }
  // 冲突 / 采用迟到记录闭合时，缺口分析点名的未关联有效记录也按迟到来源标记
  const sedimentGap = current.value?.gaps.find((g) => g.element === 'sediment')
  if (sedimentGap && (sedimentGap.status === 'conflict' || sedimentGap.status === 'closed-late')) {
    for (const late of sedimentGap.lateRecords) ids.add(Number(late.id))
  }
  return ids
})

function selectSection(code: string): void {
  activeCode.value = code
  notice.value = null
}

watch(
  () => props.initialSection,
  (value) => {
    if (value) {
      activeCode.value = value
      reload()
    }
  },
)
watch(
  () => props.refreshTick,
  () => reload(),
)

reload()

// ---------------------------------------------------------------------------
// 展示辅助
// ---------------------------------------------------------------------------

function elementField(element: keyof typeof ELEMENT_SECTION_FIELD): string {
  return ELEMENT_SECTION_FIELD[element]
}

function recordNo(element: string, row: EntryRow): string {
  if (element === 'sediment') return sedimentNoOf(row)
  return String(row['登记编号'] ?? row.id)
}

function reading(element: string, row: EntryRow): string {
  if (element === 'flow') {
    return `流速 ${row['流速读数'] ?? '—'} · 面积 ${row['过流面积'] ?? '—'}`
  }
  if (element === 'water') {
    return `溶解氧 ${row['溶解氧值'] ?? '—'} · 浊度 ${row['浊度读数'] ?? '—'}`
  }
  return `泥厚 ${row['泥层厚度'] ?? '—'}cm · 有机质 ${row['有机质值'] ?? '—'}`
}

function gapStatusLabel(status: GapState['status']): string {
  const map: Record<GapState['status'], string> = {
    missing: '缺项待补测',
    'open-order': '补测办理中',
    'submitted-pending': '结果待确认',
    conflict: '来源冲突待裁决',
    covered: '已有有效实测',
    'closed-late': '迟到记录已闭合',
    'closed-retest': '补测核验已闭合',
  }
  return map[status]
}

function orderStatusLabel(status: string): string {
  const map: Record<string, string> = {
    已下发: '已下发 · 待领取',
    已领取: '已领办 · 待提交结果',
    已提交: '已提交 · 待确认',
    已闭环: '已闭环',
    已替代: '已被迟到记录替代',
    已取消: '已取消',
    草稿: '草稿',
    待确认: '待确认',
    已确认: '已确认',
    已撤回: '已撤回',
  }
  return map[status] ?? status
}

function orderStatusClass(status: string): string {
  if (status === '已闭环' || status === '已确认') return 'status-closed'
  if (status === '已替代' || status === '已取消' || status === '已撤回') return 'status-superseded'
  if (status === '已提交' || status === '待确认') return 'status-pending-confirm'
  if (status === '已领取') return 'status-claimed'
  return 'status-dispatched'
}

function formatTime(iso: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function dispatchKey(g: GapState): string {
  return `${current.value?.section ?? ''}:${g.element}`
}

function dispatchState(g: GapState): DispatchFormState {
  const key = dispatchKey(g)
  if (!dispatchForms[key]) dispatchForms[key] = { open: false, assignee: '', note: '' }
  return dispatchForms[key]
}

function openDispatch(g: GapState): void {
  dispatchState(g).open = true
  notice.value = null
}

function closeDispatch(g: GapState): void {
  dispatchState(g).open = false
}

function claimName(order: EntryRow): string {
  const key = String(order.id)
  if (claimNames[key] === undefined) claimNames[key] = String(order['领取人'] ?? '监测员')
  return claimNames[key]
}

function resultState(order: EntryRow): ResultFormState {
  const key = String(order.id)
  if (!resultForms[key]) {
    resultForms[key] = {
      thickness: String(order['厚度'] ?? '26'),
      organic: String(order['有机质'] ?? '2.4'),
      person: String(order['领取人'] ?? ''),
    }
  }
  return resultForms[key]
}

function scrollToOrder(id: number): void {
  const el = document.querySelector<HTMLElement>(`[data-testid="order-${id}"]`)
  el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

// ---------------------------------------------------------------------------
// 动作处理：统一走领域资格校验，失败只提示、不改视图状态
// ---------------------------------------------------------------------------

function applyResult(result: RetestActionResult, successText?: string): boolean {
  if (result.ok) {
    notice.value = { kind: 'ok', text: successText ?? result.message }
    reload()
    emit('changed')
    return true
  }
  notice.value = { kind: 'error', text: result.message }
  return false
}

function onDispatch(g: GapState): void {
  if (!current.value) return
  const form = dispatchState(g)
  const result = dispatchRetest({
    section: current.value.section,
    element: g.element,
    assignee: form.assignee,
    note: form.note,
  })
  if (applyResult(result)) {
    form.open = false
    form.assignee = ''
    form.note = ''
  }
}

function onClaim(order: EntryRow): void {
  const result = claimRetestOrder(order.id, claimName(order))
  applyResult(result)
}

function onSubmit(order: EntryRow): void {
  const form = resultState(order)
  const result = submitRetestResult(order.id, {
    thickness: form.thickness,
    organic: form.organic,
    person: form.person,
  })
  applyResult(result)
}

function onConfirm(order: EntryRow): void {
  const result = confirmRetestResult(order.id, resultState(order).person || claimName(order))
  applyResult(result)
}

function onAdoptLate(g: GapState, late: EntryRow): void {
  if (!current.value) return
  const result = closeGapWithLateRecord(current.value.section, g.element, late.id)
  applyResult(result)
}

function onKeep(order: EntryRow): void {
  const result = keepRetestEligible(order.id)
  applyResult(result)
}

defineExpose({ reload })
</script>
