<div align="center">

<img src="public/icon.svg" alt="PersonalWorkspace Logo" width="88" height="88" />

# 个人工作台 · PersonalWorkspace

**开源自托管的多端个人知识库、待办提醒、软件库、加密保险库与流式 AI 助理**

一套轻量级 Node.js + SQLite 服务端，同时驱动 **Windows 桌面端**、**Android 手机端** 与 **Web / PWA**，让你把碎片对话沉淀为知识、把灵感变成待办、把常用软件和加密凭据牢牢掌握在自己手里。

[![Version](https://img.shields.io/badge/version-v0.0.1-3b63f6?style=flat-square)](https://github.com/YuyangHou1230/PersonalWorkspace/releases)
[![Node](https://img.shields.io/badge/Node.js-24%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-18%20%2B%20TypeScript-61dafb?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![Tauri](https://img.shields.io/badge/Desktop-Tauri%20v2-ffc131?style=flat-square&logo=tauri&logoColor=black)](https://v2.tauri.app/)
[![Capacitor](https://img.shields.io/badge/Mobile-Capacitor%20Android-119eff?style=flat-square&logo=capacitor&logoColor=white)](https://capacitorjs.com/)
[![Docker](https://img.shields.io/badge/Deploy-Docker%20Compose-2496ed?style=flat-square&logo=docker&logoColor=white)](./docker-compose.yml)

[界面预览](#-界面预览) · [核心亮点](#-核心亮点) · [快速启动](#-快速开始) · [多端 App 下载](#-windows--android-原生客户端) · [变更记录](./docs/变更记录.md)

</div>

---

## ✨ 为什么做 PersonalWorkspace？

日常使用 AI 和管理个人资料时，常会遇到几个割裂的痛点：
- 在 AI 聊天软件里深入聊完一个技术话题，**聊完就沉底**，很难一键整理成自己的结构化笔记；
- 刷到一个好用的开源项目或工具链接，收藏夹吃灰，**过两周完全忘了它是干嘛的**；
- 笔记在一个软件、待办提醒在另一个软件、账号密码又在第三个软件，**电脑和手机还难以私有同步**。

**PersonalWorkspace** 把这些高频个人场景融进一个极简、干净、完全由你自己掌控数据的工作台里——**和 AI 聊天，聊完直接落库成笔记、待办、软件卡片或本地加密凭据。**

---

## 📸 界面预览

### 1. 三栏极简笔记 + 右侧流式 AI 助手
支持 Markdown 编辑/分屏/预览、版本历史与文件夹树；右侧 AI 助手实时流式输出，支持主动检索普通笔记/待办/软件库，并一键把整段对话总结成笔记。

<p align="center">
  <img src="docs/screenshots/notes-ai.png" alt="三栏笔记与右侧 AI 助手" width="96%" />
</p>

### 2. 品牌徽章式软件库卡片
自动识别 **GitHub / Gitee / GitLab / Hugging Face / App Store / Google Play / 浏览器商店 / npm / PyPI / Crates** 等来源并渲染品牌胶囊（点击直达仓库或官网）；把链接丢给 AI，它会自动抓取网页简介与 GitHub README，提炼准确中文用途、分类与适用平台。

<p align="center">
  <img src="docs/screenshots/software-cards.png" alt="软件库品牌卡片视图" width="96%" />
</p>

### 3. 手机端原生适配与到期提醒（Android App / PWA）
窄屏自动切换底部 5 Tab 导航栏与全屏 AI 对话抽屉；内置到期提醒引擎（应用内提醒卡片 + Web/桌面通知 + Android 原生后台本地通知）与重复待办自动续期。

<p align="center">
  <img src="docs/screenshots/mobile-tasks.png" alt="手机端待办与底部导航栏" width="320" />
</p>

---

## 🚀 核心亮点

| 模块 | 核心能力 |
| :--- | :--- |
| **💬 对话式 AI 助理** | SSE 实时打字机流式输出、随时「停止生成」、多供应商管理（DeepSeek / OpenAI / OpenRouter / 硅基流动 / 通义千问 / 智谱 / Ollama / 自定义）、真实拉取 `/models` 模型列表 |
| **🛠️ 8 个只读工具 + 8 种确认卡片** | AI 可主动检索普通笔记、读取软件详情、汇总今日概览、抓取公开网页与 GitHub README；写操作一律先弹出**可编辑确认卡片**（新建/追加笔记、新建/完成/改期待办、收录/补全软件、笔记↔软件关联、本地加密存账号） |
| **📝 Markdown 知识库** | 三栏极简布局、系统视图（全部/最近/收藏/未分类/归档/回收站）与自定义文件夹树、标签体系、自动保存与版本历史恢复、与软件双向关联 |
| **📦 卡片式软件库** | 品牌来源胶囊一键外链、按状态（想试/在用/已弃用）与类型/平台/分类/标签多维筛选、重复收录检测 |
| **⏰ 待办与真实提醒** | 优先级、截止与提醒时间、每天/每周/每月重复任务**完成后自动续期**、全局到期悬浮卡片（完成 / 推迟 15 分钟 / 1 小时）+ 桌面通知 + Android 后台原生通知 |
| **🔐 零信任加密保险库** | 主密码 `scrypt` 派生密钥 + **AES-256-GCM** 加密落盘；支持密码生成器、复制后 30 秒自动清理、闲置自动锁定；**保险库页面禁用 AI，AI 绝不接触明文密码与私人笔记** |
| **🔄 前后端分离 & 多端同步** | Node.js 24 原生 `node:sqlite` 零外部数据库依赖，Docker 一键部署到 NAS/VPS；客户端内置「检查更新」与版本提示 |

---

## 🏗️ 系统架构

```mermaid
flowchart LR
  subgraph Clients["多端客户端（同一套 React + TypeScript 界面）"]
    Win["Windows 桌面端<br/>Tauri v2 (.exe / .msi)"]
    And["Android 手机端<br/>Capacitor (.apk + 原生通知)"]
    Web["Web / PWA 浏览器<br/>电脑与手机直连"]
  end

  subgraph Server["独立服务端（Node.js 24 · 零外置数据库依赖）"]
    API["HTTP RPC & SSE 流式接口<br/>可选 Bearer Token 鉴权"]
    Tools["AI 只读检索工具 + 网页/GitHub 抓取<br/>（严格隔离保险库与私人笔记）"]
    Crypto["AES-256-GCM + scrypt 加密层"]
    DB[("SQLite (WAL)<br/>server/data/workspace.db")]
  end

  LLM["任意 OpenAI 兼容大模型<br/>DeepSeek / OpenAI / Ollama ..."]

  Win & And & Web <-->|"HTTPS / LAN HTTP"| API
  API --> Tools
  API --> Crypto --> DB
  Tools <-->|"SSE Stream + Tool Calling"| LLM
```

---

## ⚡ 快速开始

### 方式一：Docker Compose 一键部署（推荐用于 NAS / 云服务器）

```bash
git clone git@github.com:YuyangHou1230/PersonalWorkspace.git
cd PersonalWorkspace
docker compose up -d --build
```

启动后访问 `http://<你的服务器IP>:3180`，数据持久化在 `./server-data`。
> 公网部署时，强烈建议在 [docker-compose.yml](./docker-compose.yml) 中配置 `PW_AUTH_TOKEN` 并通过 Nginx / Caddy / Cloudflare Tunnel 启用 HTTPS。

### 方式二：本机 Node.js 24 直接运行

```bash
npm install
npm run build
npm run server
```

默认监听 `http://localhost:3180`（局域网其他设备可通过本机 IP `:3180` 访问）。

---

## 📱 Windows & Android 原生客户端

本项目已内置 **GitHub Actions 全自动云端构建流水线**（[.github/workflows/build-apps.yml](./.github/workflows/build-apps.yml)），无需在本机安装 Rust 或 Android Studio：

- **下载安装包**：前往本仓库 [Releases 页面](https://github.com/YuyangHou1230/PersonalWorkspace/releases) 下载对应平台的 `Windows (.exe / .msi)` 或 `Android (.apk)`。
- **首次连接服务端**：
  - **Android App**：首次打开自动进入「连接服务端」向导，填写你的服务端地址（如 `http://192.168.1.10:3180` 或 `https://pw.yourdomain.com`）与可选令牌即可进入工作台。
  - **Windows App**：在 **「设置 > 常规 > 服务端连接」** 中填写同一个服务端地址即可与手机端实时同步。
- **软件内检查更新**：在 **「设置 > 关于」** 中点击 **「检查更新」**（或在桌面/手机 App 中开启「启动时自动检查更新」），客户端会自动比对 GitHub Releases 最新版本并直达当前平台安装包下载。
- **发版方式**：只需推送新版本 Tag（如 `git tag v0.0.2 && git push origin v0.0.2`），GitHub Actions 即自动同步版本号、运行全量测试并发布包含双端安装包的新 Release。

详细部署与本地编译说明请见：[docs/多端打包与使用指南.md](./docs/多端打包与使用指南.md)。

---

## 🛡️ 安全与隐私设计

- **明文不落库**：保险库所有秘密字段与 AI 供应商 API Key 均采用 **AES-256-GCM** 加密存储，数据库文件中不留明文；API Key 按域名 Origin 绑定，更改服务地址自动清除旧 Key。
- **AI 隐私边界**：
  - 进入保险库页面自动关闭并禁用 AI 助手；
  - AI 只读工具自动跳过私人（`private`）笔记与全部保险库条目；
  - 记账号卡片的密码框与强密码生成完全运行在本地，绝不发送给大模型，也不存入聊天记录；
  - 网页抓取工具内置 SSRF 防护，严禁访问本机回环与内网地址。

---

## 🗺️ 开发路线图

- [x] **v0.0.1**：现代极简多端前端 + 对话式流式 AI 助理（8 工具 + 8 确认卡片）+ Node.js 24/SQLite 独立加密服务端 + 品牌软件卡片 + 到期提醒与重复待办自动续期 + Windows/Android 原生打包与软件内更新检测
- [ ] **下一步规划**：
  - AI 对话历史服务端 SQLite 持久化与多端同步
  - 桌面端静默自动升级（Tauri Updater 签名与增量更新）
  - 笔记图片与文件附件服务端上传托管
  - 提醒推送扩展（Bark / 飞书 / Webhook）

完整迭代记录请查看：[docs/变更记录.md](./docs/变更记录.md)。
