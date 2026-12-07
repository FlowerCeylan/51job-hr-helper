# AGENT.md — 前程无忧 HR 筛人助手 (51job-hr-helper)

## 1. 项目定位与当前状态
本项目是一个面向前程无忧企业版（`ehire.51job.com`）的 Chrome / Edge 浏览器扩展（Manifest V3），用于在“人才搜索”列表页进行无损关键词高亮、匹配度自动打分、跨页去重采集及 CSV 导出。
- **当前版本**：Alpha 0.4
- **核心原则**：零构建依赖、纯前端 DOM 交互、数据完全本地化、严守账号风控底线。

## 2. 技术栈与目录结构
严禁擅自引入 Webpack、Vite、React 或 TypeScript 等需要编译打包的工具链（除非用户明确要求重构）。保持原生零构建架构，修改后在浏览器刷新扩展即可直接生效：

## 3. 前程无忧页面 DOM 与 Vue 避坑指南（CRITICAL）
修改 content.js 时必须严格遵守以下经过实战验证的约束：

禁止依赖 Vue Scoped Hash：绝对不要使用 data-v-xxxxxxxx 作为 CSS 选择器，前程无忧发版时会改变哈希值。

严禁使用 innerHTML 替换高亮：原页面为 Vue 应用，直接重写 innerHTML 会销毁 Vue 绑定的点击事件（导致点击姓名打不开简历详情）。高亮逻辑必须继续使用 TreeWalker 遍历纯文本节点（NodeFilter.SHOW_TEXT）并包裹 <mark> 标签。

翻页监听必须兼容 Vue DOM 原地复用：前程无忧翻页时常原地复用 .info_content 节点并异步替换文本，单纯依赖 MutationObserver 的 childList 会漏抓。必须保留“页面指纹签名巡检 + chrome.storage.onChanged 响应式同步”的通信链路。

已知 DOM 特殊结构：

卡片核心容器：.info_content

工作经历占位干扰：li.work 中存在 display: none 且包含 .empty（暂未填写工作经历）的隐藏节点，解析时必须过滤。

嵌套岗位名：.work_content 下可能存在双层 .job_name 嵌套及 • 分隔符，优先取内层元素的 title 属性。

去重指纹规则：严禁仅用姓名或列表索引做主键，必须基于 姓名 + 关键字段哈希 生成 uid，防止同名候选人覆盖或翻页误去重。

## 4. 账号安全与合规红线（ABSOLUTE RULES）
本项目运行于企业正式招聘账号，任何新功能都必须满足：

禁止并发接口爬虫：不得逆向或高频并发请求前程无忧后端 API，所有数据读取均限于当前可视 DOM。

拟人化操作节流：若开发自动翻页、批量打招呼等交互功能，每次点击之间必须加入随机正态/均匀延迟（建议 3~8 秒），并提供醒目的一键急停（Stop）按钮与单日上限保护。

本地优先：候选人数据默认仅存于 chrome.storage.local，导出 CSV 必须保留 UTF-8 BOM（\uFEFF）以确保 Excel 和飞书多维表格打开不乱码。

## 5. 代码修改与协作规范
每次改动前，先确认是否需要同步更新 manifest.json 的 version 和 permissions。

保持 UI 风格清爽克制（延续当前的 Slate/Blue/Emerald 配色体系），避免侧边栏内容溢出或出现横向滚动条。

完成每个功能迭代后，在回复中简要列出修改的文件、核心逻辑变更及浏览器端验证步骤。

```text
51job-hr-helper/
├── manifest.json     # Manifest V3 配置，仅匹配 *://*[.51job.com/](https://.51job.com/)*
├── background.js     # Service Worker，控制点击图标呼出 SidePanel
├── content.js        # 注入脚本：DOM 解析、无损高亮、1.2s 翻页签名巡检、写入 storage
├── sidepanel.html    # 侧边栏工作台 UI 与样式
├── sidepanel.js      # 侧边栏逻辑：监听 storage.onChanged 渲染、过滤排序、导出 CSV
├── AGENT.md          # 本文件（AI 代理开发规范）
└── REQUIREMENTS.md   # 功能需求与迭代路线图