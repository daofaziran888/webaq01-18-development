<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
        <button
          v-if="hasCrossModules"
          class="btn"
          data-testid="toggle-cross"
          type="button"
          @click="showCrossPanel = !showCrossPanel"
        >
          {{ showCrossPanel ? '收起' : '展开' }}关联数据
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <!-- 查询条件放在关联面板之前：展开联测视图不会把「查询」按钮向下挤动 -->
    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <!-- 跨模块关联面板 / 断面综合监测联测视图 -->
    <div
      v-if="showCrossPanel && (props.moduleKey === 'flow' || crossModules.length > 0)"
      class="cross-panel"
      data-testid="cross-panel"
    >
      <SectionJointBoard
        v-if="props.moduleKey === 'flow'"
        :initial-section="flowSection"
        :refresh-tick="boardTick"
        embedded
        @changed="onJointBoardChanged"
      />
      <template v-else>
        <h4>跨模块关联数据</h4>
        <div v-for="mod in crossModules" :key="mod.moduleKey" class="cross-section">
          <h5>{{ mod.label }} ({{ mod.rows.length }} 条)</h5>
          <table v-if="mod.rows.length > 0" class="data-table compact">
            <thead>
              <tr>
                <th v-for="col in mod.columns" :key="col">{{ col }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(r, i) in mod.rows.slice(0, 5)" :key="i">
                <td v-for="col in mod.columns" :key="col">{{ r[col] ?? '—' }}</td>
              </tr>
            </tbody>
          </table>
          <p v-else class="cross-empty">暂无关联数据</p>
        </div>
      </template>
    </div>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runActionWithSideEffect(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="sideEffectNote" class="side-effect-note">{{ sideEffectNote }}</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import { allRows, listRows } from '@/data/local-store'
import SectionJointBoard from '@/components/SectionJointBoard.vue'

// 跨模块消费者
import { getWaterRecordsForStation, getAirRecordsForStation, getNoiseRecordsForStation, getPatrolPathsForStation, getAlertSummaryForStation, getDevicesForStation } from '@/domain/station'
import { submitWaterWithAlertCheck } from '@/domain/water'
import { checkNoiseAndAlert } from '@/domain/noise'
import { checkAirAndAlert } from '@/domain/air'
import { createAuditForLabReport } from '@/domain/lab'
import { checkCalibrationAndAlert, updateDeviceOnCalibration } from '@/domain/calibration'
import { buildSampleTrace, suggestCalibrationForSample } from '@/domain/transfer'
import { createHandoverTodoForOverdueDevice } from '@/domain/device'
import { createHandoverOnAlertConfirm } from '@/domain/alert'
import { createAuditOnMonthlyConfirm } from '@/domain/monthly'
import { handoverSummaryForPerson, generateHandoverPatrolReminder } from '@/domain/handover'
import { rejectAuditAndRevert } from '@/domain/audit'
import { planktonEcologicalIndicator } from '@/domain/plankton'
import { sedimentFlowJointTrend } from '@/domain/sediment'
import { syncRetestFromSedimentRow } from '@/domain/section-retest'

const props = defineProps<{ moduleKey: string }>()
const route = useRoute()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const sideEffectNote = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const showCrossPanel = ref(false)
// 流量页联测视图当前展开的断面；看板内部也可切换其它断面。
const flowSection = ref(String(route.query.section ?? ''))
const boardTick = ref(0)

// 跨模块关联
const hasCrossModules = computed(() => {
  return ['station', 'patrol', 'flow', 'transfer', 'handover'].includes(props.moduleKey)
})

const crossModules = ref<Array<{ moduleKey: string; label: string; columns: string[]; rows: EntryRow[] }>>([])

function buildCrossPanelData() {
  crossModules.value = []
  const data = allRows()

  if (props.moduleKey === 'station') {
    // 选取第一条已确认站点
    const confirmedStation = rows.value.find((r) => r.status === '已确认')
    if (confirmedStation) {
      const code = String(confirmedStation['站点编号'] || '')
      crossModules.value = [
        {
          moduleKey: 'water',
          label: '关联水质记录',
          columns: ['采样点位', '溶解氧值', '浊度读数', 'status'],
          rows: getWaterRecordsForStation(code),
        },
        {
          moduleKey: 'air',
          label: '关联气体分析',
          columns: ['监测点位', '二氧化硫', '氮氧化物', 'status'],
          rows: getAirRecordsForStation(code),
        },
        {
          moduleKey: 'noise',
          label: '关联噪声监测',
          columns: ['监测点位', '分贝读数', '监测时段', 'status'],
          rows: getNoiseRecordsForStation(code),
        },
        {
          moduleKey: 'patrol',
          label: '关联巡查路径',
          columns: ['起点编号', '终点编号', '路径长度', 'status'],
          rows: getPatrolPathsForStation(code),
        },
        {
          moduleKey: 'device',
          label: '关联监测设备',
          columns: ['设备编号', '校准日期', '下次维护', 'status'],
          rows: getDevicesForStation(code),
        },
      ]
      const alertSummary = getAlertSummaryForStation(code)
      if (alertSummary.total > 0) {
        crossModules.value.push({
          moduleKey: 'alert',
          label: `超标报警汇总 (共${alertSummary.total}条)`,
          columns: [],
          rows: [],
        })
      }
    }
  } else if (props.moduleKey === 'patrol') {
    const confirmedPatrol = rows.value.find((r) => r.status === '已确认')
    if (confirmedPatrol) {
      const start = String(confirmedPatrol['起点编号'] || '')
      const end = String(confirmedPatrol['终点编号'] || '')
      crossModules.value = [
        {
          moduleKey: 'water',
          label: '路径覆盖水质记录',
          columns: ['采样点位', '溶解氧值', '浊度读数', 'status'],
          rows: (data['water'] || []).filter((r) => {
            const pt = String(r['采样点位'] || '')
            return pt.includes(start) || pt.includes(end)
          }),
        },
      ]
    }
  } else if (props.moduleKey === 'flow') {
    // 联测视图由 SectionJointBoard 直接聚合真实的水质/底泥/补测数据；
    // 这里只确定默认展开的断面（路由 query > 筛选断面 > 首条已确认流量）。
    crossModules.value = []
    flowSection.value = pickFlowSection(rows.value)
  } else if (props.moduleKey === 'transfer') {
    const confirmedTransfer = rows.value.find((r) => r.status === '已确认')
    if (confirmedTransfer) {
      const sampleCode = String(confirmedTransfer['样品编号'] || '')
      const trace = buildSampleTrace(sampleCode)
      crossModules.value = [
        {
          moduleKey: 'trace',
          label: `样品 ${sampleCode} 追溯链路 (${trace.totalTransferSteps}步流转)`,
          columns: [],
          rows: [],
        },
      ]
    }
  } else if (props.moduleKey === 'handover') {
    const handover = rows.value[rows.value.length - 1]
    if (handover) {
      const person = String(handover['交班人员'] || '')
      const summary = handoverSummaryForPerson(person)
      crossModules.value = [
        {
          moduleKey: 'summary',
          label: `交班汇总：待处理 ${summary.totalPendingItems} 项`,
          columns: [],
          rows: [],
        },
      ]
    }
  }
}

/** 选择流量页联测视图默认展开的断面：路由 query > 断面筛选 > 首条已确认流量。 */
function pickFlowSection(list: EntryRow[]): string {
  const querySection = String(route.query.section ?? '').trim()
  if (querySection) return querySection
  const filterSection = String(filters.value['断面编号'] ?? '').trim()
  if (filterSection) {
    const hit = list.find((r) => String(r['断面编号'] ?? '').includes(filterSection))
    return hit ? String(hit['断面编号'] ?? '') : filterSection
  }
  const confirmed = list.find((r) => r.status === '已确认')
  const target = confirmed ?? list[0]
  return target ? String(target['断面编号'] ?? '') : ''
}

/** 联测看板内办理动作完成后，同步刷新工作台列表与看板数据。 */
function onJointBoardChanged() {
  boardTick.value += 1
  void reload()
}

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runActionWithSideEffect(action: string, row: EntryRow) {
  errorMessage.value = ''
  sideEffectNote.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)

    // 执行跨模块副作用
    const note = applyCrossModuleSideEffect(action, row)
    if (note) sideEffectNote.value = note

    await reload()
    if (showCrossPanel.value) buildCrossPanelData()
    boardTick.value += 1
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

function applyCrossModuleSideEffect(action: string, row: EntryRow): string {
  const notes: string[] = []

  // 水质记录提交确认 → 触发超标报警检查
  if (props.moduleKey === 'water' && action === '提交确认') {
    const { alert } = submitWaterWithAlertCheck(row)
    if (alert) notes.push(`自动生成超标报警 #${alert.id}`)
  }

  // 噪声监测提交确认 → 触发噪声报警
  if (props.moduleKey === 'noise' && action === '提交确认') {
    const alert = checkNoiseAndAlert(row)
    if (alert) notes.push(`噪声超标，已生成报警 #${alert.id}`)
  }

  // 气体分析提交确认 → 触发空气质控报警
  if (props.moduleKey === 'air' && action === '提交确认') {
    const alert = checkAirAndAlert(row)
    if (alert) notes.push(`气体超标，已生成报警 #${alert.id}`)
  }

  // 标样核查完成 → 核查结果异常报警 + 设备状态更新
  if (props.moduleKey === 'calibration' && action === '完成核查') {
    const alert = checkCalibrationAndAlert(row)
    if (alert) notes.push(`核查异常，已生成报警 #${alert.id}`)
    const { message } = updateDeviceOnCalibration(row)
    notes.push(message)
  }

  // 分析报告生成 → 触发审核
  if (props.moduleKey === 'lab' && action === '生成报告') {
    const audit = createAuditForLabReport(row)
    if (audit) notes.push(`已生成审核任务 #${audit.id}`)
  }

  // 监测月报提交 → 触发审核
  if (props.moduleKey === 'monthly' && action === '提交月报') {
    const audit = createAuditOnMonthlyConfirm(row)
    if (audit) notes.push(`已生成审核任务 #${audit.id}`)
  }

  // 超标报警确认 → 生成班次交班
  if (props.moduleKey === 'alert' && action === '发出报警') {
    const todo = createHandoverOnAlertConfirm(row)
    if (todo) notes.push(`已生成交班待办 #${todo.id}`)
  }

  // 样品流转确认 → 生成标样核查建议
  if (props.moduleKey === 'transfer' && action === '提交确认') {
    const sampleCode = String(row['样品编号'] || '')
    const cal = suggestCalibrationForSample(sampleCode)
    if (cal) notes.push(`建议标样核查 #${cal.id}`)
  }

  // 设备确认 → 检测过期生成交班
  if (props.moduleKey === 'device' && action === '提交确认') {
    createHandoverTodoForOverdueDevice(row)
    const overdue = new Date(String(row['下次维护'] || '')).getTime() < Date.now()
    if (overdue) notes.push(`设备已过期，自动生成交班待办`)
  }

  // 审核不通过 → 撤回关联记录
  if (props.moduleKey === 'audit' && action === '提交审核') {
    const { revertCount } = rejectAuditAndRevert(row)
    if (revertCount > 0) notes.push(`审核不通过，已撤回 ${revertCount} 条关联记录`)
  }

  // 班次交班确认 → 生成巡检提醒
  if (props.moduleKey === 'handover' && action === '确认交班') {
    const { message } = generateHandoverPatrolReminder(row)
    notes.push(message)
  }

  // 底泥记录原生动作（记录底泥 / 提交确认）→ 回写对应断面补测单与断面待办
  if (props.moduleKey === 'sediment' && (action === '记录底泥' || action === '提交确认')) {
    const freshRow = listRows('sediment').find((r) => Number(r.id) === Number(row.id))
    if (freshRow) {
      const sync = syncRetestFromSedimentRow(freshRow)
      if (sync.message) notes.push(sync.message)
    }
  }

  return notes.join('；')
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    if (showCrossPanel.value) buildCrossPanelData()
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

watch(showCrossPanel, (val) => {
  if (val) buildCrossPanelData()
})

onMounted(reload)
</script>