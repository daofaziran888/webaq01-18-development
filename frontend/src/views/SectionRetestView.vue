<template>
  <section class="page retest-page" data-module="section-retest" data-testid="section-retest-page">
    <header class="page-head">
      <div>
        <h2>断面补测办理</h2>
        <p class="page-desc">
          流量测定确认断面后，在这里从缺项直接发起补测：分开展示有效实测、缺项与待补测负责人，
          按断面列出已领办信息；底泥补测结果回写断面待办，监测员可从原断面继续办理。
        </p>
      </div>
      <div class="page-actions">
        <RouterLink class="btn" to="/flow" data-testid="back-to-flow">返回流量测定</RouterLink>
      </div>
    </header>

    <div class="stat-row retest-stats" data-testid="retest-stats">
      <article class="stat-card">
        <span class="stat-label">监测断面</span>
        <strong class="stat-value" data-testid="stat-sections">{{ stats.sectionCount }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">未闭合缺项</span>
        <strong class="stat-value" data-testid="stat-open-gaps">{{ stats.openGapCount }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">待领取补测</span>
        <strong class="stat-value" data-testid="stat-pending-claim">{{ stats.pendingClaimCount }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">已领办 / 已闭环</span>
        <strong class="stat-value" data-testid="stat-claimed">{{ stats.claimedCount }} / {{ stats.closedCount }}</strong>
      </article>
    </div>

    <SectionJointBoard :initial-section="querySection" embedded @changed="refreshStats" />
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'

import SectionJointBoard from '@/components/SectionJointBoard.vue'
import { buildRetestBoard } from '@/domain/section-retest'

const route = useRoute()
const querySection = computed(() =>
  String(route.query.section ?? route.params.section ?? ''),
)

// 顶部统计随看板内办理动作实时刷新。
const stats = ref(buildRetestBoard().stats)
function refreshStats(): void {
  stats.value = buildRetestBoard().stats
}
</script>
