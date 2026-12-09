# Email to Anthropic (English draft)

> Date: 2026-12-09. Based on M8-QUESTIONS.md section "1 and 5" on main. Not legal advice.
> Fill in the placeholders in brackets. Re-read the linked pages before sending, in case they changed.

**Subject:** Request for confirmation: free open-source local app that runs users' own Claude Code

---

Hello,

I'm the developer of C3Code, a free, open-source (Apache-2.0) desktop app that coordinates several coding agents, including Claude Code and OpenAI Codex, on the user's own computer. Before our first public release, I'd like to confirm that the way C3Code runs Claude Code is within your terms, and to request approval if any part of it needs one.

**About C3Code**

- It runs entirely on the user's machine. There is no hosted service.
- It is free. We do not charge for it, and we do not resell or pay for Claude usage. Each user brings their own Claude account or API key.
- We do not collect, store or forward Claude credentials, and we do not modify Claude Code.

**How C3Code runs Claude Code**

1. **Terminal mode (default).** C3Code opens a terminal and starts the user's own installed `claude` there, just as if the user had started it themselves. Claude Code shows its own interface, the user can type into it, and it uses whatever sign-in the user has set up (a Claude subscription or an API key). C3Code passes the task as the first prompt.
   To show each agent's status and let the user answer permission prompts from C3Code's window, C3Code adds a hook to `~/.claude/settings.json`. It backs up the file first and removes the hook on uninstall. Outside C3Code's terminals the hook does nothing, and it only talks to C3Code on the same machine.
2. **Chat view (optional).** C3Code uses the Claude Agent SDK to start the user's installed Claude Code. By default it uses the user's own `ANTHROPIC_API_KEY`, passed only to Claude Code. The user may instead choose the subscription they already signed in to in Claude Code.

We have read the Legal and compliance page and the Agent SDK overview. We understand that third-party products may not offer claude.ai login or subscription usage without prior approval, and that a product running Claude Code must not remove or restrict its sign-in methods. We'd like to make sure we get this right.

**Our questions**

1. Is terminal mode permitted for a free, open-source local app, including users who are signed in with a Claude subscription, and including the status and permission hook?
2. In the optional chat view, may the Agent SDK drive a Claude Code that the user signed in to with their own subscription? Or must we require an API key there? If we require an API key, does that conflict with the rule against restricting Claude Code's sign-in methods?
3. May we ship the Claude Agent SDK as an npm dependency installed with C3Code, for example inside a packaged macOS app? Or should users install it themselves?
4. If any of the above needs prior approval, how do we request it?
5. Is there anything else we must show users or agree to, such as commercial terms?

I'm happy to share more detail, the source code or a short demo. The repository is at [repository link].

Thank you for your time.

Best regards,
[Your name]
C3Code
