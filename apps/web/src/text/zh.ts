/**
 * Every word C3Code itself shows (zh-CN). Agent text is never put here: it is shown as it
 * came, in a block that names who said it (M7 plan 2.6). test/text.test.ts checks this file
 * for the phrases C3Code must never use.
 */
import type {
  ApprovalKind,
  FaultReason,
  GitOperation,
  GitWarningKind,
  HookAction,
  HookFileChange,
  HookSetup,
  Intent,
  NoticeId,
  Provider,
  Role,
  ShownActivity,
  TerminalAsk,
  TerminalGate,
  UnavailableReason,
} from "@c3code/contracts"
import { type ProcessDetailId, processDetailId, type SaveReasonId, saveReasonId } from "@c3code/contracts"

/** The only place provider names appear in the interface (checked by test/names.test.ts). */
export const PROVIDER_NAME: Readonly<Record<Provider, string>> = {
  claude: "Claude",
  codex: "Codex",
  dsh: "DeepSeek Harness",
  "sim-a": "模拟 agent A",
  "sim-b": "模拟 agent B",
}

export const ROLE_NAME: Readonly<Record<Role, string>> = {
  lead: "主 agent",
  worker: "执行 agent",
  reviewer: "审阅 agent",
  solo: "单个 agent",
}

/** The ten states of ui-design 4.2, plus "stopping" and, for a terminal agent, "idle" (O4). */
export const STATUS = {
  queued: "排队中",
  working: "工作中",
  "waiting-lead": "等主 agent",
  "needs-you": "等你处理",
  delivered: "已交付",
  conflict: "有冲突",
  unknown: "无法确认",
  failed: "失败",
  stopped: "已停止",
  interrupted: "已中断",
  stopping: "正在停止",
  idle: "空闲",
} as const
export type StatusKey = keyof typeof STATUS

/** Icons go with the words, so a state never depends on colour alone. */
export const STATUS_ICON: Readonly<Record<StatusKey, string>> = {
  queued: "○",
  working: "◐",
  "waiting-lead": "…",
  "needs-you": "!",
  delivered: "✓",
  conflict: "⇄",
  unknown: "?",
  failed: "×",
  stopped: "■",
  interrupted: "‖",
  stopping: "◌",
  idle: "–",
}

/** ui-design 4.3.1: what a stop or an interruption can and cannot say. */
export const NO_PROCESS_NOTE = "没有找到仍在运行的进程。少数离开 agent 的系统程序可能找不到。"

/** O6: the commands that wait for approval, and what that cannot do. */
const guardedList = (gate: TerminalGate | undefined): string =>
  gate === undefined || gate.guarded.length === 0
    ? "没有设置需要批准的命令。"
    : `这些命令要你批准才会运行：${gate.guarded.join("、")}。写进脚本再运行的认不出来，所以这不是安全边界。`

const minutes = (ms: number): string => `${Math.max(1, Math.round(ms / 60_000))} 分钟`

export const T = {
  appName: "C3Code",
  newTask: "新任务",
  groups: { needsYou: "等你处理", active: "进行中", recent: "最近" },
  project: "项目",
  projectBase: "团队从这个提交开始",
  agents: "agent",
  available: "可用",
  unavailable: "不可用",
  connection: {
    loading: "正在连接…",
    reconnecting: "正在重新连接。已经显示的内容不会丢失。",
    sessionExpired: "需要重新打开：在终端运行 pnpm c3code open。",
    error: "连接不上 C3Code。",
  },
  /** v0.1.2: how a new task is done. */
  mode: {
    label: "怎么做",
    direct: "直接做",
    team: "团队",
  },
  welcomeTitle: "要让团队做什么？",
  welcomeHint: "说一次目标。主 agent 会先提出计划，你确认后团队才开始工作。",
  welcomeDirectTitle: "要做什么？",
  welcomeDirectHint: "选一个 agent，说要做什么，它马上开始。每做完一轮，你可以看改动、接着说，满意了再保存。",
  agentLabel: "agent",
  composerPlaceholderDirect: "输入要做的事…",
  leadLabel: "主 agent",
  /** O5-3: chat or terminal, chosen for each agent before it starts. */
  runtime: {
    label: "运行方式",
    chat: "对话",
    terminal: "终端",
    of: (who: string) => `运行方式：${who}`,
  },
  leadFixed: "开始后不能更换主 agent",
  permission: "权限",
  permissionAsk: "每次询问",
  composerPlaceholderNew: "输入目标…",
  composerPlaceholder: "给主 agent 发消息…",
  composerLabel: "给主 agent 的消息",
  send: "发送",
  queueSend: "加入队列",
  sendNow: "立即发送",
  stopTeam: "停止团队",
  stopAll: "全部停止",
  sendNowUnavailable: "不能立即发送：这个 agent 不能在一轮中途接收消息，消息会排队，等它这一轮结束后发送。",
  beforeStartTitle: "开始前请了解",
  costNote: "多个 agent 会同时消耗订阅额度或费用。C3Code 的数量和时间限制不是费用上限。",
  plan: {
    title: "确认计划",
    version: (v: number) => `第 ${v} 版`,
    task: "任务",
    goal: "目标",
    scope: "范围",
    doneWhen: "完成标准",
    agent: "agent",
    reviewer: "审阅",
    noReviewer: "不审阅",
    approve: "确认计划并开始",
    change: "让主 agent 修改",
    changeNote: "希望怎么修改",
    sendChange: "发送修改意见",
    cancel: "取消",
    changeAgentHint: "确认前可以给任务换一个能执行的 agent。说明会跟着更新。",
    confirmed: (v: number) => `已确认的计划（第 ${v} 版）`,
    rejected: (v: number) => `第 ${v} 版计划：你要求修改`,
    noteRequired: "请写下希望怎么修改。",
    checking: "正在检查仓库。检查完才能确认计划。",
    refused: "这个仓库不能用，所以不能开始。C3Code 的检查结果：",
    warningsTitle: "仓库的提醒",
    warningsHint: "每一项都要勾选后才能确认计划。",
    acknowledge: "我知道了",
    warningsMissing: "还有仓库的提醒没有勾选。",
  },
  /** M6's repository warnings (git/repo.ts), by kind. The server's detail follows each, as C3Code's own words in English. */
  warning: {
    "uncommitted-changes": "当前有未提交的改动。agent 只从已提交的内容开始工作，看不到它们。",
    "overlapping-scopes": "有任务的范围重叠，合并时更可能冲突。",
    "replaced-config": "仓库配置了 C3Code 不会运行的程序（过滤器或合并驱动）。这些文件按存储的内容处理。",
    lfs: "Git LFS 的文件在 agent 的 worktree 里只是指针文件，agent 看不到内容。",
    submodules: "子模块不会检出到 agent 的 worktree 里。",
    "sparse-checkout": "agent 会拿到全部文件，不只是你的稀疏检出。",
    "shallow-clone": "这是浅克隆：更早的历史不在仓库里。",
    "unsigned-commits": "你的提交会签名，但 C3Code 做的提交不签名。",
  } satisfies Record<GitWarningKind, string>,
  /**
   * The repository check's own detail is shown only where it adds something the sentence
   * above cannot know (which files, tasks or programs), labelled as the check's wording.
   * The other kinds' details only repeat the sentence in English.
   */
  warningDetail: {
    "uncommitted-changes": true,
    "overlapping-scopes": true,
    "replaced-config": true,
    lfs: false,
    submodules: false,
    "sparse-checkout": false,
    "shallow-clone": false,
    "unsigned-commits": false,
  } satisfies Record<GitWarningKind, boolean>,
  warningDetailLabel: "检查的原文：",
  notice: {
    "cooperative-gate": (name: string) =>
      `${name} 是协作式（cooperative）：C3Code 只能看到它自己发出的审批请求。没有审批的改动，会在结束后列出，由你确认。`,
    "network-not-sandboxed": (name: string) => `${name} 的沙箱不限制网络。`,
    "every-action-asks": (name: string) => `${name} 运行每条命令、每次写文件前都要你批准。`,
    "content-to-deepseek": (name: string) => `${name} 发出的内容会发到 DeepSeek。`,
    "own-subagents-not-managed": (name: string) => `${name} 自带的子 agent 或委派关不掉，C3Code 的数量限制管不到它们。`,
    "terminal-workers": (name: string, gate?: TerminalGate) =>
      `你选了让 ${name} 在终端里运行它自己的命令行程序，它用 c3code 命令和团队往来。${
        {
          ask: "它自己决定什么时候问你；它问的时候，这里会出审批卡片。",
          auto: "它用自动审批：由它自带的审阅模型决定能不能做，多数不问你；它还是要问你时，这里会出审批卡片。审阅模型可能判断错。",
          full: "它是完全访问：运行命令、改文件前不问你。",
        }[gate?.access ?? "full"]
      }${guardedList(gate)}没有装好 hook 时，C3Code 不能审批，也拦不住。`,
    "no-resume": (name: string) => `${name} 重启后恢复：不可用。继续时开新会话，并带上团队的状态。`,
  } satisfies Record<NoticeId | "no-resume", (name: string, gate?: TerminalGate) => string>,
  gate: {
    full: "每条命令和改动都先问你",
    cooperative: "协作式：只能看到 agent 自己发出的审批请求",
    containment: "只有 worktree 的限制",
  },
  unavailableReason: {
    "not-configured": "这台电脑上没有配置它。安装并登录后重启 C3Code。",
    "safeguard-missing": "缺少 C3Code 给它加的保护插件，所以不能启动。",
    "wrong-version": "版本和 C3Code 测试过的不一致，所以不能启动。",
  } satisfies Record<UnavailableReason, string>,
  capability: {
    resume: "重启后恢复",
    resumeNo: "不可用：继续时开新会话，并带上团队的状态",
    resumeYes: "可以恢复原来的会话",
    midTurn: "一轮中途收消息",
    midTurnNo: "不可用：消息排队，等这一轮结束后发送",
    roles: "能担任",
    approvals: "会询问",
    gate: "审批方式",
    denyNote: "拒绝说明",
    denyNoteInReply: "放在回复里",
    denyNoteNext: "作为下一条消息发给它",
  },
  /** The same rows for a worker that runs its own CLI in a terminal (O3). */
  terminalAgent: {
    /** O6. `hooks`: they were installed in full when it started. */
    gate: (gate: TerminalGate | null, hooks: boolean): string => {
      const access = gate?.access ?? "full"
      if (!hooks)
        return `启动它的时候 hook 没有装好，所以 C3Code 不能审批它的命令和改动，也拦不住需要批准的命令。${
          {
            ask: "它只在「终端」里问你。",
            auto: "它用自动审批，要问你时只在「终端」里问。",
            full: "它是完全访问，不会先问你。",
          }[access]
        }`
      return `${
        {
          ask: "它自己决定什么时候问你。它问的时候，这里会出审批卡片，也可以在「终端」里回答。",
          auto: "自动审批：它自带的审阅模型决定能不能做，多数不问你，审阅模型可能判断错。它还是要问你时，这里会出审批卡片，也可以在「终端」里回答。",
          full: "完全访问：它运行命令、改文件前不问你。",
        }[access]
      }${guardedList(gate ?? undefined)}`
    },
    resume: "C3Code 重启时，它会继续运行。停止后再继续，会开新会话，并带上团队的状态。",
    midTurn:
      "不可用：消息排队。等它报告这一轮结束、没有问题等你回答、输入框里也没有你输入的内容时，C3Code 才把消息打进终端。",
  },
  /** What the program in a terminal is doing, and who said so (O4). */
  activity: {
    state: ({ state, waitingFor, source }: ShownActivity, tool: string | null): string => {
      switch (state) {
        case "working":
          return "正在工作"
        case "idle":
          return "空闲，等待输入"
        case "unknown":
          // Only a hook says that a session ended; otherwise nothing has been said at all.
          return source === "hook" ? "它的会话已结束，还没有新的会话" : "还没有收到它的状态报告"
        case "waiting": {
          const what =
            waitingFor === "permission"
              ? "在终端里等你允许一个操作"
              : waitingFor === "sign-in"
                ? "在终端里等你登录"
                : "在终端里等你回答"
          return tool === null ? what : `${what}（${tool}）`
        }
      }
    },
    /** O6: it waits for an approval that C3Code shows as a card. */
    card: (ask: TerminalAsk, tool: string | null): string =>
      ask._tag === "Guarded" ? "在等你批准一条命令" : `在等你允许一个操作${tool === null ? "" : `（${tool}）`}`,
    source: {
      hook: "来自它的 hook",
      user: "来自你",
      terminal: "来自终端里的状态报告",
    } satisfies Record<Exclude<ShownActivity["source"], "none">, string>,
    setup: {
      "not-installed": "启动它的时候，C3Code 的 hook 没有安装。",
      changed: "启动它的时候，C3Code 的 hook 和安装时不一样了。",
      disabled: "启动它的时候，它的设置关掉了所有 hook。",
      unreadable: "启动它的时候，C3Code 读不懂它的设置文件，不知道 hook 有没有安装。",
    } satisfies Record<Exclude<HookSetup, "installed">, string>,
    missing:
      "所以 C3Code 不知道它什么时候做完一轮，不会自动把消息打进终端。在 C3Code 文件夹里运行 pnpm c3code hooks install，之后启动的 agent 就会报告，也才会出审批卡片、拦住需要批准的命令。",
    installedSince: "现在已经装好了。这个 agent 重新启动以后才会用上它。",
    install: "安装 hook……",
    queued: (n: number) => `有 ${n} 条消息在排队。`,
    holding: {
      paused: "它的上一轮被打断或失败了，所以 C3Code 先不发。在终端里接着对它说，或者按「让它继续」。",
      question: "它有问题等你回答。回答之前，C3Code 不会在终端里输入。",
      draft: "你在终端的输入框里输入过内容。发送它，或者清空输入框再按下面的按钮，C3Code 才会输入。",
      working: "等它这一轮结束后再发。",
      "not-known": "C3Code 不知道它是否在等输入。如果它在等，而且输入框是空的，按下面的按钮。",
    },
    markIdle: "它在等输入，输入框是空的",
  },
  approvalKind: { command: "运行命令", "file-change": "修改文件", tool: "使用工具" } satisfies Record<
    ApprovalKind,
    string
  >,
  tray: {
    region: "需要你处理",
    count: (n: number, of: number) => `第 ${n} 项，共 ${of} 项`,
    from: (who: string) => `来自 ${who}`,
    approvalTitle: (who: string, kind: string) => `${who} 请求${kind}`,
    guardedTitle: (who: string, kind: string) => `守护命令：${who} 请求${kind}`,
    command: "命令",
    input: "内容",
    cut: (n: number) => `太长了，只显示前 ${n} 个字符。完整的内容在它的终端里看。`,
    /** O6: where else the question can be answered, or why it is asked. */
    askedInBoth: "它的终端里也开着同一个问题，先回答的算数。",
    askedHere: "它在等这里的回答，终端里还没有显示这个问题。",
    answerInTerminal: "改到终端里回答",
    guarded: (entry: string) =>
      `它符合需要批准的命令「${entry}」${
        /^git push [^-]/.test(entry) ? "（没有写明分支的推送也算）" : ""
      }，不管什么权限模式，都要你批准才会运行。`,
    cwd: "工作目录",
    reason: "原因",
    files: "文件",
    once: "只允许这一次",
    approve: "批准一次",
    /** O8: a guarded command takes two steps, so a quick click cannot run it. */
    approveGuarded: "批准…",
    confirmGuarded: "确定要运行这条守护命令吗？只运行这一次，运行后 C3Code 不能撤销。",
    runGuarded: "确认运行",
    deny: "拒绝",
    denyNote: "拒绝说明（可选）",
    denyNoteHint: "告诉 agent 希望它怎么做。",
    denySend: "拒绝并发送说明",
    denyNoteNext: "这个 agent 的回复里放不下说明，说明会作为下一条消息发给它。",
    questionTitle: (who: string) => `${who} 的问题`,
    questionVia: "主 agent 转来的问题。回答会发给主 agent 和提问的 agent。",
    answer: "回答",
    answerSend: "发送回答",
    answerRequired: "请填写回答。",
    inTerminalTitle: (who: string) => `${who} 在终端里等你`,
    inTerminalBody: "这个问题是它自己的命令行程序提出的，只能在终端里回答。",
    openTerminal: "打开终端",
    unknownTitle: (who: string) => `无法确认 ${who} 是否还在运行`,
    unknownBody: "确认之前，不能继续这个任务，也不能把当前文件当作最终改动。",
    recheck: "再次检查进程",
    failedTitle: (who: string) => `${who} 这一轮没有完成`,
    failedBody: "C3Code 不会自动重试。可以让它继续，或者停止团队。",
    continueAgent: "让它继续",
    faultTitle: "团队已因限制停止",
    faultBody: (who: string, why: string) => `${who}：${why}`,
    outsideTitle: (task: string) => `任务「${task}」改了范围以外的文件`,
    outsideBody: "这些改动要由你确认后才能合并。不接受的话，可以让它返工。",
    outsideNote: "这个团队没有仓库，只列出，不合并。",
    acceptOutside: "接受这些改动",
    reworkHere: "让它返工",
    unconfirmedTitle: (task: string) => `任务「${task}」里有未经审批的改动`,
    unconfirmedBody:
      "执行 agent 的 CLI 不会为每个改动询问，这些改动没有对应的审批。确认后才能合并。不确认的话，可以让它返工。",
    unconfirmedCommands: "你批准过的命令（这些改动可能来自它们）",
    confirmUnapproved: "确认这些改动",
    conflictTitle: (task: string) => `任务「${task}」和已合并的改动有冲突`,
    /** O8: the worker's rework came back with conflict markers; before, nobody was told. */
    conflictLeftTitle: (task: string) => `任务「${task}」的冲突还没有解决`,
    conflictLeftBody: "执行 agent 交回了这个任务，但下面的文件里还有冲突标记，所以没有合并。",
    conflictBody: "冲突没有自动解决，两份改动都保留着。",
    conflictWaiting: "正在等主 agent 提出方案，现在不用操作。方案来了以后，可以让执行 agent 按它解决。",
    conflictNoProposal: "主 agent 还没有提出方案。可以发消息让它提，或者你自己解决。",
    conflictDecide: "主 agent 提出了方案，由你决定怎么解决。",
    conflictProposal: "主 agent 的方案",
    viewConflict: "查看冲突对比",
    resolveByAgent: "让执行 agent 按方案解决",
    resolveByAgentNote: "执行 agent 会在合并后的版本上重新做这个任务。这算一次返工。",
    /** O8: it cannot be taken back, so it takes a second step. */
    resolveByUser: "我自己解决…",
    resolveByUserConfirm: "确定自己解决吗？要由你去改冲突的文件，而且不能再交给 agent。",
    resolveByUserYes: "确定自己解决",
    reworksUsed: "这个团队已经返工 2 次，不能再让 agent 返工。",
    conflictNoRework: "这个团队已经返工 2 次，不能再交给 agent。请选「我自己解决…」，或者停止整个团队。",
    conflictPreparing: "正在准备给你解决冲突用的 worktree…",
    conflictSteps: "你选了自己解决，接下来：",
    conflictOpen: "用编辑器打开这些文件：",
    conflictEdit: "改成你要的内容，删掉以 <<<<<<<、=======、>>>>>>> 开头的标记行，然后保存。",
    conflictReturn: "回到这里，按「我已解决」。C3Code 检查后才会合并。",
    markResolved: "我已解决",
    markersLeft: (n: number) =>
      `还不能合并（检查了 ${n} 次）：这些文件里还有冲突标记。改好并保存后，再按「我已解决」。`,
    conflictChecking: "正在检查你的解决结果…",
    blockedTitle: (operation: string) => `${operation}前的检查没有通过`,
    blockedBody: "C3Code 停在这里，等你决定。",
    blockedTasks: "涉及的任务",
    retry: "再检查一次",
    retryRerecord: "重新记录这些任务的改动后再检查",
    effectTitle: (step: string) => `「${step}」这一步等你决定`,
    effectFailedBody: (attempts: number) => `这一步试了 ${attempts} 次都失败了，C3Code 不会再自动重试。`,
    effectUncertainBody: "这一步做到一半被打断了（出错，或者服务器停了），不知道它有没有生效。C3Code 不会自动重做。",
    effectError: "错误",
    effectRedoNote: "在你决定之前，结果不能审阅或保存。重做前 C3Code 会先检查当前状态，已经不需要的就不做。",
    effectRedo: "重做",
    effectDone: "当作已完成",
    effectAbandon: "放弃这一步",
    agentStoppedTitle: (who: string) => `${who} 已停止`,
    agentStoppedBody: "团队里的其他 agent 还在工作。可以让它继续，通过主 agent 调整计划，或者停止整个团队。",
    agentLimitTitle: (who: string, ms: number) => `${who} 连续工作满 ${minutes(ms)}，已停下`,
    agentLimitBody:
      "这是每个 agent 的时间限制，等你处理的时间不算在内。它的改动和消息都保留着。可以让它继续（开新会话，重新计时）；也可以通过主 agent 调整计划，或者停止整个团队。",
    leadLimitBody:
      "这是每个 agent 的时间限制，等你处理的时间不算在内。消息都保留着，其他 agent 还在工作。可以让它继续（开新会话，重新计时）；也可以停止整个团队。",
    agentExitedTitle: (who: string) => `${who} 的进程意外结束了`,
    noResultTitle: (who: string) => `${who} 停下了，但没有交结果`,
    noResultBody:
      "C3Code 已经提醒过它一次，它又停下了，既没交结果也没提问。主 agent 也知道了。可以打开它的终端看看，或者直接给它发消息。",
    /** An agent in a chat has no terminal to open. */
    noResultChatBody:
      "C3Code 已经提醒过它一次，它又停下了，既没交结果也没提问。主 agent 也知道了。可以看看它的记录，或者停止团队。",
    openAgent: "看它的记录",
    agentExitedBody: "它的工作还没完成，C3Code 不会自动重启它。可以让它继续，通过主 agent 调整计划，或者停止整个团队。",
    agentContinue: "让它继续",
    agentAdjust: "给主 agent 发消息",
    unapprovedTitle: (who: string) => `${who} 做了没有经过审批的操作`,
    unapprovedBody: "它的 CLI 不会为这些操作询问。合并前会再列出，由你确认。",
    acknowledge: "知道了",
    interruptedTitle: "C3Code 重启过",
    interruptedBody: "已有的消息、worktree 和改动都保留着。继续前先确认之前的进程。",
    resume: "继续团队",
    resumeBlocked: "还有 agent 的进程状态无法确认，确认前不能继续。",
  },
  strip: {
    region: "团队",
    summary: (n: number, waiting: number) =>
      waiting > 0 ? `团队 · ${n} 个 agent · ${waiting} 个等你处理` : `团队 · ${n} 个 agent`,
    expand: "展开团队",
    collapse: "收起团队",
    open: (who: string) => `查看 ${who}`,
    stopAll: "全部停止",
    lastUpdate: (at: string) => `最后更新 ${at}`,
  },
  queue: {
    region: "排队的消息",
    queued: "排队中",
    unsent: "未发送",
    unknown: "不知道是否送达",
    deleted: "已删除",
    resend: "重新发送",
    edit: "编辑",
    remove: "删除",
    editing: "正在编辑排队的消息。发送会替换原来的内容。",
    cancelEdit: "取消编辑",
    toAgent: (who: string) => `发给 ${who}`,
    notAuto: "停止或重启后，消息不会自动发送。",
  },
  stream: {
    you: "你",
    lead: "主 agent",
    quote: (who: string) => `来自 ${who} 的原话`,
    result: (task: string) => `任务「${task}」的结果`,
    resultNote: "已交付不代表结果正确，C3Code 没有检查。",
    review: "审阅意见",
    reviewNote: "审阅只是意见，不能代替检查。",
    unverified: "未验证",
    stopped: "团队已停止",
    interrupted: "团队已中断",
    stopping: "正在停止团队…",
    stopUnknown: "无法确认是否停止：还有进程状态无法确认。确认前不能继续、合并或保存。",
    decisions: "决定记录",
    planDecided: (v: number, ok: boolean) => (ok ? `确认了第 ${v} 版计划` : `要求修改第 ${v} 版计划`),
    approvalDecided: (ok: boolean) => (ok ? "批准一次" : "拒绝"),
    answered: "回答了问题",
    resumed: "继续了团队",
    toAgent: (who: string) => `发给 ${who}（主 agent 也收到）`,
    workLimit: (who: string, ms: number) => `${who} 连续工作满 ${minutes(ms)}，C3Code 停止了它`,
    stoppedAgent: (who: string) => `停止了 ${who}`,
    acceptedOutside: (task: string) => `接受了任务「${task}」范围以外的改动`,
    confirmedUnapproved: (task: string) => `确认了任务「${task}」没有经过审批的改动`,
    rework: (by: "lead" | "user", task: string) =>
      by === "user" ? `让任务「${task}」返工` : `主 agent 让任务「${task}」返工`,
    conflictFound: (task: string) => `合并任务「${task}」时有冲突`,
    conflictLeft: (task: string) => `任务「${task}」交回时冲突还没有解决，没有合并`,
    checkpointSkipped: (task: string, stage: "record" | "recheck", reason: "too-many" | "over-budget") =>
      `${stage === "record" ? "记录" : "再次检查"}任务「${task}」时，${
        reason === "too-many" ? "被忽略的文件太多" : "读取被忽略的文件超出了时间预算"
      }，这些文件没有记录，之后也不比较。流程照常继续。`,
    resolveChosen: (by: "agent" | "user") => (by === "agent" ? "让执行 agent 按方案解决冲突" : "选择自己解决冲突"),
    resolved: "标记冲突已解决",
    retried: (rerecord: boolean) => (rerecord ? "重新记录改动后再检查" : "再检查一次"),
    saveRequested: "保存到新分支",
    continued: (who: string) => `让 ${who} 继续`,
    stoppedByYou: "停止了团队",
    note: (text: string) => `说明：${text}`,
  },
  panel: {
    close: "关闭",
    messages: "团队消息",
    agent: (who: string) => who,
    conflict: "冲突对比",
    merged: "合并后的改动",
    tabs: { task: "任务", messages: "消息", changes: "改动", terminal: "终端", process: "进程" },
    noChanges: "还没有改动。",
    noRepo: "这个团队没有仓库，不合并，也不保存。",
    loading: "正在读取改动…",
    truncated: "改动太多，只显示了一部分。",
    more: (next: number, left: number, lines: number) =>
      `再显示 ${next} 个文件（还有 ${left} 个文件、${lines.toLocaleString("en-US")} 行没有显示）`,
    changedFiles: "改动的文件",
    outsideMark: "范围以外",
    startupFiles: "启动时生成的文件",
    perAgentNote: "每个任务的改动合并后在「合并后的改动」里一起显示。",
    notRecorded: "还没有记录改动。",
    conflictFiles: "冲突的文件",
    conflictBase: "共同的起点",
    conflictOurs: "已合并的版本",
    conflictTheirs: (task: string) => `任务「${task}」的版本`,
    absent: "（这一边没有这个文件）",
    binary: "（二进制文件，不显示）",
    cut: "（太长，只显示了开头）",
    sendToAgent: "直接发消息",
    sendToAgentHint: "主 agent 会收到同样的内容，标明是发给谁的。",
    sendToAgentLabel: (who: string) => `给 ${who} 的消息`,
    source: (task: string) => `来自任务「${task}」`,
    sourceNote: "这里只标出改动来自哪个任务，不是逐行的 AI 归因。",
    stopOne: "停止这个 agent",
    stopOneNote: "只停止这一个 agent，团队和其他 agent 继续。",
    stopTaskNote: "停止后可以继续，改动都保留。",
    stopRequested: "已要求停止，正在确认它的进程。",
    pid: "进程",
    launch: "启动",
    session: "会话",
    worktree: "worktree",
    capabilities: "能力",
    to: (who: string) => `发给 ${who}`,
    noMessages: "还没有消息。",
  },
  terminal: {
    input: "终端输入",
    tooMuchOutput: "输出太多，不再逐行朗读。",
    hint: "光标在终端里时，Esc 和 Tab 会发给程序。按 Shift+Esc 离开终端。",
    connecting: "正在连接终端…",
    live: "终端已连接。",
    reconnecting: "连接断了，正在重新连接…",
    noTerminal: "这个 agent 在对话里运行，没有终端。",
    notYet: "这个 agent 的终端还没有打开。",
    disconnected: "这个终端已断开：管理终端的后台程序停止了。C3Code 没有重新打开它。",
    unavailable: "现在连不上终端。",
    session: "登录已失效，请重新打开 C3Code。",
    retry: "再试一次",
    exited: (code: number | null, signal: number | null) =>
      signal !== null && signal !== 0
        ? `终端里的程序已结束（信号 ${signal}）。`
        : `终端里的程序已结束${code === null ? "" : `（退出码 ${code}）`}。`,
    notSent: "刚才输入的内容可能没有送到，C3Code 没有重发。",
  },
  save: {
    title: "保存结果",
    branch: "新分支名",
    branchInvalid: "分支名只能用字母、数字和 . _ / -，不能以 - 开头，不能有 ..。",
    action: "保存到新分支",
    note: "保存到新的本地分支。不会修改当前分支、未提交的改动或远程仓库，也不会推送。结果仍然是「未验证」。",
    done: (branch: string) => `已保存到本地分支 ${branch}。没有推送。`,
    moved: "你的当前分支在团队开始后有了新的提交（可能是你自己的）。新分支从团队开始时的版本出发。",
    saving: (branch: string) => `正在保存到 ${branch}…`,
    failed: "没有保存成功：",
    uncertain: "不知道是否保存成功。请用 git 查看这个分支是否存在：",
    stale: "结果在审阅后变了，之前的审阅已过期。审阅 agent 会重新审阅。",
    voided: "审阅时审阅 agent 的 worktree 被改了，这次审阅不算。",
    reviewing: "等审阅完成后才能保存。",
    merging: "正在合并各个任务的改动…",
    blocked: "有一项检查没有通过，在上方处理后才能保存。",
    conflict: "有冲突，处理后才能保存。",
    waitingTasks: "还有任务要你处理后才能合并。",
    /** Why a save did not happen; an unknown reason is shown as the server's words. */
    reason: (detail: string, branch: string): string => {
      const id = saveReasonId(detail, branch)
      return id === null ? detail : SAVE_REASON_ZH[id].replace("{branch}", () => branch)
    },
    newFiles: "合并后新增的文件",
    newFilesConfirm: "我看过这些新增的文件",
    newFilesRequired: "请先确认新增的文件。",
    tooManyNew: "新增的文件太多，无法逐一列出确认，所以不能在这里保存。",
    rework: "让一个任务返工",
    reworkTask: "任务",
    reworkNote: "希望怎么修改",
    reworkSend: "发送返工要求",
    reworkLeft: (n: number) => `这个团队还可以返工 ${n} 次。`,
    reworkNoteRequired: "请写下希望怎么修改。",
  },
  /** v0.1.2: a direct task (DIRECT-TASK-DESIGN.md). */
  direct: {
    title: "改动",
    files: (n: number) => (n === 0 ? "没有改动" : `改了 ${n} 个文件`),
    open: "看改动",
    count: (n: number) => `改动（${n}）`,
    older: "agent 正在工作。这里显示的是它上一轮结束时的改动。",
    empty: "还没有改动。agent 每做完一轮，这里就会更新。",
    message: "提交说明",
    messageRequired: "请写下提交说明。",
    branch: "分支名",
    save: "保存",
    note: "保存到本地分支。不会修改当前分支、未提交的改动或远程仓库，也不会推送。结果仍然是「未验证」。",
    again: (branch: string) => `接着保存到 ${branch}，会加一个提交。换个名字就是新分支。`,
    newFiles: "新增的文件",
    savedAll: "现在的改动都已保存。",
    saveElsewhere: "保存到另一个分支…",
    moved: "你的当前分支在任务开始后有了新的提交。保存的分支从任务开始时的版本出发。",
    why: {
      working: "agent 做完这一轮后才能保存。",
      starting: "agent 正在启动。",
      reading: "正在读取改动…",
      unapproved: "有未经审批的改动，在上方处理后才能保存。",
      unchecked: "无法确认 agent 的进程是否结束，确认后才能保存。",
    } satisfies Partial<Record<SaveReasonId, string>> as Partial<Record<SaveReasonId, string>>,
    warnings: "仓库的提醒",
    toTeam: "转成团队…",
    teamTitle: "转成团队",
    teamBody: "会新建一个团队任务，从现在显示的改动开始。这个任务保留，之后两边互不影响。",
    teamWorking: "agent 正在工作，它这一轮的改动不会带过去。",
    teamGoal: "团队的目标",
    teamGoalRequired: "请写下团队的目标。",
    teamCreate: "新建团队任务",
    teamTag: "团队",
    startedFrom: (task: string) => `从任务「${task}」的改动开始`,
    openSource: "打开原来的任务",
    earlier: "原来的任务",
    refusedTitle: "这个仓库不能用，任务还没有开始",
    refusedBody: "C3Code 的检查结果：",
    refusedNext: "改好仓库后，再检查一次。",
    recheck: "再检查一次",
  },
  confirmStopAgent: {
    title: (who: string) => `停止 ${who}？`,
    body: "只停止这一个 agent。团队和其他 agent 继续工作。它排队的消息会保留，标为「未发送」。",
    confirm: "停止这个 agent",
    cancel: "取消",
  },
  operation: { record: "记录改动", merge: "合并", review: "审阅", save: "保存" } satisfies Record<GitOperation, string>,
  /** R2, R3: the steps C3Code carries out, as the effect card names them. */
  effectStep: {
    StartLaunch: "启动 agent",
    SendTurn: "给 agent 发消息",
    AnswerApproval: "把审批结果交给 agent",
    StopLaunch: "停止 agent",
    CheckScope: "记录任务的改动",
    InspectRepo: "读取仓库",
    FinishLaunch: "结束做完的 agent",
    MergeTasks: "合并任务",
    PrepareRework: "准备返工用的 worktree",
    PrepareConflict: "准备解决冲突用的 worktree",
    RecordResolution: "记录冲突的解决",
    PrepareReview: "准备审阅用的 worktree",
    CheckReview: "检查审阅",
    SaveBranch: "保存到分支",
  } satisfies Record<Intent["_tag"], string>,
  confirmStop: {
    title: "停止整个团队？",
    body: "主 agent 和所有执行 agent 都会停止。排队的消息会保留，标为「未发送」，不会自动发送。",
    confirm: "停止团队",
    cancel: "取消",
  },
  /** The server's fixed reasons in `Agent.detail`; any other detail is shown as it is. */
  processDetail: (detail: string): string => {
    const id = processDetailId(detail)
    return id === null ? detail : PROCESS_DETAIL_ZH[id]
  },
  /** O7: installing and removing C3Code's hook. */
  hooks: {
    heading: "终端 agent 的 hook",
    setup: {
      installed: "已安装",
      "not-installed": "没有安装",
      changed: "和安装时不一样",
      disabled: "已安装，但设置关掉了所有 hook",
      unreadable: "读不懂它的设置文件",
    } satisfies Record<HookSetup, string>,
    /** What can be done about each state. */
    actions: {
      installed: ["uninstall"],
      "not-installed": ["install"],
      changed: ["install", "uninstall"],
      disabled: ["uninstall"],
      unreadable: [],
    } satisfies Record<HookSetup, ReadonlyArray<HookAction>> as Record<HookSetup, ReadonlyArray<HookAction>>,
    action: (setup: HookSetup, action: HookAction) =>
      action === "uninstall" ? "卸载……" : setup === "changed" ? "重新安装……" : "安装……",
    actionOn: (setup: HookSetup, action: HookAction, name: string) =>
      `${action === "uninstall" ? "卸载" : setup === "changed" ? "重新安装" : "安装"} ${name} 的 hook`,
    title: (action: HookAction, name: string) =>
      action === "install" ? `给 ${name} 安装 C3Code 的 hook？` : `卸载 ${name} 里 C3Code 的 hook？`,
    looking: "正在查看会改哪些文件……",
    files: "会改这些文件：",
    nothing: "没有要改的文件。",
    change: { created: "新建", changed: "修改", removed: "删除" } satisfies Record<HookFileChange["change"], string>,
    copy: (path: string) => `改之前的副本：${path}`,
    installNotes: (events: ReadonlyArray<string>) => [
      "这是你的全局设置。你自己的设置和 hook 不变。",
      "在 C3Code 的终端里，它告诉 C3Code agent 在做什么；agent 请求权限，或要运行清单里的命令（配置里的 terminal.guarded）时，它等你在 C3Code 里决定。只有你批准的才会运行。这不是安全边界。",
      "在 C3Code 的终端以外，它什么也不做。",
      `它在这些时候运行：${events.join("、")}。`,
    ],
    uninstallNotes: [
      "只去掉 C3Code 加的内容，你自己的设置和 hook 不变。安装时留的副本也会删掉；如果你后来改过设置，副本会留下。",
      "之后，C3Code 不知道终端里的 agent 什么时候做完，不会自动把消息打进终端，也没有审批卡片。",
    ],
    confirm: { install: "安装", uninstall: "卸载" } satisfies Record<HookAction, string>,
    cancel: "取消",
    close: "关闭",
    again: "重新查看",
    working: "正在修改……",
    failed: (why: string) => `什么也没有改：${why}`,
    partly: (why: string) => `没有完成：${why}`,
    done: (action: HookAction, name: string, setup: HookSetup) =>
      action === "uninstall"
        ? `已经从 ${name} 的设置里去掉。`
        : setup === "installed"
          ? `${name} 的 hook 已安装。之后启动的 agent 会用上它；已经在运行的要重新启动。`
          : `写好了，但${setup === "disabled" ? `${name} 的设置关掉了所有 hook，它还不会运行。` : "检查没有通过，请重新查看。"}`,
    kept: "你的设置在安装以后改过，所以这些副本留着：",
  },
  live: {
    newItem: (what: string, total: number) => `新的待处理事项：${what}。共 ${total} 项。`,
    handled: (left: number) => (left > 0 ? `已处理。还有 ${left} 项。` : "已处理。没有其他待处理事项。"),
    status: (who: string, status: string) => `${who}：${status}`,
    sent: "已发送",
    queued: "已加入队列",
    edited: "已修改排队的消息",
    failed: (why: string) => `没有成功：${why}`,
  },
  fault: {
    "unknown-message": "收到无法识别的消息",
    "unexpected-turn": "在 C3Code 没有开始的一轮里行动",
    "mcp-not-connected": "没有连上 C3Code",
    "wrong-tools": "工具列表不对",
    "wrong-session": "会话不对",
    "not-ready-in-time": "没有按时就绪",
    "unsupported-request": "提出了 C3Code 不能安全回答的请求",
    "forbidden-action": "做了不允许的操作（运行命令、改文件、上网或启动其他 agent）",
    "safeguard-missing": "没有确认保护插件已加载",
  } satisfies Record<FaultReason, string>,
  time: (iso: string) => new Date(iso).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
  esc: "Esc 关闭",
} as const

/** T with any string where T has one: the same words for a direct task. */
type Loose<A> = A extends string
  ? string
  : A extends (...args: infer P) => string
    ? (...args: P) => string
    : { readonly [K in keyof A]: Loose<A[K]> }
type Some<A> = A extends string | ((...args: never) => unknown) ? A : { readonly [K in keyof A]?: Some<A[K]> }
export type Words = Loose<typeof T>

/** What reads differently when one agent works with the user: there is no team and no lead. */
const DIRECT: Some<Words> = {
  leadLabel: "agent",
  leadFixed: "开始后不能更换 agent",
  composerPlaceholder: "接着说…",
  composerLabel: "给 agent 的消息",
  stopTeam: "停止任务",
  projectBase: "任务从这个提交开始",
  costNote: "agent 会消耗你的订阅额度或费用。C3Code 的时间限制不是费用上限。",
  notice: {
    "terminal-workers": (name, gate) =>
      T.notice["terminal-workers"](name, gate).replace(
        "用 c3code 命令和团队往来",
        "用 c3code 命令接收你从这里发的消息",
      ),
    "no-resume": (name) => `${name} 重启后恢复：不可用。继续时开新会话，并带上最近的对话。`,
  },
  capability: { resumeNo: "不可用：继续时开新会话，并带上最近的对话" },
  terminalAgent: { resume: "C3Code 重启时，它会继续运行。停止后再继续，会开新会话，并带上最近的对话。" },
  tray: {
    failedBody: "C3Code 不会自动重试。可以让它继续，或者停止任务。",
    unconfirmedTitle: () => "有未经审批的改动",
    unconfirmedBody:
      "这个 agent 的 CLI 不会为每个改动询问，这些改动没有对应的审批。确认后才能保存。不想要的话，直接告诉它怎么改。",
    agentStoppedBody: "它的改动和消息都保留着。可以让它继续：会开新会话，并带上最近的对话。",
    agentLimitBody:
      "这是每个 agent 的时间限制，等你处理的时间不算在内。它的改动和消息都保留着。可以让它继续：会开新会话，带上最近的对话，并重新计时。",
    agentExitedBody: "C3Code 不会自动重启它。它的改动都保留着。可以让它继续：会开新会话，并带上最近的对话。",
    unapprovedBody: "它的 CLI 不会为这些操作询问。保存前会再列出，由你确认。",
    faultTitle: "任务已因限制停止",
    resume: "继续任务",
    effectRedoNote: "在你决定之前，不能保存。重做前 C3Code 会先检查当前状态，已经不需要的就不做。",
  },
  strip: { region: "agent", stopAll: "停止任务" },
  stream: {
    stopped: "任务已停止",
    interrupted: "任务已中断",
    stopping: "正在停止任务…",
    stopUnknown: "无法确认是否停止：还有进程状态无法确认。确认前不能继续或保存。",
    resumed: "继续了任务",
    confirmedUnapproved: () => "确认了没有经过审批的改动",
    saveRequested: "保存到分支",
    stoppedByYou: "停止了任务",
  },
  panel: { merged: "改动", noRepo: "C3Code 没有仓库可用，所以没有改动可看，也不能保存。" },
  confirmStop: {
    title: "停止这个任务？",
    body: "agent 会停止，它的改动都保留。排队的消息会保留，标为「未发送」，不会自动发送。",
    confirm: "停止任务",
  },
}

const merged = (base: object, over: object): object =>
  Object.fromEntries(
    Object.entries(base).map(([key, value]: [string, unknown]) => {
      const other = (over as Record<string, unknown>)[key]
      if (other === undefined) return [key, value]
      return [key, typeof other === "object" && other !== null ? merged(value as object, other) : other]
    }),
  )
const DIRECT_WORDS = merged(T, DIRECT) as Words

/** The words for a team, or for a direct task. */
export const wordsOf = (team: { readonly mode?: "direct" } | null): Words =>
  team?.mode === "direct" ? DIRECT_WORDS : T

/** {branch}: the name the user gave. */
const SAVE_REASON_ZH: Record<SaveReasonId, string> = {
  noAgent: "这个任务没有 agent。",
  unchecked: "无法确认 agent 的进程是否结束。",
  starting: "agent 正在启动。",
  working: "agent 正在工作，等它做完再保存。",
  reading: "C3Code 还在读取改动，请稍后再试。",
  nothing: "没有可以保存的改动。",
  unapproved: "有未经审批的改动，请先处理。",
  notSeen: "改动和你看到的不一样了，请再看一遍。",
  filesChanged: "agent 上一轮结束后，文件又变了。请再看一遍改动。",
  configChanged:
    "任务开始后，仓库的 git 配置或 hooks 变了。可能是你改的，也可能是 agent 运行的命令改的。请先检查，再点一次保存就算接受。",
  configUnreadable: "读不到仓库的 git 配置。",
  noCommit: "没能生成提交。",
  noBranch: "没能写入分支。",
  invalid: "git 不接受这个分支名，请换一个。",
  movedSince: "上次保存后，{branch} 又被改过。请换一个名字。",
  exists: "已经有叫 {branch} 的分支，C3Code 没有动它。请换一个名字。",
  checkedOut: "{branch} 正在某个文件夹里检出。请换一个名字。",
}

const PROCESS_DETAIL_ZH: Record<ProcessDetailId, string> = {
  neverStarted: "没有启动过",
  restartedBeforeStart: "C3Code 重启时它还没有启动",
  restartedUnchecked: "C3Code 重启过，还没有检查它的进程",
  noneFound: "没有找到这次启动的进程",
  stillRunning: "这次启动的进程还在运行",
  notChecked: "无法检查这次启动的进程",
  noProgram: "这台电脑上没有为它配置程序",
  noWorktree: "没能建立它的 worktree",
  repoRefused: "C3Code 不能用这个仓库",
  noTerminal: "没能在终端里启动它的程序",
  tooLong: "任务太长，放不进程序的命令行",
}
