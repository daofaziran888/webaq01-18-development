<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">环境监测记录</h1>
      <nav class="nav-list">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item">
          {{ item.label }}
        </RouterLink>
      </nav>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">登记流域监测点位与水质分析数据，管理样品流转与超标报警，生成监测月报。</span>
      </header>
      <RouterView :key="$route.path" />
    </main>
  </div>
</template>

<script setup lang="ts">
const navItems = [{ label: "运营概览", path: "/" }, { label: "监测站点", path: "/station" }, { label: "水质记录", path: "/water" }, { label: "噪声监测", path: "/noise" }, { label: "气体分析", path: "/air" }, { label: "土壤检测", path: "/soil" }, { label: "巡查路径", path: "/patrol" }, { label: "监测设备", path: "/device" }, { label: "分析报告", path: "/lab" }, { label: "现场照片", path: "/photo" }, { label: "流量测定", path: "/flow" }, { label: "浮游生物", path: "/plankton" }, { label: "底泥记录", path: "/sediment" }, { label: "断面补测办理", path: "/section-retest" }, { label: "超标报警", path: "/alert" }, { label: "样品流转", path: "/transfer" }, { label: "标样核查", path: "/calibration" }, { label: "监测月报", path: "/monthly" }, { label: "班次交班", path: "/handover" }, { label: "数据审核", path: "/audit" }]
</script>
