/**
 * Phrases C3Code itself must never show (ui-design 3.2, 4.3.1; M7 criterion 6). An agent's
 * own words may contain them; those are shown only inside a quote that names the agent.
 */
export const FORBIDDEN = ["已验证", "已确认全部退出", "没有遗留的进程"] as const
