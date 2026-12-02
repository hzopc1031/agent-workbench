# 协作与提交规则

本仓库是 Agent Workbench 唯一的代码副本：维护者台式上的主目录（分支 `main`，跟踪 `origin/main`）加 GitHub 上的 `main`。不另建发布副本、公开副本或第二个仓库。

## 规则

- 开工先检查工作区，执行 `git fetch origin`，基于最新的 `origin/main` 接续。只暂存本轮改动，保留他人的工作区修改。
- 每次改动验证通过后，负责的开发者或 Agent 立即提交并推送到 `origin/main`，无需另行确认。推送前再次 fetch。若远端新增提交，变基本轮尚未推送的提交并重新验证。有冲突就停下，报告冲突文件。
- 推送后用 `git ls-remote origin refs/heads/main` 读回远端。远端已推进时，fetch 后确认本轮提交仍在远端历史中。确认后才算交付，汇报远端提交号。如果推送受阻，记录本地提交号和实际报错。
- 使用普通推送，保留 `main` 已公开的提交历史和现有工作区文件。
- 临时验证用的克隆或 worktree 用完即删，不要留成长期副本。
- 本机私有文件只留在主目录磁盘上，由 `.gitignore` 排除：`evidence/`、`.local/`、`runtime/`、`state/`、`AGENTS.md`、`开发交接.md`、`docs/STATUS.md`、`docs/PROGRESS.md` 等。
- `vendor/agent-autoloop` 固定在上游提交 `8e60f04`。本地修改只放在 `patches/agent-autoloop/`，由 `npm run vendor:patch` 应用到工作区（Autoloop 启动时会自动执行），不向上游仓库推送。

## 2026-12-02 的分叉与处理

起因：12-01 从主目录做了一份脱敏副本推到 GitHub（初始提交 `27567b4`），但主目录本身没有配置 remote，之后继续在本地开发；同一时间，另一个 AI 在 GitHub 上又提交了 6 个提交（到 `515d42b`，主要改前端，也改了部分后端）。两边各改各的，变成两条不相关的历史和多份代码。

处理方式：

1. 完整备份主目录、数据库和本地历史（bundle）。
2. 按维护者的决定合并：前端（`public/`）全部用 GitHub 版；后端用本地版，同时保留 GitHub 前端要用的能力（AGY 与模型选择、`syncBotAgent`、会话失效重试、最近对话）；两边测试都保留。
3. 兼容旧数据：新库不存在时继续使用 `.local/yiwen.sqlite`（也可用 `AGENT_WORKBENCH_DB` 指定），继续识别 `yiwen-` 目标前缀和原 worker 名，现有定时规则不受影响。编辑器保存时保留本地 Agent、字段绑定和工具 ID，绑定规则不满足时只给警告、不阻止保存。
4. 95 项测试全过，在临时端口用数据库副本实测后，普通推送到 `main`（`515d42b..b896e86`，没有强推）。
5. 主目录接上 `origin`，改用 `main` 跟踪 `origin/main`；旧 `master` 历史只保存在备份 bundle 里。删除发布副本和临时克隆，只留这一份。

合并之后，`d94b9c0` 恢复台式机下午版前端，继续使用合并后的后端。随后 `02e0b15` 补齐写稿节点的完整评论传递，并在草稿保存核验通过后登记选题。
