# PersonalWorkspace 前端 MVP 交付报告

日期：2026-12-15　范围：`src/`、`index.html`、`package.json`、`package-lock.json`、`vite.config.ts`、`tsconfig.json`、`vitest.config.ts`、`.eslintrc.cjs`、`public/`
说明：未创建或修改 `src-tauri/` 下任何文件；未修改 `docs/` 下任何文件。后端在任务期间新增了 `src-tauri/` 与 `docs/后端接口契约.md` 等文件，前端只读参考，并据此重写了 `src/api/tauriClient.ts` 适配层。

> **本轮补充（第 5 节）**：按协调者「接口改按 docs/后端接口契约.md 适配」要求，进一步逐项核对 90 个后端命令/DTO/错误码/事件，修正适配层与 mockClient 语义，并产出命令映射表、缺口清单与真实连接验证结果（见第 5 节）。

> **最新补充（第 6 节）**：界面验收评审第 1 轮（R1–R11）修复记录、改动文件、最终 lint/build/test 输出尾部与仍需后端补的事项见第 6 节；第 5 节中与 R1–R11 相关的旧状态以第 6 节为准。

> **最终补充（第 7 节）**：评审第 1 轮修订（R3/R4/R6/R7 调整，新增 R12–R14）的最终状态、改动文件、最终验证输出与仍需后端补的事项见第 7 节；第 6 节中 R3/R4/R6/R7 的初版已被第 7 节覆盖。

> **第 3 轮补充（第 8 节）**：后端修复交付后按 `docs/后端接口契约.md` §9.8 补齐的 F1–F6 处理结果、改动文件、最终验证输出、契约冲突与真实 Tauri 未测项见第 8 节。

> **第 4 轮补充（第 8.5 节）**：`credential_list` 类型筛选服务端化的 K1–K5 处理、改动文件、字段名核对结论（`kind` 已与 dto.rs/契约一致）与最新验证输出见第 8.5 节。

> **第 5 轮补充（第 8.6 节）**：真实模式凭据类型改为与后端 6 种 `CredentialKind` 一一对应（C1–C5）的处理、改动文件、显示名、字段集、最新验证输出与真实 Tauri 未测项见第 8.6 节；8.5 中 UI→后端多对一映射描述已被覆盖。

## 1. 已实现页面与能力

- 应用框架：`AppShell`（侧边栏 200px/56px 折叠 `Ctrl+\`、顶栏搜索防抖 150ms、保险库状态与自动锁定倒计时/即将锁定延长、全局保存状态、离线标识、Agent 活动提示、快捷键 `Ctrl+K/N/L/,/S/\`、10 秒节流 `vault_touch`、事件桥 `VaultEventBridge`）、`createHashRouter` 全部路由、Toast、全局解锁对话框、首启引导、`/unlock` 占位路由、/capture 独立捕获页、`AppErrorBoundary`。
- 首次启动 `/onboarding`：三步向导；zxcvbn-ts 本地强度估算（≥12 位、<3/4 需勾选风险确认）；遗失警告；必须勾选离线保存确认；`workspace_create` 期间“正在生成密钥…”并在成功后立即清空两个密码 state；可选项（备份目录、AI/Agent 稍后设置）。
- 首页 `/`：快速新增（笔记/软件/账号/从剪贴板粘贴——仅在点击时 `readText`）、待整理（软件草稿逐条核对/丢弃；账号草稿锁定时仅一行通用提醒且不显示数量/站点/用户名，解锁后逐条补全/丢弃）、最近 20 条（解锁时含保险库条目且仅服务名）、收藏网格、空工作区提示 `Ctrl+Alt+Space`。
- 快速捕获 `/capture`：仅笔记/软件两种类型；笔记（标题可空、正文、文件夹默认收件箱、标签）；软件（名称必填、官网、用途、状态默认想试）；`Ctrl+Enter` 保存、`Esc` 有输入时确认“放弃这段内容？”；每 2 秒 `capture_draft_save`（仅普通文本）与恢复提示；保存成功显示“已保存到…”0.8 秒后关闭；失败保留输入并可重试；底部“保存账号密码 → 打开保险库”链接；无账号类型。
- 笔记 `/notes`、`/notes/:id`：文件夹树（全部笔记/收件箱/已归档 + 真实文件夹；右键或 `⋯` 菜单：新建子文件夹、重命名、设置敏感等级、删除并显示条目数）；列表虚拟滚动 + ↑↓ Enter + Shift/Ctrl 多选、标签/来源/收藏筛选、排序、空/无结果/加载/错误态；编辑器 CodeMirror 6 + 预览（react-markdown + remark-gfm + rehype-sanitize，外链点击先确认再 `open_external`）；2 秒自动保存、失焦/卸载提交、版本冲突弹窗（查看差异并合并 / 以我的为准）、保存失败离开确认；版本历史抽屉（50 版、只读预览、diff 开关、恢复前先保存当前版）；附件（选择/拖放、25MB 前端上限、打开/移除）；敏感等级（秘密 → 转保险库安全备注，保存后原笔记移入回收站并清理版本历史）；移动/归档/回收站/导出 Markdown；AI 助手发送预览 → 结果建议抽屉 → 应用到正文/标题/标签/待办并带 `AiMark`；Esc 关闭预览/抽屉。
- 软件 `/software`、`/software/new`、`/software/:id`：表格/卡片切换、状态标签页、类型/平台/分类/标签筛选、↑↓ Enter 键盘操作；新建字段（名称*、类型、官网、下载地址、平台多选、分类、标签、用途、优缺点、1–5 星可清除、状态、备注、文件夹、敏感等级）；名称/官网失焦重复提示黄条（打开已有条目/仍然新建，不自动合并）；Agent 草稿蓝条（保存为正式条目/丢弃）；详情自动保存 2 秒 + 版本冲突对话框（重新加载/以我的为准）；相关笔记（新建使用心得并自动关联、关联已有笔记、取消关联）；相关账号（锁定时只显示“🔒 解锁后查看”一行，解锁后服务名+用户名+打开/新建关联账号）；许可证链接跳 `/vault/new?kind=license&softwareId=`；AI 填写入口 P1 灰色“即将推出”；外部网址点击前确认。
- 保险库 `/vault`、`/vault/new`、`/vault/:id`、`/vault/drafts/:id`：锁定视图（大锁图标、内嵌主密码输入、解锁、说明“锁定期间，搜索、AI 和 Agent 都无法读取密码”）；列表（全部/收藏/7 种类型/文件夹/待补全草稿(n)、+新建类型下拉、悬停复制用户名/复制密码（密码走 `credential_copy_field`，首次完整提示可“不再提示”）、列表不显示秘密字段或掩码点）；条目新建/编辑（按类型渲染元数据、SecretInput、密码生成器、自定义字段/秘密标记、已有秘密 `••••••••`+显示/复制/[修改]、保存后立即清空秘密 state、修改记录只显示时间+字段名）；草稿补全页（Agent 信息、plain 网址标“未核实”、空秘密输入、保存/丢弃）；安全备注转换预填与版本清理；保险库内无任何 AI 入口。
- 搜索：顶栏下拉（防抖 150ms、limit 8、按类型分组、锁定时无保险库组、Enter 进入完整页）；`/search` 左侧筛选（类型/标签/文件夹/日期/来源/收藏）+ 右侧结果 + 后端高亮区间渲染（无 dangerouslySetInnerHTML）+ 无结果“没有找到「xxx」” + 清除筛选 + 锁定时底部提示与解锁入口。
- 回收站 `/trash`：类型/标题/删除时间/N 天后永久删除；恢复（原文件夹不存在时弹 FolderPicker，保留敏感等级）；永久删除/清空回收站（确认文案说明 30 天备份边界，按钮写明具体动作/数量）；锁定时保险库条目只显示“1 个保险库条目”且不泄露服务名；凭据恢复需解锁。
- 设置 `/settings/:section`（8 分区）：常规（主题/语言/快捷键录制与冲突/开机启动/托盘）；保险库（自动锁定 1/5/10/15、锁屏锁定只读、复制提示开关、更改主密码三输入+风险确认+成功后新备份提示、遗失说明）；AI（启用/提供方/模型/API Key 只写不读 SecretInput/测试连接/发送记录表仅元数据+清除）；Agent 授权（列表/详情权限修改/撤销/最近 50 次调用；5 步向导：工具默认仅 `note_create`、账号草稿单独组、私人文件夹二次确认、过期默认 30 天、一次性令牌配置片段+复制+关闭丢弃）；备份（状态/立即备份/更改位置/列表/删除/恢复演练/两步恢复，错误路径具体提示）；数据（按文件夹导出范围、私人默认不勾选、保险库不可选、预览/目标目录/完成打开文件夹、schema 与工作目录）；隐私（审计保留天数、清除审计日志、离开本机数据说明）；关于（版本/安全限制 PRD 11.3）。
- `mockClient`：内存数据；保险库默认锁定、`test-master-password` 解锁、自动锁定计时；版本冲突（含“版本冲突演示”笔记打开 1.5 秒后模拟 Agent 追加）；重复检测；Agent 草稿（账号草稿锁定只回 hasDrafts）；AI 预览/阻止秘密标记/私人逐次授权/取消/超时演示；备份演练成功/错误密码/损坏备份、恢复错误；回收站 FOLDER_MISSING；搜索锁定跳过凭据；捕获草稿；Agent 令牌一次性；导出/设置/快捷键冲突。
- 适配层：`src/api/types.ts`（UI 侧 ApiClient DTO）、`client.ts`、`tauriClient.ts`（已按 `docs/后端接口契约.md` v1.0 的 90 命令与 DTO 全部通过转换映射，`invoke(command,{request})` 仅出现在此文件）、`mockClient.ts`、`errors.ts`（含后端错误码映射）、`events.ts`（Tauri `listen` 封装 + mock 事件）。运行时检测 `__TAURI_INTERNALS__`，`VITE_API_MOCK=1` 强制 mock。

## 2. 与设计文档的偏离及理由

### 2.1 因后端 IPC 契约（任务期间落地）而产生的适配层映射/差异（不改组件）
1. 命令名与 DTO 以后端契约为准，`tauriClient.ts` 按契约 §9.7 映射表转换。例如：`app_status→app_bootstrap`、`workspace_create→vault_setup`、`note_update→note_save + note_update_meta`、`item_*→note_*/software_*`、`draft_confirm/discard→software_confirm_draft/cancel_draft 或 credential_*`、`link_*→item_link_*`、`ai_*→ai_preview_create/ai_send_confirmed/ai_preview_cancel`、`agent_*→mcp_connection_*/mcp_audit_list`、`backup_*→backup_create/preview/finalize`、`settings_set→settings_update + shortcut_update` 等。
2. 凭据模型：后端为统一结构（title/credentialKind/loginUrl/username/email/privateNotes + secret fields），没有设计 8.3 中按类型的额外非秘密字段（Wi-Fi 加密方式、服务器 host/port、许可证版本/到期日、API Key 名称/用途）、自定义非秘密字段、收藏修改和软件关联字段。适配层只能传递后端支持的字段；这些字段在 mock 中完整可用，真实后端会丢弃/为空。
3. 文件夹：后端 `FolderDto.sensitivity` 恒为 normal/private 且删除时“子文件夹上提、条目回根”；mock 按设计支持“继承上级/删除移入回收站”。真实后端下“继承上级”为 no-op，删除文件夹确认文案“移入回收站”与后端实际行为不一致。
4. 笔记：后端 `note_create` 标题最小长度 1，适配层在空标题时回退为 `无标题笔记`；`note_save` 与 `note_update_meta` 分离，一次保存可能使版本号 +2；版本 id 用 `versionNo` 字符串映射；后端 P0 没有单笔记版本清理与单笔记导出命令 —— `notePurgeVersions` 在适配层为 no-op，`noteExportMarkdown` 抛 `UNSUPPORTED_OPERATION`（界面提示“当前版本不支持该操作”）。
5. 备份：后端 `backup_restore_finalize` 仅允许空工作区，没有单备份删除命令。界面按设计展示“当前工作区会先另存为备份 X，然后被替换”，但真实后端会以 `BACKUP_TARGET_NOT_EMPTY`（已映射中文“当前工作区已有数据，不能覆盖恢复…”）拒绝；单备份删除在真实后端提示不支持。演练经 `backup_restore_preview` + `backup_restore_cancel` 完成，不触碰当前工作区。
6. AI：后端预览返回 `messages/fieldNames` 而非逐字段文本；真实后端模式下适配层用 `note_get` 填充预览的标题/正文文本（`prepareId` 仍来自后端），mock 模式下 `ai_prepare` 直接返回逐字段 payload。后端无“取消正在发送”的命令，适配层 `ai_cancel` 调 `ai_preview_cancel`，界面通过序号守卫忽略迟到结果并显示“已取消，可重试”。应用建议仍走 `note_update`（`note_save`+元数据），未调用后端 `ai_apply_suggestion`，真实后端不会记录 suggestion 一次性状态/`aiModified`（mock 会记录 `AiMark`）。AI“启用开关”映射为清空 API Key（后端无独立 enabled 字段）；界面无 baseUrl 输入，适配层复用现有值或按提供方给默认值。
7. 设置：后端仅持久化安全相关设置；主题/语言/开机启动/托盘/复制提示属于非秘密界面偏好，由适配层存于 localStorage（键 `pw.tauri.uiPrefs`，不含秘密），快捷键走 `shortcut_get/update`，自动锁定走 `vault_update_auto_lock`，审计保留走 `mcp_audit_settings_update`，备份目录走 `backup_settings_update`，工作目录来自 `app_bootstrap.workspacePath`。
8. 系统命令：后端无 `open_external/pick_file/pick_dir`，适配层尽力调用 Tauri 插件 `plugin:opener|open_url|open_path` 与 `plugin:dialog|open`；当前后端 capabilities 仅 `core:default`，若未启用对应插件，真实 Tauri 下文件/目录选择会返回 null、打开文件夹会提示不支持；浏览器 mock 完整可用。
9. 事件：后端 `vault_locked` 载荷为 `{reason, lockedAt}`，事件桥忽略载荷执行锁定与清空；`vault_status` 载荷与设计一致；后端附加事件 `vault_unlocked/inbox_changed/audit_changed/shortcut_triggered` 未单独订阅（解锁命令响应已更新状态，解锁时桥会失效草稿/关联/回收站/标签/搜索查询）。
10. 详细细节：附件后端上限 25 MiB（按设计“以后端为准”，前端限制与文案改为 25MB）；软件列表后端 Summary 无 platforms/purpose，真实后端下平台列/筛选为空；软件类型为空时适配层默认 `desktop`；导出后端按条目 id 计划（`includePrivateItemIds`），适配层把所选文件夹展开为条目并过滤预览，但真实 `export_run` 会按后端计划导出所有普通条目（可能多于预览选中的文件夹范围）；导出/恢复等仍有上述缺口。

### 2.2 前端侧的小偏离
- 快速捕获在浏览器走查时以同窗口路由 `/capture` 打开；Tauri 下由后端打开独立 `capture` 窗口加载 `#/capture`。保存后 0.8 秒关闭：有 opener 用 `window.close()`，否则回到首页（无后端关窗命令）。
- AI 发送进度/取消/错误与重试在发送预览对话框内完成（结果抽屉负责建议与应用），语义等价于 9.3。
- 版本历史后端 DTO 无 Agent 名称，界面显示通用“Agent”。
- 额外新增适配层方法 `tagEnsure`（设计 11.1 只有 tag_list，但 TagInput 需创建新标签）；对应后端 `tag_create`。
- 软件列表筛选平台/分类/标签在客户端完成（后端列表筛选 DTO 不含类别等）。
- Agent 详情只允许修改工具/文件夹范围与撤销（未提供改过期时间/“重新授权”按钮；向导新建即重新授权）。
- AI 设置中后端不返回 API Key 末 4 位，界面在 `keyLast4` 为空时显示“已设置”。
- 密码生成器优先后端 `password_generate`，失败回退本地 `crypto.getRandomValues` 拒绝采样实现。
- 凭据删除的界面入口未单独添加（设计未要求；回收站示例/适配层支持 `credential_delete`）。

## 3. 设计文档第 13 节验收清单自查

| 项 | 结果 | 说明 |
|---|---|---|
| UI-SEC-01 | 通过 | 全仓 `grep invoke(` 仅命中 `src/api/tauriClient.ts:17`（辅助函数 `invokeRaw` 内的 `invoke(...)`）；组件/feature 无 `invoke`。 |
| UI-SEC-02 | 通过 | Zustand 仅存界面状态（持久化键 `pw-ui` 仅 `sidebarCollapsed/listPaneWidth`）；Query 的保险库键均以 `['vault',...]` 开头并在锁定时 `removeQueries(['vault'])`，同时移除 search/links/trash/account drafts；URL 仅含非秘密参数；localStorage 仅非秘密偏好（复制提示布尔、主题/语言/快捷键等界面偏好）；秘密仅存在于秘密表单/揭示组件局部 state 与 mock 后端内存。 |
| UI-SEC-03 | 通过 | ESLint `no-console: error` 零命中；新增 `AppErrorBoundary` 不记录 props/错误载荷；无错误上报。 |
| UI-SEC-04 | 通过 | `vault_locked`/`vault_status locked` 事件：`lockEpoch` 触发所有 `SecretInput`/`SecretField`/密码对话框（解锁、改密、演练、恢复、生成器）清空或关闭，界面上方全局 Toast“保险库已锁定，未保存的秘密内容已清除，请重新填写”；单测覆盖。 |
| UI-SEC-05 | 通过 | 密码/秘密字段复制一律 `credential_copy_field`（`SecretField`、保险库列表），组件不接触明文；`navigator.clipboard.writeText` 仅在 `utils/clipboard.ts`，调用方只有“复制用户名”和设计明确要求的“复制 Agent 连接配置”，不含秘密。 |
| UI-SEC-06 | 通过 | 锁定时：首页账号草稿仅通用一行无数量/名称/用户名，最近/收藏不含凭据；软件关联只显示“🔒 解锁后查看”无数量；搜索跳过凭据并清缓存；回收站显示“1 个保险库条目”；列表组件另加 `locked` 守卫避免缓存闪现。 |
| UI-SEC-07 | 通过 | `/capture` 只有笔记/软件两个 Tab 与“保存账号密码→打开保险库”链接；`src/features/vault/**` 无 Sparkles/AI 入口。 |
| UI-SEC-08 | 通过（含适配层说明） | mock/浏览器预览展示 `ai_prepare` 返回的 payload；取消（未发送）不调用 `ai_send`（单测断言）；发送中取消调用 `ai_cancel` 并序号守卫迟到结果；真实后端预览文本构造差异见 2.1-6。 |
| UI-SEC-09 | 通过 | Markdown 预览全部走 `rehype-sanitize`；外链组件拦截点击，先 ConfirmDialog 显示目标网址，确认后 `open_external`；不使用 `dangerouslySetInnerHTML`。 |
| UI-01 | 通过 | 两次输入、≥12 位、zxcvbn 强度警告+风险确认、红框遗失提示、必须勾选离线保存确认、提交期间文案与成功后清空 state；单测覆盖。 |
| UI-02 | 通过 | 2 秒自动保存、失焦/卸载提交、SaveIndicator + 顶栏状态、版本冲突弹窗（合并/以我的为准）、版本恢复前先保存当前内容（确认文案+先 flush 再恢复）；单测覆盖自动保存与冲突。 |
| UI-03 | 通过 | 名称/官网失焦重复提示黄条（打开已有/仍然新建，不自动合并）；Agent 软件草稿可确认/丢弃；mock 集成测试覆盖重复与草稿确认。 |
| UI-04 | 通过 | 揭示秘密在隐藏、切换条目、卸载、`visibilitychange` 隐藏（最小化）、保险库锁定、30 秒定时自动恢复掩码；单测覆盖全部触发。 |
| UI-05 | 通过 | 长度 8–64、四种字符集开关且至少一个、排除易混淆字符、重新生成、使用写入表单；单测覆盖字符集/去混淆/空集拒绝。 |
| UI-06 | 通过 | 向导默认仅 `note_create`、过期默认 30 天；令牌仅本地 state 展示，关闭即重置丢弃（不进入 Query/Store/localStorage）；撤销后刷新列表并禁用；单测断言默认权限与令牌丢弃。 |
| UI-07 | 通过 | 恢复遇 `FOLDER_MISSING` 弹 FolderPicker 并保留敏感等级；永久删除/清空确认文案说明 30 天备份边界，确认按钮写明具体动作/数量；mock 集成测试覆盖 FOLDER_MISSING 流程。 |
| UI-08 | 通过（含后端差异说明） | 演练/恢复密码错误、损坏、格式不支持均映射具体中文提示且说明当前工作区不变；mock 三种演练路径已测；真实后端恢复对非空工作区返回 `BACKUP_TARGET_NOT_EMPTY` 专用提示（见 2.1-5）。 |
| UI-09 | 通过 | `ListPane` 虚拟列表 ↑↓ Home/End Enter Esc 与 Shift/Ctrl 多选；软件列表/卡片 ↑↓←→ Enter；全局 `:focus-visible` 2px 主色焦点环；对话框 Esc 关闭；捕获 Esc 确认；确认按钮均为具体动作文案。 |
| UI-10 | 通过 | 各模块均有骨架加载（延迟 200ms 显示）、EmptyState、带错误码与 retryable 重试的 ErrorState、筛选无结果、离线顶栏标识与 AI 禁用/提示；错误码文案映射在 `errors.ts`，未知码显示“操作失败（错误码 X）”。 |
| UI-11 | 通过 | 组件/feature 内无硬编码中文（grep 仅注释/种子数据）；全部文案来自 `src/i18n/zh-CN.ts`；`en-US.ts` 为空壳，回退 zh-CN。 |
| UI-21 工程/UI-ENG-01 | 通过 | `npm run lint` 0 错误 0 警告；`npm run build`（`tsc --noEmit && vite build`）零错误。 |
| UI-ENG-02 | 通过 | 9 个测试文件、30 个用例全部通过，覆盖解锁/锁定清空、SecretField 自动隐藏、AI 预览取消不发 `ai_send`、笔记自动保存与版本冲突、Agent 向导默认权限，另含首次引导、密码生成、mockClient 全流程、tauriClient 契约映射。 |
| UI-ENG-03 | 通过 | `VITE_API_MOCK=1 npm run dev` 启动成功（Vite ready，index/main HTTP 200）；mock 预置全页面走查数据与第 12 节要求的所有模拟行为；mockClient 集成测试覆盖走查流程。未使用真实浏览器 GUI 自动化逐页点击（环境未提供浏览器驱动），以 HTTP 冒烟 + 组件/集成测试替代。 |
| UI-ENG-04 | 通过 | `src-tauri/` 仅由后端负责人创建；前端未新建或修改其中任何文件；`docs/` 未修改。 |

## 4. 验证命令与输出尾部

说明：本环境为 Windows 沙箱，写入 workspace 外目录（npm 默认缓存/Temp）与子进程 spawn 默认被拒。以下命令在设置 `TEMP/TMP=<workspace>\.tmp`、`npm_config_cache=<workspace>\.npm-cache` 并以更宽权限执行后得到真实退出码。

### `npm install --no-audit --no-fund`
```
up to date in 474ms
EXITCODE=0
```
（npm 11 仅提示 esbuild postinstall 未列入 allowScripts；依赖与锁文件已完整安装。）

### `npm run lint`
```
> personal-workspace@0.1.0 lint
> eslint . --ext .ts,.tsx

LINT_EXIT=0
```

### `npm run build`
```
> personal-workspace@0.1.0 build
> tsc --noEmit && vite build

vite v5.4.21 building for production...
transforming...
✓ 2149 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                     0.66 kB │ gzip:   0.35 kB
dist/assets/index-dY0Pmtcm.css     30.38 kB │ gzip:   6.24 kB
dist/assets/markdown-B_H7SvcZ.js  173.06 kB │ gzip:  52.89 kB
dist/assets/zxcvbn-4D27o4l6.js    490.38 kB │ gzip: 238.63 kB
dist/assets/editor-qRGkyORx.js    637.12 kB │ gzip: 218.76 kB
dist/assets/index-CW0d4-cn.js     826.46 kB │ gzip: 242.07 kB
✓ built in 3.17s

BUILD_EXIT=0
```

### `npm test`
```
 ✓ src/utils/password.test.ts (2 tests)
 ✓ src/components/SecretField.test.tsx (3 tests)
 ✓ src/components/AiSendPreview.test.tsx (4 tests)
 ✓ src/features/unlock/unlockLock.test.tsx (3 tests)
 ✓ src/features/onboarding/OnboardingPage.test.tsx (1 test)
 ✓ src/features/settings/sections/AgentsSection.test.tsx (1 test)
 ✓ src/features/notes/NoteEditor.test.tsx (2 tests)
 ✓ src/api/mockClient.test.ts (8 tests)
 ✓ src/api/tauriClient.test.ts (14 tests)

 Test Files  9 passed (9)
      Tests  39 passed (39)
   Duration  11.22s

TEST_EXIT=0
```

## 5. 后端契约适配（按 `docs/后端接口契约.md` v1.0）

### 5.1 命令映射表（UI 方法 → 实际 invoke）

（本节为契约适配轮快照；`notePurgeVersions` 已删除、`aiPrepare` 预览改为后端 messages、`aiApplySuggestion` 已接入，最新状态见第 6 节。）

所有 invoke 形态固定为 `invoke(command, { request: DTO })`；下表命令均有 90 命令注册表核对通过（详见 5.3）。`*` 为同一方法内的辅助调用。

| UI 方法（client.ts，签名不变） | 实际后端命令（`invoke`） | 说明 |
|---|---|---|
| `appStatus` | `app_bootstrap` | `workspaceExists = vault.vaultState !== 'uninitialized'`；`online = navigator.onLine`；缓存对象在 `workspaceCreate` 后翻转为 true 以避开 AppShell 的 60s 查询缓存 |
| `workspaceCreate` | `vault_setup`；可选 `settings_update` | 请求 `{masterPassword, masterPasswordConfirm}`；`backupDir` 经 `settings_update.backupDir` |
| `vaultStatus` | `vault_status` | `locked = vaultState !== 'unlocked'`；带 `autoLockAt/retryAfterMs` |
| `vaultUnlock` | `vault_unlock`；失败时 `vault_status` | `MASTER_PASSWORD_INCORRECT` → 查 `retryAfterMs > 0` 则 `RATE_LIMITED`，否则 `UNLOCK_FAILED`；成功返回 `autoLockAt` |
| `vaultLock` / `vaultTouch` | `vault_lock` / `vault_touch` | 返回统一锁定状态 |
| `vaultChangePassword` | `vault_change_master_password` | `{currentPassword,newPassword,confirmNewPassword}` → `{backupId: res.backup.backupId}` |
| `folderList` / `folderCreate` / `folderUpdate` / `folderDelete` | `folder_list` / `folder_create` / `folder_update` / `folder_delete` | 模块映射 scope：note/software→`workspace`、credential→`vault`；扁平数组前端组树（folder sensitivity 为显式值）；删除按契约返回 movedItems |
| `tagList` / `tagEnsure` | `tag_list` / `tag_list` + `tag_create` | `itemCount`→`count`；tagEnsure 先查已有再创建，冲突时按前缀回查 |
| `itemList(note)` / `itemList(software)` | `note_list` / `software_list` | 分页/归档/favorite/tag/folder 服务端；source/sort/type/platform/category 在适配层对当前页做客户端过滤排序 |
| `itemSetFlags` / `itemMove` / `itemSetSensitivity` | `note_get` + `note_update_meta` 或 `software_get` + `software_update` | 先按 `NOT_FOUND` 判定条目类型；`expectedVersion` 取当前 version；`secret` 被本地拒绝为 `VALIDATION` |
| `itemTrash` | `note_delete` → `software_delete` → `credential_delete` | 依次尝试，`NOT_FOUND` 才换下一条命令，其他错误立即抛出 |
| `noteGet` / `noteCreate` | `note_get` / `note_create` | `markdownBody`/`explicitSensitivity`/`effectiveSensitivity` 等映射；空标题回退 `无标题笔记`（契约 title 1..300） |
| `noteUpdate` | `note_get?` + `note_save` + `note_update_meta` | 正文/标题走 `note_save`（`baseVersion`、`cause`=aiFeature?manual:autosave）；folder/tag/sensitivity 走 `note_update_meta`（`expectedVersion`=保存后的 version） |
| `noteVersions` / `noteVersionGet` / `noteVersionRestore` | `note_version_list` / `note_version_get` / `note_get` + `note_version_restore` | 版本 id 用 `versionNo` 字符串；恢复前取当前 version 作 `baseVersion`；cause→source 映射 |
| `notePurgeVersions` | **无契约命令（缺口）** | 返回 `{ok:true}` no-op；真实后端版本历史不会被清除（见 5.2 G2） |
| `noteExportMarkdown` | **无契约命令（缺口）** | 抛 `ApiError(UNSUPPORTED_OPERATION)`；mock 同 |
| `attachmentAdd` / `attachmentRemove` / `attachmentOpen` | `attachment_add` / `attachment_remove` / `attachment_open` | add 必填 `sourcePath`（无路径抛 VALIDATION）；name→`fileName`，返回 DTO→`Attachment` |
| `softwareGet` / `softwareCreate` / `softwareUpdate` | `software_get` / `software_create` / `software_update` | `softwareKind` 枚举映射（desktop/web_service/browser_extension/ai_tool）；`expectedVersion` 必填（无则先 `software_get`）；rating 0→null；可空字段省略/null 语义按契约 |
| `softwareCheckDuplicate` | `software_check_duplicates`（+非草稿候选逐个 `software_get` 取状态） | `reason`→`matchedBy`；候选无 status 字段，靠 software_get 补齐 |
| `draftList` / `draftConfirm` / `draftDiscard` | `draft_list`；软件：`software_get` + `software_confirm_draft` / `software_cancel_draft`；账号：`credential_cancel_draft` | 锁定时 `draft_list(credential)` 仅 `{hasDrafts}`，适配为 `{hasDrafts, locked:true}` 无 items |
| `linkList` / `linkAdd` / `linkRemove` | `item_link_list`（+ `note_get`/`credential_get` 补标题/服务名）；`item_link_add`；`item_link_list` + `item_link_remove` | 锁定时仅 `{hasLocked}` → 适配 `{notes:[],credentials:[],credentialsLocked:true,lockedCount:null}`；relation：note→related_note，credential→related_credential；remove 按 linkId |
| `credentialList` | `credential_list` | 服务端仅 folder/tag/status/分页；kind/favorite 在适配层对当前页过滤 |
| `credentialGet` / `credentialCreate` / `credentialUpdate` | `credential_get` / `credential_create` / `credential_update`（更新前 `credential_get` 取 expectedVersion） | `SecretFieldInputDto {fieldKey,label,fieldType,value}`；`bindingNote`↔`email`；`notes`↔`privateNotes`；`upsertFields`；不含值回传 |
| `credentialRevealField` / `credentialCopyField` | `credential_reveal_field` / `credential_copy_field` | 请求 `{itemId, fieldKey}`；仅前者返回 `value`，后者返回 `clearsAt` |
| `credentialHistory` | `credential_history` | `entries[{at, fieldKeys}]`→`history[{at,fields}]`（无旧值） |
| `credentialDraftGet` / `credentialDraftComplete` | `credential_get`（草稿条目）；`credential_get` + `credential_complete_draft` | 契约无独立草稿详情命令，用 credential_get 读草稿元数据与 version；补全传 `expectedVersion`+fields |
| `passwordGenerate` | `password_generate` | `{length,includeUppercase,includeLowercase,includeDigits,includeSymbols,excludeAmbiguous}` |
| `searchQuery` | `search_query` | filters 平铺：folderId/tagIds/dateFrom(+T00:00:00.000Z)/dateTo(+T23:59:59.999Z)/sourceKinds/favorite/types/limit/offset；`vaultSkipped = 请求含凭据类型 && !credentialsIncluded` |
| `trashList` / `trashRestore` / `trashPurge` / `trashEmpty` | `trash_list`；`trash_restore`；`trash_purge`；`trash_empty` | 凭据锁定隐藏标题；`pendingFolderChoiceIds`→`FOLDER_MISSING`；`failed` code 归一化；purge/empty 带 `confirm:true` |
| `captureDraftGet` / `captureDraftSave` / `captureDraftClear` | `capture_draft_get` / `capture_draft_save`（请求即 `CaptureDraftContent`）/ `capture_draft_clear` | `type` 字段由 kind 映射；软件 name/purpose→title/body，website 保留；status 契约无字段 |
| `aiSettingsGet` / `aiSettingsSet` | `ai_config_get` / `ai_config_get` + `ai_config_set` | `configured/providerName/model/apiKeyPresent` 映射；无 enabled/baseUrl/last4：禁用→`clearApiKey`，baseUrl 复用当前值或按 provider 默认 https 地址，keyLast4 恒为 ''（界面显示“已设置”） |
| `aiTest` | `ai_test` | 离线时适配层直接抛 `AI_OFFLINE`；返回 `{ok,message}` |
| `aiPrepare` | `ai_preview_create`（原始错误码判断）+ `note_get` | purpose/selectedFields 映射；`AI_PRIVATE_CONSENT_REQUIRED` 且未授权时以 allowPrivate=true 重取预览并标记 `requiresPrivateConsent`；`AI_SECRET_FORBIDDEN`→`AI_BLOCKED_SECRET`；payload 文本由 note_get 填充 |
| `aiSend` / `aiCancel` | `ai_send_confirmed` / `ai_preview_cancel` | 发送返回 `content` 按 JSON `{summary/titles/tags/todos}` 解析并兼容纯文本回退；标签候选按 tag_list/tag_create 解析；取消错误不吞，向上抛 ApiError |
| `aiLogList` / `aiLogClear` | `ai_log_list` / `ai_log_clear` | `fieldNames`/`resultClass`/`purpose` 映射；`connection_test` 归为 summary（类型限制） |
| `agentList` / `agentCreate` / `agentUpdate` / `agentRevoke` | `mcp_connection_list`；`folder_list`×2 + `mcp_connection_list`(取 bridge) + `mcp_connection_create`；`folder_list` + `mcp_connection_update`；`folder_list` + `mcp_connection_revoke` | scopes=工具；`expiresInDays`→RFC3339 `expiresAt`；`allowPrivate` 由所选 workspace 文件夹是否含 private 推导；configSnippet 用 bridge.executablePath/subcommand/tokenEnvVar 与一次性 token 生成（在创建前取齐 bridge/名称/allowPrivate，避免令牌丢失） |
| `agentCalls` | `mcp_audit_list` | `connectionId` 过滤，resultClass→4 类 UI 结果 |
| `backupStatus` / `backupNow` / `backupList` / `backupSetDir` | `backup_status` / `backup_create` / `backup_list` / `backup_settings_update` | state 枚举映射（succeeded→success、needs_unlock→failed+本地化错误文案）；`backup_create`→BackupRecord |
| `backupDelete` | **无契约命令（缺口）** | 抛 `ApiError(UNSUPPORTED_OPERATION)`；mock 同 |
| `backupDrill` | `backup_list` + `backup_status` + `backup_restore_preview` + `backup_restore_cancel` | backupId→backupDir/fileName 绝对路径；预览后立刻 cancel 清理隔离目录；`counts`/`attachmentsVerified` 映射核对步骤 |
| `backupRestore` | `backup_list` + `backup_status` + `backup_restore_preview` + `backup_restore_finalize`（失败时 `backup_restore_cancel`） | 非空工作区由后端返回 `BACKUP_TARGET_NOT_EMPTY` 并原样抛出（见缺口 G4） |
| `exportPreview` / `exportRun` | `note_list`/`software_list`（收集所选文件夹中的私人条目 id）+ `export_preview` / `export_run` | 后端计划包含全部非私人条目；preview 返回计划实际总数；run 用 planId+targetDir |
| `settingsGet` / `settingsSet` | `settings_get`+`shortcut_get`+`app_bootstrap`；`shortcut_update` + `settings_update` | 仅安全设置走后端；主题/语言/开机启动/托盘/复制提示存非秘密本地偏好 `pw.tauri.uiPrefs`；`auto_lock_minutes/backup_dir/mcp_audit_retention_days` 一次 `settings_update` |
| `auditLogClear` | `mcp_audit_clear` | 清除 MCP 审计（AI 日志走 `ai_log_clear`） |
| `openExternal` / `openFolder` | `plugin:opener|open_url` / `plugin:opener|open_path`（Tauri 插件，非后端命令） | 失败抛 `UNSUPPORTED_OPERATION`，无 mock 回退（见缺口 G11） |
| `pickFile` / `pickDir` | `plugin:dialog|open`（Tauri 插件） | 用户取消返回 null；插件缺失/拒绝抛 `UNSUPPORTED_OPERATION`（见缺口 G11） |

**事件核对**（`src/api/events.ts`）：订阅 `vault_status {locked,autoLockAt}`、`vault_locked`（原始 `{reason,lockedAt}` 归一化为锁信号）、`agent_activity {agentName,tool,itemId,resultClass}`、`item_changed {id,type}`、`backup_status {state,lastSuccessAt,error}`（error 错误码本地化为中文）、`shortcut_conflict {accelerator}`、`app_status {online}`，名称与载荷均与契约第 7 节一致。契约另有 `vault_unlocked`、`inbox_changed`、`audit_changed`、`shortcut_triggered` 事件：已加入事件名类型与载荷类型，当前 UI 无需额外订阅（解锁状态由命令响应更新，列表由操作后失效刷新）。

### 5.2 缺口清单（界面方法 → 需要什么能力 → 契约现状）

（下表为修复前快照；R1–R11 已处理 G2/G4/G5/G6/G7/G8/G12/G16/G19/G24 及 R1–R3 相关项，最新状态见第 6 节。）

| # | 界面方法 / 交互 | 需要的能力 | 契约现状与适配处理 |
|---|---|---|---|
| G1 | `noteExportMarkdown`（笔记 `⋯` 菜单“导出为 Markdown”） | 导出单条笔记为 Markdown 文件 | 无对应命令；仅 `export_preview`/`export_run`（整工作区条目计划）。适配层抛 `UNSUPPORTED_OPERATION`（界面提示“当前版本不支持该操作”），mock 同 |
| G2 | `notePurgeVersions`（笔记转保险库安全备注后立即清除版本历史，设计 7.2） | 永久删除指定笔记的历史版本 | 无对应命令。适配层 no-op、mock 同；真实后端移入回收站的原笔记版本仍存在（安全敏感，需后端补命令或后端在凭据创建流程处理） |
| G3 | `backupDelete`（设置 > 备份列表单条删除） | 删除单个旧备份文件/记录 | P0 契约未提供（契约注明可 P1 增加）。适配层抛 `UNSUPPORTED_OPERATION`，mock 同；界面仍保留按钮并显示具体失败提示 |
| G4 | 从备份恢复（“当前工作区先另存为备份 X 再被替换”，设计 10.5） | 原地覆盖恢复并保留安全备份 | 契约 `backup_restore_finalize` 仅允许空工作区（否则 `BACKUP_TARGET_NOT_EMPTY`）；无“先备份当前工作区”组合命令。适配层按 preview→finalize 调用并原样抛出该错误（已本地化中文），mock 同；恢复成功路径仅适用于空工作区 |
| G5 | 保险库条目按类型字段：WiFi 加密方式、服务器 host/port、许可证版本/到期日、API Key 名称/用途等 | 各类凭据的额外非秘密字段持久化 | 契约凭据模型为统一 `title/credentialKind/loginUrl/username/email/privateNotes/folderId/tagIds + secret fields`，无上述字段 → 适配层丢弃/回读为空；mock 为走查保留这些字段 |
| G6 | 条目自定义字段（非秘密自定义字段名/值、秘密自定义字段的字段名） | 自定义字段元数据与值 | 契约仅 `SecretFieldInputDto(fieldKey,label,fieldType,value)`；`credential_get` 只回 `secretFields[{field,isSet}]`，无自定义字段名/非秘密自定义字段列表。适配层将秘密自定义 key 清洗为 `custom_*`，非秘密自定义字段不提交；mock 保留设计行为 |
| G7 | 保险库收藏切换 | 更新凭据 favorite | `CredentialUpdateRequest` 无 `favorite`（仅摘要返回 favorite）→ 适配层忽略、mock 同步忽略；刷新后收藏状态不变 |
| G8 | `/vault/new?softwareId=` 新建关联账号、凭据关联软件条目 | 凭据创建时直接关联 softwareId | 凭据 DTO 无 softwareId；契约用 `item_link_add(related_credential)`。适配层丢弃 softwareId，mock 保留；真实后端需再走关联接口（界面流程未接） |
| G9 | 文件夹“继承上级”敏感等级 | 文件夹级 sensitivity 可置空继承 | `FolderCreateRequest.sensitivity` 必填，`FolderUpdateRequest.sensitivity` 不可为 null；适配层把 null 处理为省略（no-op），mock 已同步为仅 normal/private 可改；文件夹树生效等级按 FolderDto 显式值 |
| G10 | 文件夹删除确认文案“条目移入回收站” | 与设计一致的软删除行为 | 契约 `folder_delete` 为“子文件夹上提、条目回根”（返回 movedItems/movedFolders），不进入回收站；适配层返回 movedItems 作计数、mock 已同步为回根/上提；界面确认文案仍写“移入回收站”（组件未改） |
| G11 | `openExternal` / `openFolder` / `pickFile` / `pickDir`（外链确认打开、打开导出/工作目录、添加附件、选择目录） | 打开外部 URL/文件夹、原生文件/目录选择 | 契约无后端命令，由前端使用 Tauri 插件或浏览器能力；`tauri.conf.json` capabilities 仅 `core:default`，`@tauri-apps/plugin-opener`/`plugin-dialog` 未在依赖/能力中。适配层按插件命令调用（`plugin:opener\|open_url/open_path`、`plugin:dialog\|open`），插件不可用时抛 `UNSUPPORTED_OPERATION`（不再回退 mock/静默 null）；mock 在浏览器模拟可用 |
| G12 | 导出范围按“文件夹”勾选 | 只导出所选文件夹的普通条目 | 契约 `export_preview(includePrivateItemIds)` 的计划包含**全部**非私人条目，仅私人条目需逐个 id 勾选；无法按文件夹限定普通条目。适配层只把所选文件夹内的私人条目 id 传入，预览按后端计划实际总数展示；真实导出会包含未勾选文件夹的普通条目 |
| G13 | 导出目标文件夹 | 选择导出目录 | 契约要求 `targetDir` 为空目录或不存在，否则 `EXPORT_TARGET_NOT_EMPTY`；界面使用目录选择器通常会选到已有目录 → 需用户选择空/新目录，适配层原样抛出该错误 |
| G14 | 笔记空白标题（新建后可改为空） | 允许空标题 | 契约 `note_create`/`note_save` title 要求 1..300；适配层与 mock 均把空标题回退为“无标题笔记” |
| G15 | 笔记/软件列表的 source/kind/platform/category 筛选与 software 平台列 | 服务端完整筛选与平台字段 | `note_list`/`software_list` 无 source、softwareKind/platform/category 过滤参数，`SoftwareSummaryDto` 无 platforms/purpose。适配层仅对当前页（最多 200 条）做客户端过滤排序，平台列/筛选在真实后端为空；mock 数据完整 |
| G16 | AI“应用到正文/标题/标签/待办” | 使用 `ai_apply_suggestion` 记录 suggestion 一次性状态与 `aiModified` | 组件通过 `noteUpdate(aiFeature)` 应用；适配层走 `note_save`/`note_update_meta`，未调用 `ai_apply_suggestion`（契约该命令要求 suggestionId/baseVersion 及 appendSummary/appendTodos/addTags/title 分解，现有 UI 无此 DTO）。真实后端不会设置 `aiModified` 与 AI 建议应用状态（mock 仍会标记 AiMark） |
| G17 | AI 预览“展示将发送的确切文本” | 后端返回逐字段预览文本 | `AiPreviewResponse` 只返回 `messages[{role,content}]` 与 `fieldNames`，不提供逐字段文本；适配层用 `note_get` 的标题/正文填充当前 UI 预览，`prepareId/provider/model` 来自后端。真实发送以 `ai_send_confirmed` 绑定后端快照为准 |
| G18 | AI 设置：启用开关、提供方 Base URL、API Key 末 4 位 | 独立 enabled、baseUrl 编辑、keyLast4 | 契约无 enabled/baseUrl/last4：适配层把关闭映射为 `clearApiKey`、baseUrl 复用当前值或按提供方默认 https 地址、keyLast4 为空（界面显示“已设置”）；无 baseUrl 输入框（组件未改） |
| G19 | AI 标签候选应用 | 标签名→标签 id | 契约 AI 回答为 JSON 文本；适配层在发送解析时按 tag_list 查找/必要时 tag_create 生成 tagId（在用户应用前就创建缺失标签，轻微副作用） |
| G20 | 备份演练结果明细（关联数、逐项摘要/密文核对） | 详细核对统计 | `RestorePreviewResponse` 提供 counts（notes/software/credentials/attachments/...）、attachmentsVerified，无 linksCount/逐项摘要；适配层映射 `linksCount=0`、digest=attachmentsVerified、cipherIntegrity=true（预览成功即解密校验通过） |
| G21 | 快速捕获软件的 status（想试/在用/已弃用） | 捕获草稿保留软件状态 | `CaptureDraftContent` 仅 type/title/body/website/folderId/tagIds；status 不持久化，回读默认 want |
| G22 | 笔记与软件各自独立的文件夹树 | 模块级文件夹作用域 | 契约文件夹 scope 仅 workspace/vault，notes 与 software 共用 workspace 文件夹树；mock 保留独立模块树 |
| G23 | 凭据列表 kind/favorite 过滤与分页 | 服务端按 kind/favorite 过滤 | `CredentialListRequest` 仅 folderId/tagId/status/limit/offset；适配层对单页结果过滤，可能漏掉后续页 |
| G24 | 初始化保险库后顶部/保险库状态 | vault_setup 后 UI 即时反映已解锁 | `vault_setup` 后端会置 unlocked，但前端 vault store 仅由 unlock 命令/事件更新（AppShell 组件未改）；用户首次进入保险库会看到锁定视图，再用刚设主密码解锁即可（安全上只会更保守） |
| G25 | 全局快捷键初始注册冲突提示 | 展示 `shortcut_get` 注册状态 | `shortcut_get` 返回 `registered/errorCode`，适配层只取 `accelerator`；运行中冲突由 `shortcut_conflict` 事件 Toast 提示（已接） |

### 5.3 真实连接验证结果

**结论：本环境无法启动真实 Tauri 应用做运行时连接验证**，原因（均实际执行确认，未通过修改 `src-tauri/` 绕过）：

- `npm run tauri dev` → `npm error Missing script: "tauri"`（`package.json` 无 tauri 脚本，`node_modules/@tauri-apps/cli` 未安装）。
- `cargo --version` / `rustc --version` → `CommandNotFoundException`（本机没有 Rust 工具链，无法编译 `src-tauri`）。
- `src-tauri/target` 不存在，`src-tauri` 下无已构建 exe/msi/dll；后端仅有源码与 Rust 集成测试（`src-tauri/tests/*.rs`，同样需要 cargo）。

已执行的可执行等价验证（只读、未写入 `src-tauri/`）：

1. 后端自带契约一致性脚本：`python src-tauri/scripts/verify_contract.py` → `SUMMARY: 62 checks passed`（exit 0）。覆盖：契约 90 命令、`commands.rs` 90 个 `#[tauri::command]` 处理器、`lib.rs` `generate_handler!` 90 项完全一致、全部处理器接收 `request: Value`、DTO camelCase/deny_unknown_fields、事件名称/发射点、shortcut 打开 `#/capture`、capabilities 仅 `core:default` 等。
2. 静态命令覆盖核对（只读脚本对照 `tauriClient.ts` 与 `src-tauri/src/lib.rs`）：前端实际使用 **83/90** 个后端命令，**0 个未注册命令**；3 个插件命令（`plugin:opener|open_url`、`plugin:opener|open_path`、`plugin:dialog|open`）不属于后端契约命令。未使用的 7 个后端命令及原因：
   - `ai_apply_suggestion`：UI 应用建议走 `note_save/note_update_meta`（缺口 G16）；
   - `attachment_list`、`attachment_read`：附件随 `note_get` 返回、打开走 `attachment_open`，无内联读取 UI；
   - `inbox_list`：待整理改由 `draft_list` 获取（能力等价）；
   - `tag_delete`：界面无删除全局标签入口；
   - `vault_update_auto_lock`、`mcp_audit_settings_update`：对应设置改由统一 `settings_update` 提交（契约 §9.7 映射）。
3. Rust DTO 字段核对：从 `src-tauri/src/dto.rs` 抽取 60+ 个请求/响应 struct，逐字段核对适配层 JSON 键名（camelCase）：如 `note_save{itemId,title,markdownBody,baseVersion,cause}`、`note_update_meta{expectedVersion,folderId(double option),tagIds,...}`、`software_create{softwareKind,...}`、`credential_create{title,credentialKind,loginUrl,username,email,privateNotes,folderId,tagIds,fields[fieldKey,label,fieldType,value]}`、`credential_update{expectedVersion,upsertFields}`、`capture_draft_save` 直接 `CaptureDraftContent{type,title,body,website,folderId,tagIds}`、`search_query{query,types,folderId,tagIds,dateFrom,dateTo,sourceKinds,favorite,limit,offset}`、`trash_restore{itemIds,folderChoices}`、`ai_preview_create{purpose,itemId,selectedFields,allowPrivate}`、`mcp_connection_*`、`export_preview{includePrivateItemIds}`、`export_run{planId,targetDir}`、`settings_update{autoLockMinutes,backupDir,mcpAuditRetentionDays}` 等，均与适配层发送键一致。
4. 适配层单测（mock `@tauri-apps/api/core` 的 `invoke`，断言真实命令名、`{request}` 封装、请求 DTO、响应映射与错误码）：`src/api/tauriClient.test.ts` 14 个用例全部通过；`src/api/mockClient.test.ts` 9 个用例验证 mock 与契约锁定形状/缺口一致。
5. **未能运行时验证的项目**（需 Rust 工具链与 Tauri 运行时）：真实 SQLite/DPAPI/剪贴板行为、`credential_get` 对草稿条目的实际返回、AI 真实 HTTP 失败/离线错误码、`backup_restore_preview` 实际路径/文件名解析、Tauri 插件命令是否在 capabilities 下可用。这些已在缺口清单标注为“适配/待实测”。

### 5.4 mockClient 同步调整与不变语义

- 同步契约行为：锁定时 `linkList` 不再返回笔记列表（仅 `hasLocked` 语义）；`searchQuery.vaultSkipped` 与 `credentialsIncluded` 语义对齐（锁定时或未请求凭据类型时不影响解锁搜索判断）；`trashPurge`/`trashEmpty` 涉及凭据时要求解锁；`folderCreate` 显式 sensitivity、`folderUpdate` 不再接受 null 继承、`folderDelete` 改为子文件夹上提/条目回根；空笔记标题回退“无标题笔记”；`notePurgeVersions` 变为 no-op、`noteExportMarkdown`/`backupDelete` 抛 `UNSUPPORTED_OPERATION`、`backupRestore` 对非空工作区抛 `BACKUP_TARGET_NOT_EMPTY`、`credentialUpdate` 忽略 favorite。mock 保留设计走查用的额外凭据字段/自定义字段（与真实后端差异已列 G5/G6）。
- 不变语义：锁定时不暴露账号数量/详情、复制密码由后端清剪贴板（前端不经手秘密值）、AI 发送前必须预览确认（取消不发 `ai_send`）、快速捕获窗口与草稿语义、`vault_locked` 立即清空秘密表单/揭示组件并移除 `['vault',...]` 缓存。
- 文件改动范围：`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/api/events.ts`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts`、`public/frontend-report.md`；`src/api/client.ts` 对外方法名/签名未变，`types.ts`/`errors.ts` 仅沿用既有 UI DTO/错误码；组件（`src/components/`、`src/features/`、`src/stores/`）未改动；`src-tauri/` 未改动。

### 开发服务器冒烟（`VITE_API_MOCK=1 npm run dev`）
```
  VITE v5.4.21  ready in 195 ms
  ➜  Local:   http://127.0.0.1:1420/
index 200 / main 200 (len 2314)
```

## 6. 界面验收评审第 1 轮修复记录（R1–R11）

### 6.1 逐条处理结果

| 编号 | 处理结果 | 改动文件 |
|---|---|---|
| R1 AI 预览不是真实出站内容 | 已完成。`AiPrepareResult` 改为 `messages[{role,content}]`、`totalChars`、`warnings`、`fieldNames`；`tauriClient.aiPrepare` 直接使用 `ai_preview_create` 返回的 `messages`、`totalChars`、`warnings`，删除 `note_get` 拼 payload 逻辑（不再调用 `note_get`）；`AiSendPreview` 按 role 分段展示后端原文（可滚动 `pre` 区域），显示总字符数与 warnings；mockClient 同步生成同样形状的 messages/totalChars/warnings。测试断言 `ai_preview_create` 后不再发生 `note_get`，并展示原文/角色/字符数/警告。 | `src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/components/AiSendPreview.tsx`、`src/i18n/zh-CN.ts`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts`、`src/components/AiSendPreview.test.tsx` |
| R2 私人笔记同意前声明 allowPrivate=true | 已完成。删除自动重试：`aiPrepare` 收到 `AI_PRIVATE_CONSENT_REQUIRED` 直接抛给界面（`call` 不映射该码），mock 在私人笔记且 `allowPrivate=false` 时同样抛 `AI_PRIVATE_CONSENT_REQUIRED`；`AiSendPreview` 显示“这是私人笔记，本次需要单独授权”与勾选框，未勾选时发送禁用，勾选后才调用 `aiPrepare(allowPrivate=true)` 获取真实预览。补单测：`AiSendPreview.test.tsx` 断言勾选前 `aiPrepare` 从未收到 `allowPrivate:true`；`tauriClient.test.ts` 断言同意前 `invoke` 中只有一次 `ai_preview_create` 且 `allowPrivate:false`、不存在任何 `request.allowPrivate===true` 的 invoke。 | `src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/components/AiSendPreview.tsx`、`src/components/AiSendPreview.test.tsx`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts` |
| R3 转安全备注后原笔记明文残留 | 已完成。安全备注创建成功后改为 `itemTrash`（`note_delete` 移入回收站）→ `trashPurge`（`trash_purge` 永久删除），两步失败时持久错误 Toast 提示到回收站手动永久删除；删除 `notePurgeVersions` 的接口/适配/mock 空实现及调用；确认弹窗、转入横幅、成功 Toast 文案均写明“原笔记及其历史版本会被永久删除”。**后端清理核对（只读，未改 `src-tauri/`）**：`trash.rs::purge_items_internal` 执行 `DELETE FROM items WHERE id=?`，`migrations/0001_init.sql` 中 `notes.item_id` 与 `note_versions.item_id` 均为 `REFERENCES items(id) ON DELETE CASCADE`，`db.rs` 连接初始化 `PRAGMA foreign_keys=ON`，因此 `trash_purge` 会级联删除原笔记及其全部历史版本（附件/关联也级联清理）。 | `src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/features/vault/CredentialEditor.tsx`、`src/i18n/zh-CN.ts` |
| R4 恢复备份文案与后端不符 | 已完成。`RestoreDialog` 去掉 backupId“另存”承诺；步骤 2 标题、警告与说明改为“只能恢复到空工作区；当前工作区有数据时请先用恢复演练核对，或在新工作区/干净设备恢复；当前工作区不会被修改”；完成/失败文案同步调整。 | `src/features/settings/sections/BackupSection.tsx`、`src/i18n/zh-CN.ts` |
| R5 文件夹删除文案与后端不符 | 已完成。确认弹窗改为“其中的 {count} 个条目将移到根目录，子文件夹会上移一级”；空文件夹文案同步写明子文件夹上移；与适配层/mock 的 `folder_delete` 语义一致。 | `src/i18n/zh-CN.ts` |
| R6 导出范围与预览不一致 | 已完成。`ExportScope` 改为 `{includePrivateItemIds}`；`tauriClient`/`mockClient` 的 `export_preview` 只传 `includePrivateItemIds`，预览数字直接采用后端计划（全部普通条目 + 已勾选私人条目，含 `excludedPrivateCount`）。`DataSection` 重写：普通笔记/软件固定全部导出（仅展示后端计划条目数，无普通文件夹勾选）；私人笔记、私人软件按文件夹 `<details>` 展开为逐条复选框（分页读取至多 20×200 条）；导出目录说明“必须为空或不存在”，选择位置后展示实际目标路径；默认“在所选位置新建子文件夹”（`personal-workspace-export-YYYYMMDD-HHmm`），可关闭并提示非空风险；子文件夹名必填校验；预览错误展示错误状态；导出失败原样显示后端错误（含 `EXPORT_TARGET_NOT_EMPTY`）。 | `src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts`、`src/features/settings/sections/DataSection.tsx`、`src/i18n/zh-CN.ts` |
| R7 保险库字段静默丢失 | 已完成。`ApiClient` 新增只读 `capabilities`；`tauriClient` 为 `{credentialExtraFields:false, credentialCustomFields:false, credentialFavorite:false, credentialSoftwareAssociation:false}`，`mockClient` 全为 true。`CredentialEditor` 与 `CredentialDraftPage` 据能力隐藏：Wi‑Fi 加密方式、服务器主机/端口（并入登录网址：服务器类型在 Tauri 下显示“登录网址”输入并提示如 `ssh://host:22`，保存写入 `loginUrl`；`host/port` 不再显示与提交）、许可证版本/到期日、API Key 名称、非秘密/自定义字段整段、编辑页收藏星标、许可证的软件关联下拉；显示“当前版本仅支持保存……”提示；`buildPayload` 在能力关闭时也不提交这些字段。mock 保留原有额外字段以支持浏览器走查。 | `src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/features/vault/CredentialEditor.tsx`、`src/features/vault/CredentialDraftPage.tsx`、`src/features/vault/vaultFields.ts`、`src/i18n/zh-CN.ts` |
| R8 新建关联账号后未建立关联 | 已完成。`CredentialEditor` 创建成功后在 `metaPayload.softwareId`（或 URL `softwareId` 且预填尚未生效时）调用 `item_link_add`（`fromId=softwareId, toId=新凭据 id, relation='related_credential'`），随后失效 links 与 software 详情缓存；失败时持久错误 Toast 并保留成功提示/继续跳转；若预填已生效且用户主动清空软件选择则不通过 URL 强行关联。mock 创建时已有自动关联且 `linkAdd` 去重。 | `src/features/vault/CredentialEditor.tsx`、`src/i18n/zh-CN.ts`、`src/api/tauriClient.test.ts`（关联 relation 断言） |
| R9 AI 建议应用未走 ai_apply_suggestion | 已完成。新增 `ApiClient.aiApplySuggestion`（请求 `suggestionId/itemId/baseVersion/title/appendSummary/appendTodos/addTags`；响应 `itemId/itemType/appliedFields/note`）；`tauriClient` 调用 `ai_apply_suggestion` 并映射返回笔记；`NoteEditor.applyAiResult` 改为按当前 feature 分解字段调用 `aiApplySuggestion`（不再调用 `noteUpdate` 标记 AI 编辑），用返回笔记刷新标题/正文/标签/版本与缓存，并保留 AI 标记展示；mock 实现同语义（纯标签应用也会 `ai_modified`/AI 标记与版本）。 | `src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/features/notes/NoteEditor.tsx`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts` |
| R10 AI 标签候选提前创建标签 | 已完成。`tauriClient.resolveTagCandidates` 改为只读 `tag_list`，缺失标签返回合成选择键 `name:<标签名>`，不再调用 `tag_create`；`mockClient.buildAiResult` 同样不创建标签；实际应用时由 `ai_apply_suggestion` 的 `addTags`（后端 `ensure_tag_by_name`）或 mock 的 `aiApplySuggestion` 才创建。测试断言发送前后标签不存在、应用后才创建。 | `src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/features/notes/NoteEditor.tsx`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts` |
| R11 初始化保险库后界面仍显示锁定 | 已完成。`tauriClient.workspaceCreate` 读取 `vault_setup` 返回的 vault 状态并在设置备份目录前调用 `useVaultStore.setStatus({locked: vaultState!=='unlocked', autoLockAt, retryAfterMs})`；mockClient `workspaceCreate` 同步把模拟状态置为已解锁并更新 store；`cachedAppStatus.workspaceExists` 继续翻转。测试断言初始化后 `useVaultStore.getState().locked === false`。 | `src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts` |

### 6.2 改动文件清单

- API 层：`src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`（`client.ts` 对外方法集合因 R3/R9 调整：删除 `notePurgeVersions`，新增 `aiApplySuggestion`、`capabilities`）
- 组件/功能：`src/components/AiSendPreview.tsx`、`src/features/notes/NoteEditor.tsx`、`src/features/vault/CredentialEditor.tsx`、`src/features/vault/CredentialDraftPage.tsx`、`src/features/vault/vaultFields.ts`、`src/features/settings/sections/BackupSection.tsx`、`src/features/settings/sections/DataSection.tsx`
- 文案：`src/i18n/zh-CN.ts`
- 测试：`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts`、`src/components/AiSendPreview.test.tsx`
- 报告：`public/frontend-report.md`
- 未修改 `src-tauri/`、`docs/`。

### 6.3 最终验证输出尾部

```
tsc --noEmit: exit 0（无输出）
npm run lint:  eslint . --ext .ts,.tsx   → LINT_EXIT=0
npm run build:
  vite v5.4.21 building for production...
  ✓ 2149 modules transformed.
  dist/index.html                     0.66 kB │ gzip:   0.35 kB
  dist/assets/index-dY0Pmtcm.css     30.38 kB │ gzip:   6.24 kB
  dist/assets/markdown-B_H7SvcZ.js  173.06 kB │ gzip:  52.89 kB
  dist/assets/zxcvbn-4D27o4l6.js    490.38 kB │ gzip: 238.63 kB
  dist/assets/editor-qRGkyORx.js    637.12 kB │ gzip: 218.76 kB
  dist/assets/index-DVl3__Fn.js     833.54 kB │ gzip: 244.83 kB
  ✓ built in 3.19s                      → BUILD_EXIT=0
npm test:
  Test Files  9 passed (9)
       Tests  43 passed (43)
    Duration  13.50s                      → TEST_EXIT=0
```

### 6.4 仍需后端补的事项

1. R3 现已用 `note_delete` + `trash_purge` 永久删除并依赖 `ON DELETE CASCADE` 清版本；若后端后续调整删除/恢复实现，请保持 `note_versions` 等子表对 `items` 的级联删除，或提供显式的清理命令，避免转保险库后明文残留。
2. R7 隐藏的字段（Wi‑Fi 加密方式、服务器主机/端口独立字段、许可证版本/到期日、API Key 名称/用途、非秘密自定义字段、收藏持久化）后端契约仍无存储列；若产品要求跨设备/真实后端保留，需要后端扩展 DTO 与表结构（服务器目前由前端并入 `loginUrl`，如 `ssh://host:port`；许可证软件关联改由 `item_link_add` 建立，不再依赖凭据字段）。
3. `credential_list` 无 kind/favorite 服务端过滤、凭据自定义秘密字段标签不返回等既有差异（见第 5 节）仍待后端补充；前端本轮未编造能力。
4. 真实 Tauri 运行时连接验证仍受环境限制（无 cargo/rustc、无 `@tauri-apps/cli`/tauri 脚本、无构建产物），R1–R11 当前通过真实契约字段核对 + 适配层/mock/组件单测验证；待具备 Rust/Tauri 工具链后建议重跑真实连接走查。

## 7. 界面验收评审第 1 轮修订（R1–R14 最终状态）

### 7.1 覆盖关系

- R1、R2、R5、R8、R9、R10、R11：保持第 6 节实现不变。
- R3、R4、R6、R7：按后端决定修订，第 6 节初版对应内容作废，以本节为准。
- R12、R13、R14：本轮新增，已全部完成。
- 未修改 `src-tauri/` 与 `docs/`（仅只读核对后端 DTO/迁移/capabilities）。

### 7.2 逐条处理结果与改动文件

| 编号 | 最终处理结果 | 改动文件 |
|---|---|---|
| R1 | 保持：`aiPrepare` 直接返回后端 `messages/totalChars/warnings/fieldNames`，不再用 `note_get` 拼预览；`AiSendPreview` 按 role 分段可滚动展示原文并显示总字符数与 warnings；mock/vitest 覆盖。 | `src/api/types.ts`、`tauriClient.ts`、`mockClient.ts`、`src/components/AiSendPreview.tsx`、`zh-CN.ts`、相关测试 |
| R2 | 保持：`AI_PRIVATE_CONSENT_REQUIRED` 不自动重试，界面勾选同意后才 `allowPrivate=true` 请求真实预览；单测断言勾选前 `invoke`/`aiPrepare` 无 `allowPrivate=true`。 | `tauriClient.ts`、`mockClient.ts`、`AiSendPreview.tsx`、`AiSendPreview.test.tsx`、`tauriClient.test.ts`、`mockClient.test.ts` |
| R3（修订） | **不再自动删除原笔记**：安全备注保存成功后仅记录非秘密的原笔记 id（内存提示映射）并 Toast 提示；原笔记保持不动。跳转到凭据详情页后显示提示条“原笔记仍以明文保存，请手动删除；旧备份中可能仍有副本。”及 `[删除原笔记]` 按钮；点击后需通过 `ConfirmDialog` 单独确认，仅调用 `itemTrash`（普通移入回收站），不自动 `trash_purge`、不自动清版本/旧备份。“一键转存并清理”类自动删除已移除；`notePurgeVersions` 空实现已删除；确认弹窗/转入横幅/保存 Toast 文案全部改为不承诺自动删除并提示旧备份副本。 | `src/features/vault/CredentialEditor.tsx`、`src/features/vault/secureNoteTransfer.ts`、`src/i18n/zh-CN.ts`、`src/api/types.ts`、`tauriClient.ts`、`mockClient.ts` |
| R4（修订） | 恢复文案明确“只能恢复到全新的空工作区（全新空目录，仅用于干净设备或全新工作区）”，有数据时先用恢复演练/新工作区；完成/失败/错误码文案同步。备份列表**隐藏删除按钮**并移除删除弹窗流程；新增“备份位置与手动清理”面板：显示备份位置、保留策略（自动保留最近 30 个）、以及如何手动删除旧备份及影响说明。 | `src/features/settings/sections/BackupSection.tsx`、`src/i18n/zh-CN.ts` |
| R5 | 保持：文件夹删除确认文案改为“条目移到根目录，子文件夹会上移一级”。 | `src/i18n/zh-CN.ts` |
| R6（修订） | **按范围导出**：`ExportScope` 改为 `{kind:'allOrdinary'} | {kind:'folder',folderId} | {kind:'items',itemIds}`，`includePrivateItemIds` 独立列为请求字段。`tauriClient` 将 scope 原样发给 `export_preview`（`export_run` 绑定返回的 `planId`）；以原始 invoke 捕获错误：遇到旧后端拒绝 `scope` 字段（`INVALID_REQUEST`/`UNSUPPORTED_OPERATION`，或范围相关校验错误）抛 `EXPORT_SCOPE_UNSUPPORTED`，**绝不回退到不带 scope 的调用**。`DataSection` 重写：必须显式选择范围——全部普通条目（需再勾选确认）、某个文件夹（下拉）、单条（下拉笔记/软件）；私人条目按所选范围过滤后按文件夹展开逐条勾选授权（默认不勾选）；预览以 `export_preview` 返回为准；预览返回 `EXPORT_SCOPE_UNSUPPORTED` 时禁用全部范围选项并显示原因；目录仍要求空/不存在，默认在所选位置新建子文件夹。**单篇笔记导出 Markdown** 改走 `export_preview(scope:{kind:'items',itemIds:[id]})` + `export_run`（不再抛 `UNSUPPORTED_OPERATION`）：`noteExportMarkdown(id,targetDir,includePrivate?)`；`NoteEditor` 点击后先选目录并默认新建子文件夹，弹窗确认目标路径/范围/私人笔记单独授权后才导出。mockClient 同步支持全部 scope 与私人逐项授权。 | `src/api/types.ts`、`tauriClient.ts`、`mockClient.ts`、`tauriClient.test.ts`、`mockClient.test.ts`、`src/features/settings/sections/DataSection.tsx`、`src/features/notes/NoteEditor.tsx`、`src/i18n/zh-CN.ts` |
| R7（修订确认） | 保持并确认：`tauriClient.capabilities` 真实模式 `credentialExtraFields=false / credentialCustomFields=false / credentialFavorite=false / credentialSoftwareAssociation=false`（mock 全为 true）；Tauri 下隐藏 Wi‑Fi 加密方式、服务器 host/port（并入登录网址，如 `ssh://host:22`）、许可证版本/到期日、API Key 名称、自定义字段整段、**收藏星标按钮**、许可证软件关联下拉；显示能力限制提示。mock 保留额外字段供走查。 | `src/api/types.ts`、`tauriClient.ts`、`mockClient.ts`、`CredentialEditor.tsx`、`CredentialDraftPage.tsx`、`vaultFields.ts`、`zh-CN.ts` |
| R8 | 保持：新建关联账号创建成功后调用 `item_link_add`（`related_credential`）建立软件-凭据关联并失效缓存；用户主动清空选择时不按 URL 强行关联。 | `src/features/vault/CredentialEditor.tsx`、`zh-CN.ts`、`tauriClient.test.ts` |
| R9 | 保持：AI 应用改走 `ai_apply_suggestion`（`suggestionId/itemId/baseVersion/title/appendSummary/appendTodos/addTags`），返回笔记刷新本地状态并记录 AI 标记；不再以 `noteUpdate` 假装 AI 编辑。 | `types.ts`、`tauriClient.ts`、`mockClient.ts`、`NoteEditor.tsx`、相关测试 |
| R10 | 保持：AI 标签候选只读 `tag_list`（缺失用 `name:` 合成键），不在发送阶段 `tag_create`；应用时由 `ai_apply_suggestion`（后端）或 mock apply 创建缺失标签。 | `tauriClient.ts`、`mockClient.ts`、`NoteEditor.tsx`、相关测试 |
| R11 | 保持：`workspaceCreate` 按 `vault_setup` 返回状态更新 `useVaultStore`（tauri 与 mock），初始化后界面不再显示锁定。 | `tauriClient.ts`、`mockClient.ts`、相关测试 |
| R12 | 已完成。`package.json` 增加 `scripts.tauri = "tauri"`；`devDependencies` 增加 `@tauri-apps/cli`（实际范围 `^2.13.1`）；`dependencies` 增加 `@tauri-apps/plugin-dialog`（`^2.9.0`）与 `@tauri-apps/plugin-opener`（`^2.7.3`）；`package-lock.json` 已由 npm 更新。实际锁定版本：`@tauri-apps/api 2.13.0`、`@tauri-apps/cli 2.13.1`、`@tauri-apps/plugin-dialog 2.9.0`、`@tauri-apps/plugin-opener 2.7.3`。`npm run tauri -- --version` → `tauri-cli 2.13.1`（exit 0）；`npm run tauri -- info` 识别到 JS/后端插件版本，但本机仍无 Rust 工具链（`rustup: not installed` / `Rust toolchain: couldn't be detected`）。 | `package.json`、`package-lock.json` |
| R13 | 已完成。`tauriClient` 改用插件 JS API：`@tauri-apps/plugin-opener` 的 `openUrl`、`revealItemInDir`；`@tauri-apps/plugin-dialog` 的 `open`；删除所有手写 `invoke('plugin:...')`。`openExternal` 在调用插件前用 `new URL` 只允许 `http:`/`https:`，其余协议/非法 URL 直接抛 `ApiError(EXTERNAL_URL_BLOCKED)`；`openFolder` 校验非空后调用 `revealItemInDir`（未提供受限目录打开能力前只定位）；`pickFile/pickDir` 用 dialog `open`；用户取消返回 null，插件失败抛 `UNSUPPORTED_OPERATION`，无 mock 回退。捕获窗口（`src/features/capture`）不引用这些能力。测试 mock 插件模块验证协议拒绝、参数、取消、失败与未调用 `plugin:*` invoke。 | `src/api/tauriClient.ts`、`src/api/errors.ts`、`src/api/tauriClient.test.ts`、`src/i18n/zh-CN.ts` |
| R14 | 已完成。确认私人 AI 授权勾选框默认不勾选（`AiSendPreview.test.tsx` 断言 `not.toBeChecked()` 且勾选前无 `allowPrivate=true`）。确认不会降级 mock：`client.ts` 仅在非 Tauri 运行时或 `VITE_API_MOCK=1` 选 mockClient，运行期无任何失败回退；新增 `src/api/client.test.ts`：Tauri 运行时 `api === tauriClient`，IPC 失败抛 `ApiError` 且 `mockClient` spy 未被调用；`tauriClient.test.ts` 中插件/后端失败均抛 `ApiError`。 | `src/api/client.test.ts`（新增）、`src/components/AiSendPreview.test.tsx`、`src/api/tauriClient.test.ts` |

### 7.3 改动文件清单（本轮修订）

- `package.json`、`package-lock.json`
- `src/api/types.ts`、`src/api/errors.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`
- `src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts`、`src/api/client.test.ts`（新增）
- `src/components/AiSendPreview.test.tsx`
- `src/features/vault/CredentialEditor.tsx`、`src/features/vault/secureNoteTransfer.ts`
- `src/features/settings/sections/BackupSection.tsx`、`src/features/settings/sections/DataSection.tsx`
- `src/features/notes/NoteEditor.tsx`
- `src/i18n/zh-CN.ts`
- `public/frontend-report.md`
- 未修改 `src-tauri/`、`docs/`。

### 7.4 最终验证输出尾部

```
tsc --noEmit: exit 0（无输出）
npm run lint:
> eslint . --ext .ts,.tsx
LINT_EXIT=0

npm run build:
> tsc --noEmit && vite build
vite v5.4.21 building for production...
transforming...
✓ 2151 modules transformed.
dist/index.html                     0.66 kB │ gzip:   0.35 kB
dist/assets/index-dY0Pmtcm.css     30.38 kB │ gzip:   6.24 kB
dist/assets/markdown-B_H7SvcZ.js  173.06 kB │ gzip:  52.89 kB
dist/assets/zxcvbn-4D27o4l6.js    490.38 kB │ gzip: 238.63 kB
dist/assets/editor-qRGkyORx.js    637.12 kB │ gzip: 218.76 kB
dist/assets/index-B_765trJ.js     844.87 kB │ gzip: 248.30 kB
✓ built in 3.16s
BUILD_EXIT=0

npm test:
 Test Files  10 passed (10)
      Tests  47 passed (47)
   Start at  01:09:08
   Duration  14.82s
TEST_EXIT=0

npm run tauri -- --version:
tauri-cli 2.13.1
@tauri-apps/api 2.13.0 / @tauri-apps/cli 2.13.1 / @tauri-apps/plugin-dialog 2.9.0 / @tauri-apps/plugin-opener 2.7.3
```

### 7.5 仍需后端补的事项

1. **R6 导出范围契约尚未落到 Rust DTO**：当前 `src-tauri/src/dto.rs::ExportPreviewRequest` 仍只有 `include_private_item_ids`（无 `scope`）；前端已按 `scope:{kind:'allOrdinary'|'folder'|'items'}` 发送，并在旧后端返回 `INVALID_REQUEST`/`UNSUPPORTED_OPERATION` 时抛 `EXPORT_SCOPE_UNSUPPORTED`、禁用全部范围选项并说明原因（不会退回全量导出）。后端需按约定新增可选 `scope` 并在 `export_run` 绑定该 planId 的计划范围；契约就绪后前端无需改请求形状（如最终字段名/枚举不同需同步适配器）。
2. **R3 修订要求后端确认后续**：本轮不自动 `trash_purge`、不自动清版本；原笔记及历史版本/旧备份副本在用户手动操作前会继续以明文存在，这是按本轮决定的有意行为。若后续要提供“永久清理原笔记/版本”按钮，需要后端提供确认会清版本历史的显式命令或书面确认，再在确认弹窗中接回。
3. **R7 字段后移**：Wi‑Fi 加密方式、服务器独立 host/port、许可证版本/到期日、API Key 名称/用途、非秘密自定义字段、收藏持久化真实后端仍无字段；真实模式已隐藏（`credentialFavorite=false` 等）。后端补 `favorite` 后可先翻转 `capabilities.credentialFavorite` 再恢复星标按钮；其余字段待契约扩展后恢复。
4. **R4 单备份删除/恢复**：后端仍无单备份删除命令（UI 已隐藏删除并给出备份位置/最近 30 个保留策略/手动清理说明）；恢复仍只允许全新空工作区/空目录。
5. **R13 能力文件权限**：只读核对 `src-tauri/Cargo.toml`/`lib.rs` 已接入 `tauri-plugin-dialog` 与 `tauri-plugin-opener`，`src-tauri/capabilities/default.json` 已含 `dialog:allow-open`、`opener:allow-open-url`（仅 http/https）与受限 `opener:allow-open-path`；但未列出 `revealItemInDir` 所需的 `opener:allow-reveal-item-in-dir` 权限，真实环境调用 `revealItemInDir` 可能被拒绝。请后端补该权限，或提供受限目录打开命令/能力后再让前端 `openFolder` 切换到对应 API（快速捕获窗口 `capture.json` 仍仅 core，不使用这些能力）。
6. **运行时验证限制**：`npm run tauri -- info` 确认本机 `rustup`/Rust 工具链缺失，无法执行 `tauri dev`/`tauri build` 或真实 IPC 连接验证；当前验证为契约/DTO 只读核对 + 适配层（mock invoke/plugin）+ 组件/客户端单测 + 构建。未修改 `src-tauri/` 与 `docs/`。

## 8. 第 3–5 轮：按后端修复补齐剩余缺口（F1–F6 / K1–K5 / C1–C5）

### 8.1 逐条处理结果与改动文件

| 编号 | 处理结果 | 改动文件 |
|---|---|---|
| **F1 凭据收藏** | 已完成。`tauriClient.capabilities.credentialFavorite` 改为 `true`（真实模式收藏星标按钮显示）；`credentialCreate` / `credentialUpdate` / `credentialCompleteDraft` 在请求提供 `favorite` 时透传（`false` 也透传）；`credentialList` 将 `favorite` 作为 `credential_list` 请求字段（`favorite !== undefined` 时发送 true/false），删除对单页结果的本地 `favorite` 过滤；锁定时仍由后端返回 `VAULT_LOCKED` 并原样抛出。mock 同步：`credentialUpdate` 持久化 favorite（含历史记录字段 key）、`credentialList` 支持精确 true/false 过滤。单测：`tauriClient.test.ts` 新增“favorite 透传 create/update/complete_draft + credential_list 后端参数 + 本地不过滤 + VAULT_LOCKED”用例；`mockClient.test.ts` 验证更新/创建/列表筛选。 | `src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts` |
| **F2 backupNow 字段映射** | 已完成。新增 `BackendBackupCreateResponse`（`backupId/createdAt/kind/fileName/filePath/sizeBytes/sha256/verified`）；`backupNow` 改为读 `backupId`、`verified: res.verified`（不再硬写 true），映射 `kind/fileName/filePath/sha256`；`BackupRecord.schemaVersion` 改为可选，`backup_create` 不再伪造 `schemaVersion` 与 `verificationMessage`；`backup_list` 直接使用后端 `schemaVersion`（去掉 `?? 1` 兜底）。mock `backupNow` 同步不返回 `schemaVersion`。单测覆盖 `backup_create` 字段映射（含 `verified:false` 且无 `schemaVersion`）。 | `src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts` |
| **F3 backupRestore** | 已完成。删除 `BackupRestoreResult.safetyBackupId` 及硬编码 `safetyBackupId: ''`；`tauriClient.backupRestore` 读取 `backup_restore_finalize` 的 `restored` 返回 `{ok: res.restored !== false}`，失败时取消预览并抛归一化错误，不产生安全备份。恢复界面文案明确“只能恢复到新建的空工作区（全新的空目录，仅用于干净设备或全新工作区）”，说明失败不改当前数据、不产生安全备份；`RestoreDialog` 对 `BACKUP_TARGET_NOT_EMPTY` 显示专用提示（`settings.backup.restoreTargetNotEmpty`），其他错误走通用失败提示。单测覆盖 finalize 成功 `{ok:true}`（无 `safetyBackupId`）与 `BACKUP_TARGET_NOT_EMPTY` 失败。 | `src/api/types.ts`、`src/api/tauriClient.ts`、`src/features/settings/sections/BackupSection.tsx`、`src/i18n/zh-CN.ts`、`src/api/tauriClient.test.ts` |
| **F4 恢复演练** | 已完成。`BackupDrillResult` 改为直接映射 `backup_restore_preview`：`counts{notes,software,credentials,attachments,versions,tags,folders}`、`attachmentsVerified`、`vaultPresent`、`totalBytes`、`warnings`；删除固定 `linksCount: 0`、伪造的 `cipherIntegrity` 与 steps 结果字段（运行中进度标签保留）。`DrillDialog` 展示各项 counts、总大小、附件校验（来自 `attachmentsVerified`）、是否含保险库，以及 `warnings` 逐条列表（无警告显示“无”）；不再显示“关联数”或伪造的密文/步骤结果。mock `backupDrill` 按真实计数（含 versions/tags/folders）与旧 schema warning 模拟。测试覆盖 counts、attachmentsVerified、warnings 且无 `linksCount`。 | `src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/features/settings/sections/BackupSection.tsx`、`src/i18n/zh-CN.ts`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts` |
| **F5 复核导出** | 已完成并修正执行绑定：`export_preview` 发送 `scope`（`allOrdinary` / `folder+folderId` / `items+itemIds`）+ `includePrivateItemIds`；`ExportPreviewResult` 返回 `planId/expiresAt`，`ExportRunRequest` 改为 `{planId,targetDir}`；`DataSection` 用预览返回的 `planId` 调用 `export_run`（不再在导出时重新生成计划），成功后刷新预览，遇到 `EXPORT_PLAN_STALE`/`EXPORT_PLAN_NOT_FOUND` 自动重取预览并提示重新预览。界面范围文案明确“某个文件夹（仅当前文件夹，不递归）”，下方提示“仅导出该文件夹当前层级的条目，不包含子文件夹”。单篇 Markdown 继续走 `export_preview(scope:{kind:'items',itemIds:[id]})` + `export_run`。新增中文错误映射：`EXPORT_SCOPE_INVALID`（范围无效/越界）、`EXPORT_PLAN_NOT_FOUND`（不存在或过期，请重新预览）、`EXPORT_PLAN_STALE`（内容变更，请重新预览）。旧后端兜底 `EXPORT_SCOPE_UNSUPPORTED` 已移除：后端已实现并强制校验 scope，无效范围直接返回 `EXPORT_SCOPE_INVALID`，适配层不回退、不扩大范围。mock 增加 10 分钟 plan 存储、消费即删、缺失/过期 `EXPORT_PLAN_NOT_FOUND`、条目版本变化 `EXPORT_PLAN_STALE`。 | `src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/api/errors.ts`、`src/features/settings/sections/DataSection.tsx`、`src/i18n/zh-CN.ts`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts` |
| **F6 复核插件调用** | 已完成复核并增强错误。`openExternal` 使用 `@tauri-apps/plugin-opener` 的 `openUrl`（调用前仅允许 `http:`/`https:`，其余抛 `EXTERNAL_URL_BLOCKED`）；`openFolder` 使用 `revealItemInDir` 定位；`pickFile`/`pickDir` 使用 `@tauri-apps/plugin-dialog` 的 `open`；未使用任何手写 `invoke('plugin:...')`。新增 `pluginFailure` 分类：插件错误含 `not allowed/denied/permission/forbidden/scope/不允许/权限` 时抛 `PLUGIN_PERMISSION_DENIED`（中文提示“操作被系统权限拒绝：请确认在主窗口操作，并检查应用的 dialog/opener 权限配置。”），其他失败抛 `UNSUPPORTED_OPERATION`；所有方法只抛 `ApiError`，不降级 mock。UI 各调用点（NoteEditor、DataSection、BackupSection、Onboarding、SoftwareEditorPage）均捕获并展示 `errorMessage`。测试覆盖 http/https 允许、非法协议拒绝、`revealItemInDir`/dialog 参数、用户取消返回 null、普通失败与权限拒绝错误码，以及未调用 `plugin:*` invoke。 | `src/api/tauriClient.ts`、`src/api/errors.ts`、`src/api/tauriClient.test.ts`、`src/i18n/zh-CN.ts` |

**本轮改动文件汇总**：`src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/api/errors.ts`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts`、`src/features/settings/sections/DataSection.tsx`、`src/features/settings/sections/BackupSection.tsx`、`src/i18n/zh-CN.ts`、`public/frontend-report.md`。未修改 `src-tauri/`、`docs/`、`package.json`/锁文件。

### 8.2 最终验证输出尾部

```
tsc --noEmit: exit 0（无输出）
npm run lint:
> eslint . --ext .ts,.tsx
LINT_EXIT=0

npm run build:
> tsc --noEmit && vite build
vite v5.4.21 building for production...
transforming...
✓ 2151 modules transformed.
dist/index.html                     0.66 kB │ gzip:   0.35 kB
dist/assets/index-dY0Pmtcm.css     30.38 kB │ gzip:   6.24 kB
dist/assets/markdown-B_H7SvcZ.js  173.06 kB │ gzip:  52.89 kB
dist/assets/zxcvbn-4D27o4l6.js    490.38 kB │ gzip: 238.63 kB
dist/assets/editor-qRGkyORx.js    637.12 kB │ gzip: 218.76 kB
dist/assets/index-DUDLTLl4.js     850.64 kB │ gzip: 250.10 kB
✓ built in 3.20s
BUILD_EXIT=0

npm test:
 Test Files  12 passed (12)
      Tests  56 passed (56)
   Start at  10:46:53
   Duration  19.37s
TEST_EXIT=0
```

### 8.3 历史差异记录与后续解决状态

> 本节保留第 3 轮早期评审时的问题记录；其中权限和类型映射问题已由后端第 2 轮修复及前端第 5 轮适配解决。当前状态以第 8.6/8.7 节及 `docs/后端接口契约.md` 第 9.8 节为准。

1. **插件 API 文档差异（已解决）**：早期接口契约曾记录原始 `invoke` 调用；当前使用 `@tauri-apps/plugin-dialog` 与 `@tauri-apps/plugin-opener` 的 JS API。后端 capability 仅向 main 授权，capture 仍隔离。
2. **文件定位权限（已解决，尚未真机验证）**：main capability 已加入 `opener:allow-reveal-item-in-dir` 命令权限；capture 仅 `core:default`。真实 Tauri 权限行为仍待 Windows 联调。
3. **凭据类型筛选（已解决，尚未真机验证）**：后端提供可选 `kind` 并在分页前筛选；真实模式直接使用六种后端类型，全部类型省略字段，不做多对一映射或当前页本地过滤。
4. **保留的非阻断差异**：导出预览不展示全部排除计数；单个备份删除没有后端命令，界面不提供删除按钮。

### 8.4 真实 Tauri 未测项（明确列出）

本机仍无 `rustup`/Rust 工具链（`npm run tauri -- info` 已确认），无法运行 `npm run tauri dev`/`tauri build` 或真实 IPC；以下仅通过契约/DTO 只读核对、适配层 mock 单测与构建验证，**未在真实 Tauri 运行时测试**：

1. **F1**：真实 `credential_create/update/complete_draft` 持久化 `favorite`、`credential_list` 服务端 `favorite=true/false` 过滤与分页 total，以及锁定时真实 `VAULT_LOCKED` 响应；界面星标切换后的真实刷新。
2. **F2**：真实 `backup_create` 返回字段（`backupId/fileName/filePath/sha256/verified`）与备份列表刷新后的展示；后端当前实现 `verified` 恒 true，若未来返回 false，UI 展示路径未实测。
3. **F3**：真实 `backup_restore_finalize` 在全新空工作区的成功切换，以及非空工作区返回 `BACKUP_TARGET_NOT_EMPTY` 时 RestoreDialog 专用提示与“不改数据、不产生安全备份”的实际表现。
4. **F4**：真实 `backup_restore_preview` 的 counts（notes/software/credentials/attachments/versions/tags/folders）、`warnings`、`attachmentsVerified`、`vaultPresent`、`totalBytes` 渲染，以及演练取消后的隔离目录清理。
5. **F5**：真实后端 `export_preview` 的 scope 校验（folder 不递归、items 越界/私人越界 `EXPORT_SCOPE_INVALID`）、`export_run` 绑定 planId 的 `EXPORT_PLAN_STALE`/`EXPORT_PLAN_NOT_FOUND` 提示与重新预览流程、单篇 Markdown 实际输出（`notes/<id>.md` + 附件 + software.json + manifest）及目标目录空目录约束。
6. **F6**：真实 Tauri 下 dialog/opener 插件的权限允许与拒绝行为（特别是 `openUrl` 仅 http/https、`revealItemInDir` 的权限是否已配置、`capture` 窗口不继承权限）；当前只验证了 JS API 参数、错误分类与不降级。
7. **其他**：真实 SQLite/DPAPI/剪贴板/备份加密/导出文件系统写入等运行时行为未实测。
8. **K1–K5**：`dto.rs`/契约 4.7 现已包含 `kind` 字段，但真实 Tauri 下的 `credential_list` 类型筛选（第 5 轮起按后端 6 种值 1:1 直接发送）、服务端先筛选后分页与 `total`/`offset`/`limit` 实际返回、类型+收藏组合筛选、真实网络延迟下切换筛选/清空筛选回第一页的 UI 交互未实测；当前通过适配层 mock invoke 单测、mockClient 单测与 jsdom 组件单测验证。
9. **C1–C5**：真实 Tauri 下 6 种后端类型的列表侧栏/新建/编辑/详情、`login`/`other` 字段集渲染、旧记录未知类型值的真实后端返回与编辑回传、以及“无法单独筛选网站/应用/Wi-Fi”的真实界面表现未实测（无 Rust 工具链，无法运行 `tauri dev/build`）；当前由适配层 mock invoke 单测、mockClient 单测与 jsdom 组件单测验证。

### 8.5 第 4 轮：凭据列表类型筛选服务端化（K1–K5）

> 注：第 5 轮已改为真实模式后端 6 种类型 1:1 对应并删除 `toBackendCredentialKind` 多对一映射；以下 K1–K5 中涉及 UI→后端映射的旧描述已被 8.6 覆盖（字段名 `kind`、后端 `total` 分页、筛选请求参数与 mock 先筛选后分页仍有效）。

#### 字段名核对结论

- 开工前首次读取时，`src-tauri/src/dto.rs::CredentialListRequest` 与 `docs/后端接口契约.md` 4.7 节尚无类型筛选字段；随后后端已更新：`dto.rs` 现包含 `pub kind: Option<CredentialKind>`，契约 4.7 节现包含 `kind?: CredentialKind`（注释取值 `login|api_key|server|license|secure_note|other`；`folderId/tagId/status/kind/favorite` 同一 WHERE，先过滤再 `ORDER BY updated_at DESC,id DESC` 分页，`COUNT(*)` 与分页 SELECT 同条件，响应仍为 `{items,total,limit,offset}`）。**字段名已与 dto.rs 核对一致：`kind`（不是 `credentialKind`）**。
- 历史第 4 轮验证记录已由第 5 轮最终适配取代；当前真实模式 1:1 发送六种后端 CredentialKind，全部类型省略 `kind`，以第 8.6 节为准。
- `CredentialListResponse` 实际字段为 `{items,total,limit,offset}`；前端 `CredentialListResult` 新增 `total`，分页与总数均使用后端 `total`，不使用本地过滤后长度。

#### K1–K5 处理结果与改动文件

| 编号 | 处理结果 | 改动文件 |
|---|---|---|
| **K1** | `tauriClient.credentialList` 将类型筛选作为 `credential_list` 请求字段 `kind` 发送（字段名已与 dto.rs/契约 4.7 核对一致），并按既有映射将 UI `CredentialKind` 转为后端枚举（`website/app→login`、`wifi→other`、`api→api_key`、其余原样）；`kind` 未定义（“全部类型”）时省略该字段；删除对当前页结果的本地 `kind` 过滤（也保留 `favorite` 透传与 `VAULT_LOCKED` 透传）。 | `src/api/tauriClient.ts` |
| **K2** | `CredentialListResult` 新增 `total: number`；`tauriClient.credentialList` 读取 `CredentialListResponse.total` 计算 `nextCursor` 并返回 `total`（不再用 `items.length`/本地过滤后长度）；`VaultPage` 分页条显示后端 `total` 与总页数，下一页依据后端 `nextCursor`。 | `src/api/types.ts`、`src/api/tauriClient.ts`、`src/features/vault/VaultPage.tsx` |
| **K3** | `VaultPage` 增加分页状态（`PAGE_SIZE=50`，cursor 为偏移量字符串）与“上一页/下一页 + 第 x / y 页（共 n 条）”控件；所有筛选切换（类型、收藏、文件夹、草稿、清空/全部、空状态“全部”）统一通过 `applyFilter` 重置 `page=0`，即回到第一页；当前页超出后端总数时自动回第一页。 | `src/features/vault/VaultPage.tsx`、`src/i18n/zh-CN.ts` |
| **K4** | `mockClient.credentialList` 改为**先筛选（folder/kind/favorite/tag）再按 `limit`/`offset` 分页**，返回筛选后的 `total` 与 `nextCursor`（按 `updatedAt DESC, id DESC` 排序，默认 limit 50、最大 200），与后端行为一致。 | `src/api/mockClient.ts` |
| **K5** | 新增/扩展针对性测试：① `mockClient.test.ts`：先创建 2 个 WiFi + 2 个更新网站，未筛选 limit=2 第一页只有网站、WiFi 在第二页；`kind='wifi'` 后第一页即看到两个 WiFi 且 `total` 为筛选后总数；`kind='wifi'+favorite=true` 组合只返回收藏 WiFi 且 total=1；清空筛选恢复第一页与全部总数。② `tauriClient.test.ts`：验证 UI `kind` 映射到后端 `kind`（`api→api_key`、`wifi→other`、`app→login`）、`kind`/`favorite` 组合请求参数、全部类型请求不带 `kind`/`favorite`、第二页匹配项筛选后 offset 0 返回、`total` 来自后端响应（返回 total=5/items=1 时 nextCursor='2'）、以及后端返回不匹配 kind 的行不被本地过滤。③ 新增 `VaultPage.pagination.test.tsx`（jsdom）：点击下一页后切换 WiFi 类型、收藏、清空“全部”时 `credentialList` 均回到 `cursor: undefined` 第一页且参数正确。 | `src/api/mockClient.test.ts`、`src/api/tauriClient.test.ts`、`src/features/vault/VaultPage.pagination.test.tsx`（新增） |

**本轮改动文件**：`src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts`、`src/features/vault/VaultPage.tsx`、`src/features/vault/VaultPage.pagination.test.tsx`（新增）、`src/i18n/zh-CN.ts`、`public/frontend-report.md`。未修改 `src-tauri/`、`docs/`、`package.json`/锁文件。

#### 静态或单测已验证 vs 真实 Tauri 未测

**静态或单测已验证**：

- `tsc --noEmit`、`npm run lint`、`npm run build`、`npm test` 全绿（见 8.2 最新输出尾部：11 文件 51 用例）。
- 历史第 4 轮验证记录已由第 5 轮最终适配取代；当前真实模式 1:1 发送六种后端 CredentialKind，全部类型省略 `kind`，以第 8.6 节为准。
- mockClient：筛选先于分页、筛选后 total、第二页匹配项筛选后第一页可见、组合筛选、清空筛选回第一页。
- VaultPage（jsdom + mocked api）：分页控件、下一页 cursor=offset 字符串、切换类型/收藏/清空筛选均重置到第一页。

**真实 Tauri 未测**：

- `dto.rs`/契约 4.7 现已包含 `kind`（`Option<CredentialKind>`），但真实 Tauri 下的类型筛选映射（尤其 `website/app→login`、`wifi→other`、`api→api_key` 与响应回映射）、`deny_unknown_fields` 兼容性和真实 SQLite 查询未实测；字段名已静态核对为 `kind`。
- 真实 SQLite 下 `credential_list` 的筛选 SQL、分页排序、`total/limit/offset` 实际返回，以及真实数据量下的页面切换/筛选刷新行为未实测。
- 真实 `VAULT_LOCKED`、网络延迟/失败下分页与筛选的 UI 表现未实测；jsdom 组件测试使用 mocked api，不代表真实 Tauri IPC。
- 其他真实运行时能力（SQLite/DPAPI/剪贴板/备份加密/导出/插件权限）仍未实测（见 8.4）。

### 8.6 第 5 轮：真实模式凭据类型与后端 6 种 CredentialKind 一一对应（C1–C5）

#### 结论与显示名

- 真实模式（`tauriClient.capabilities.credentialKinds`）只提供后端 6 种类型：`login`、`api_key`、`server`、`license`、`secure_note`、`other`，与 `docs/后端接口契约.md` 4.7 的后端 `CredentialKind` 一一对应；mock 模式保留 7 种 UI 类型（`website/app/wifi/api/server/license/secure_note`）用于浏览器走查。
- 显示名（zh-CN）：`login` =「登录账号（网站和应用）」；`other` =「其他（含 Wi-Fi）」；`api_key` =「API 与令牌」；`server` =「服务器」；`license` =「许可证」；`secure_note` =「安全备注」。`other` 不再显示成 `Wi-Fi`。
- **首版真实模式无法单独筛选网站、应用或 Wi-Fi**：`login` 合并覆盖网站和应用，`other` 包含 Wi-Fi（按产品/后端约定显示为“其他（含 Wi-Fi）”）；真实模式侧栏/新建/编辑不再提供 `website`、`app`、`wifi` 单独类型，也无法单独筛选它们。旧记录若保留 `website/app/wifi` 或其他未知原始值，界面按原值保留并显示原值，不做猜测、不批量改写。
- 已删除 `tauriClient` 的 `toBackendCredentialKind` / `mapCredentialKind` 多对一映射：真实模式下列表筛选 `kind`、新建/编辑/补全草稿 `credentialKind` 均直接发送用户选中的后端值；`credentialGet`/`credentialList`/`credentialDraftGet`/`linkList` 回读时原样保留，不转换。

#### C1–C5 处理结果与改动文件

| 编号 | 处理结果 | 改动文件 |
|---|---|---|
| **C1** | `ApiCapabilities` 新增 `credentialKinds`：`tauriClient` 为 `['login','api_key','server','license','secure_note','other']`，`mockClient` 为 7 种 UI 类型。`VaultPage` 的列表侧栏与“新建”下拉、`CredentialEditor` 新建/编辑类型选择、`CredentialDraftPage` 默认类型均读取 `api.capabilities.credentialKinds`；编辑已有条目时若当前类型不在能力清单中（旧记录/未知值），选择器额外保留该原始值选项并以原值显示。`CredentialKind` 类型扩展为后端 6 种 + mock 7 种 + 未知字符串；`iconForKind` 支持 `login/api_key/other` 并提供默认图标；`kindLabel` 对未知值回退显示原值。 | `src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/features/vault/vaultFields.ts`、`src/features/vault/VaultPage.tsx`、`src/features/vault/CredentialEditor.tsx`、`src/features/vault/CredentialDraftPage.tsx`、`src/i18n/zh-CN.ts` |
| **C2** | 删除 `toBackendCredentialKind` 与 `mapCredentialKind`；真实模式 `credentialList` 的 `kind`、`credentialCreate`/`credentialUpdate`/`credentialDraftComplete` 的 `credentialKind` 直接发送选中值（全部类型省略 `kind`）；`mapCredentialSummary`/`mapCredentialDetail`/`linkList`/`credentialDraftGet` 直接回读原始 `credentialKind`（不转换、不猜测）。 | `src/api/tauriClient.ts` |
| **C3** | 编辑已有条目：加载时 `kind = data.kind` 原值；用户不改类型时 `buildPayload` 原值回传，`credentialUpdate` 原值发送 `credentialKind`；`credentialDraftComplete` 在请求未提供类型时使用 `current.credentialKind` 原值。未知/旧类型（如 `legacy_kind`）在详情标题、类型选择项、字段/秘密字段回退中均原样显示；仅当用户主动改选其他类型才发送新值。 | `src/features/vault/CredentialEditor.tsx`、`src/api/tauriClient.ts`、`src/features/vault/vaultFields.ts` |
| **C4** | 字段集按类型切换：`login` 使用网站/应用字段集（服务名、登录网址、用户名、绑定邮箱/手机说明、备注；秘密字段密码/恢复码/秘密备注）；`other` 使用通用字段集（同样的通用字段/秘密字段，不包含 Wi-Fi 专有 `encryption` 字段）；`api_key` 复用 API 字段集（真实模式隐藏 `keyName`）；`server` 保持 host/port 合并进登录网址；`license`/`secure_note` 保持原有真实模式字段集；未知类型回退通用字段集。`CredentialEditor`/`CredentialDraftPage` 统一通过 `visibleMetaFields`/`secretFieldsForKind` 渲染。 | `src/features/vault/vaultFields.ts`、`src/features/vault/CredentialEditor.tsx`、`src/features/vault/CredentialDraftPage.tsx` |
| **C5** | 新增/扩展测试：① `tauriClient.test.ts` 用同一套 `tauriClient.capabilities.credentialKinds` 遍历 6 种类型，验证 `credential_list` 筛选请求带对应 `kind`、新建 `credentialKind` 为所选后端值、详情回读原值、编辑未改类型回传原值、6 种中文显示名正确且 `other` 为“其他（含 Wi-Fi）”而非“Wi-Fi”；同时验证 `legacy_kind` 未知值读取/显示/编辑原样回传、`login`/`other` 字段集与 `other` 无 `encryption`。② `CredentialEditor.kinds.test.tsx`（新增）：真实能力下新建默认 `login` 并提交 `kind:'login'`；编辑 `legacy_kind` 显示原值且未改类型保存回传 `legacy_kind`；`other` 标题显示“其他（含 Wi-Fi）”且不渲染 Wi-Fi 加密字段。③ `VaultPage.pagination.test.tsx` 增加真实能力清单用例：侧栏只显示 6 种后端类型（无独立“网站/应用/Wi-Fi”按钮），点击“其他（含 Wi-Fi）”发送 `kind:'other'`。④ 原有 K1/K2/K5 用例更新为后端值直传、无映射断言。 | `src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts`、`src/features/vault/CredentialEditor.kinds.test.tsx`（新增）、`src/features/vault/VaultPage.pagination.test.tsx` |

**本轮改动文件**：`src/api/types.ts`、`src/api/tauriClient.ts`、`src/api/mockClient.ts`、`src/api/tauriClient.test.ts`、`src/api/mockClient.test.ts`、`src/features/vault/vaultFields.ts`、`src/features/vault/VaultPage.tsx`、`src/features/vault/CredentialEditor.tsx`、`src/features/vault/CredentialDraftPage.tsx`、`src/features/vault/CredentialEditor.kinds.test.tsx`（新增）、`src/features/vault/VaultPage.pagination.test.tsx`、`src/i18n/zh-CN.ts`、`public/frontend-report.md`。未修改 `src-tauri/`、`docs/`、`package.json`/锁文件。

#### 静态或单测已验证 vs 真实 Tauri 未测

**静态或单测已验证**：

- `tsc --noEmit`、`npm run lint`、`npm run build`、`npm test` 全绿（最新输出尾部见 8.2：12 文件 56 用例）。
- 真实能力清单 6 种类型：侧栏/新建/编辑选择器读取 `api.capabilities.credentialKinds`；筛选 `kind`、新建/编辑/补全草稿 `credentialKind` 均为后端值 1:1 直传；已无 `toBackendCredentialKind`/`mapCredentialKind` 映射。
- 详情/列表/关联回读原样保留；未知 `legacy_kind` 读取、显示、编辑未改类型回传均为原值；`other` 显示“其他（含 Wi-Fi）”，不显示为“Wi-Fi”。
- 字段渲染：`login` 用网站/应用字段集；`other` 用通用字段集且无 `encryption`；`api_key/server/license/secure_note` 按真实能力隐藏不支持字段。
- mock 模式仍保留 7 种 UI 类型，同一组件按 `api.capabilities.credentialKinds` 切换。

**真实 Tauri 未测**：

- 本机无 Rust 工具链，无法运行 `npm run tauri dev`/`tauri build` 或真实 IPC；以下未实测：真实后端 6 种类型在列表侧栏/新建下拉/编辑/详情中的完整 UI 流程；旧记录（`website/app/wifi` 或未来未知值）由真实后端返回后前端原样显示与回传的真实联调；`login`/`other` 的真实字段渲染与保存；真实 `credential_list` 类型筛选与 `credential_create/update/complete_draft` 的后端值校验。
- 其他真实运行时行为（SQLite/DPAPI/剪贴板/备份加密/导出/插件权限）仍未实测（见 8.4）。
