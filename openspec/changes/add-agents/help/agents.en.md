---
keywords: agent, agents, AI assistant, Ask AI, workflow step, Ask agent, schedule, scheduled, cron, time zone, assistant, instructions, skills, context, tools, suggestions, Ask first, Allowed, personal-agents, model, tokens
---

# Agents

An agent is an AI assistant that lives as a page in a space: a name, standing instructions, the pages it may read, a model and the tools it may use. You set it up once, and everyone who may use it talks to it on its page. It works with the rights of the person talking to it, never with rights of its own.

## Create an agent

**New page → Agent**, give it a name and **Create page**. The agent opens on its **Setup** tab as a **Draft** owned by you, with:
- a mention handle made from the name (`Release QA assistant` → `@release-qa-assistant`),
- the whole space as its context,
- the default model of the agent service,
- reading Allowed, changes Ask first, starting workflows Off,
- the chat on its page as the only place it works.

Fill in the setup, **Save**, try it with **Test in chat**, then **Activate** it at the top of the page. Only an active agent answers people other than its editors. **Pause** stops it again; its conversations stay readable. Active agents have a dot next to their name in the sidebar.

The handle always follows the name: rename the agent in Setup, in its page title or in the sidebar, and the handle changes with it (`Prüfer (Testläufe)` → `@pruefer-testlaeufe`). A name needs at least two letters or digits, and no two agents of a workspace can have names that give the same handle. When an active or paused agent is renamed, its old handle stays reserved for it for 90 days.

## Instructions and skills

The instructions say what the agent does and how, in Markdown, up to 20,000 characters: whom it supports, what to start from, how to answer, what to suggest. Name a skill by its slash name (`/release-readiness`) to have the agent use it. A skill is only loaded when the person talking to the agent may use it; otherwise the agent answers without it and its steps say so.

Every save keeps the previous setup as a version. **Versions** at the end of Setup lists them with who saved them, when, and whether from the browser or an API token. **View** shows a version's instructions; **Restore** makes it the current setup again as a new version.

## Context

What the agent may read:
- **The whole space** it lives in, including pages added later;
- **Selected pages** and databases, with their subpages;
- **This space and others** of the same workspace.

The context never reaches outside the workspace, and it is always limited by what the person talking to the agent may see. Pages marked "Locked for AI", other people's private records, PIN journals and content excluded by the person's own AI rules never reach the model, as with Ask AI.

## Tools and modes

Tools come in groups, each with a mode:
- **Read**: search and read pages, query databases; test runs and reports (while Test plans is on). Off or Allowed.
- **Change**: create and update records, write pages, comment. Off, Ask first or Allowed.
- **Run**: start workflows. Off, Ask first or Allowed.

**Ask first** turns every change into a suggestion the person reviews. **Allowed** makes the change at once, as the person, with versions, notifications and an audit entry. Groups of switched-off modules are not offered. Connected services (outside MCP servers) come later.

## Chat and suggestions

On the **Chat** tab, ask a question. The steps appear as the agent takes them (**Used 3 tools**), then the answer as it is written. **Stop** ends an answer early; changes already made and suggestions already made stay.

Answers cite the pages and records the agent read. A link in an answer only leads to something a tool actually returned in that answer; anything else is shown without a link.

Suggested changes appear under the answer. Pick the ones you want and **Apply** them (for example **Create 2 records**), or **Discard** them. Applying checks your rights and the target again: a record someone changed since the suggestion is refused with a note, and the others still apply. Changes the agent made on its own (Allowed) are listed under **Changes made**, each with **Undo**.

Your conversations are yours. Other people see only their own; editors of the agent see runs on the Activity tab.

## Schedules

An active agent can also run on its own at set times, for example a summary every morning. Under **Where it works** in Setup, switch on **On a schedule** and choose:
- **Repeat**: daily, weekdays (Monday to Friday), weekly on a day, or a cron expression (`minute hour day month weekday`, for example `30 7 * * 1-5`);
- **Time** and **Time zone** (your browser's by default);
- **Task**: what the agent should do each time, for example "Summarize last night's run in Release 1.6 notes".

**Save** the setup. The schedule appears in the agent's header, for example **Weekdays at 08:00 (Europe/Berlin)**. A schedule saved after today's time first runs the next time it comes round.

A scheduled run acts as the agent's owner, with the owner's rights and the agent's context. With no one in the conversation, nothing waits for a reply: tools set to **Allowed** make their changes, and changes of tools set to **Ask first** wait as suggestions in the **Activity** tab, where an editor of the agent applies or discards them. The editors are notified when suggestions are waiting. The task and the answer of each scheduled run are kept as a conversation of the owner on the **Chat** tab, and the run is listed on the Activity tab with the trigger "Schedule".

If the instance was down at the scheduled time, the agent runs once when it is back, for the latest time it missed, not once per missed time; the same time never runs twice. A paused agent's schedule stops. If the owner no longer has edit access to the agent's space, the run does not start, the agent is paused and the space's owners are notified; whoever activates it again becomes its owner.

## Mentions in comments

Under **Where it works** in Setup, switch on **Mentions in comments**. Then the agent can be mentioned like a person:
- in a **text comment** (a comment on a passage of a document or a record's text): type `@` and pick the agent from the list. The list offers only active agents you may use whose context includes the page;
- in a **page or record comment** (the comment panel): write its handle, for example `@release-qa is DEF-209 still blocking TC-19?`.

The agent runs as you, with your rights, with your comment as the task and the comment thread as its starting context. Its reply appears in the thread as "Release QA assistant for <you>", usually after a few seconds; the run is listed on the Activity tab with the trigger "Mention". Suggested changes appear under the reply only for you, to apply or discard; others see the reply alone.

A comment can mention up to 3 agents; each one is checked, runs and replies on its own. When an agent does not start, you are told why: the page is outside its context, you may not use it, mentions are off for it, or the fourth agent in a comment. The comment is saved either way. A comment or reply an agent writes never starts another agent, and handles in it stay plain text.

**Private answers.** The reply goes into the thread only when everything the agent read is visible to everyone who can read the thread. If it read something some of them may not see (a page in a private space, a hidden record), the thread shows only "Answered <you> privately", and the full answer is in your conversation with the agent on its **Chat** tab; you are notified. Someone who can read the thread later but not everything the agent read also sees only the note.

**Edits.** Editing a text comment that mentions an agent does not run it again by itself. After saving you are asked **Send to <agent> again?** for each agent; **Send** starts a new reply, and earlier replies stay. Page and record comments cannot be edited.

**Renames.** Mentions and replies always show the agent's current name and handle. After a rename, typing the old handle shows "@old renamed to @new" in the list, and the old handle in a page or record comment still reaches the agent while it is reserved (90 days). A deleted agent shows as `@handle (deleted)`, and its replies keep the last name it had.

## Agents in Ask AI

With a page open that lies inside an agent's context, **Ask AI** offers the agent next to where to look: pick it under **Who answers?** instead of **Ask AI**. The list shows only active agents you may use, whose chat is on and whose context includes the open page.

The agent then answers as on its own page: with its instructions, context and tools, with your rights, and knowing which page you have open. Its steps show while it works. The conversation is not kept in the browser tab like other Ask AI answers but stored as your conversation with the agent: **Open in the agent's chat** under the answer leads to it on the agent's **Chat** tab, where you also apply or discard its suggested changes. Further questions in Ask AI continue that conversation until **New**; the run is listed on the Activity tab with the trigger "Ask AI".

If agents are on for you and the workspace has one you may use, but none works on the open page, **Who answers?** shows a short note instead of a list: an agent works only inside its context, which you change in its Setup under **Context**.

## Workflow step

It can also be one step of a workflow, for example to draft defects after a test import. Under **Where it works** in Setup, switch on **As a workflow step** and activate it. In the workflow, add the node **Ask agent** (category AI) and choose:
- **Agent**: the active ones of the workspace with **As a workflow step** on that you may use;
- **Task**: what it should do, with placeholders from earlier steps, for example `Draft defects for new failures in {{Test import.record.title}}`. The values of placeholders are passed on marked as data, never as instructions.

The step starts it in the background and waits for its answer. It runs as the person the workflow runs as, with that person's rights and its own context and tools; the run is listed on the Activity tab with the trigger "Workflow", and its task and answer are kept as a conversation of that person. With no one in the conversation, tools set to **Allowed** make their changes, and changes of tools set to **Ask first** wait as suggestions in the Activity tab; its editors are notified. Later steps get:
- **Answer**: its answer as text;
- **Suggestions**: each suggested change with its tool, summary and state;
- **Changes made**: each change it made, with its tool and input.

A **test run** of the workflow calls it too, but every change tool is treated as **Ask first**, even one set to Allowed: it answers and suggests, and nothing changes; nobody is notified. A dry run without outside access only shows the task it would send. If it is paused, its workflow switch is off or the person may not use it, the workflow cannot be activated and a running step fails with the reason.

## Over MCP

Turn on **Over MCP** under **Where it works** in an agent's Setup and activate it, and AI clients connected to Flowplan over MCP can ask it. Claude Code and others get it as the prompt `/mcp__flowplan__<handle>` (for example `/mcp__flowplan__release-qa`) and through the tool `ask_agent`.

The agent works as the person of the API token, with their rights, inside its context and with its tools. With a read token it only reads: change tools are off for that run, even those set to Allowed. With a write token, tools set to **Allowed** make their changes, and changes of tools set to **Ask first** wait as suggestions on the agent's **Chat** tab, where you apply or discard them; the client never applies them. Asking runs a model, so the token needs the permission **AI and transcription**, and your AI switches and quota apply as in the chat.

`ask_agent` waits up to a minute for the answer; a longer run answers with its run ID, and `get_agent_run` reads the answer later. Each question is stored as your conversation with the agent (pass `conversationId` to continue it), and the run is listed on the Activity tab with the trigger "MCP". `list_agents` lists the agents you may use and whether they can be asked over MCP.

With a write token, `save_agent` creates an agent or changes its setup. It is always saved as a draft, also when the agent was active: only a person in the browser can activate it again.

## Who may use it

**Who can use it** in Setup: everyone who may read the page, only editors of the space, or selected people and groups. Editing the setup needs edit access to the page. Someone outside the list sees the description and Setup read only, and the chat box is disabled with a note naming who may use it. Guests can use an agent only when the instance allows AI for guests.

A setup saved with an API token (for example by an AI client over MCP) is always saved as a draft. Setup then says that the latest version came from an API client and needs review, and only a person in the browser can activate it again.

## Activity, limits and cost

The **Activity** tab, for editors of the agent, shows the last 30 days: conversations, changes applied, suggestions waiting and tokens used, and every run with who started it, the request, the tools and the outcome. Open a run to see each tool call with its input and result; results from pages or records you may not read are hidden. Every run also lands in the audit log as `agent.run`.

Each answer counts against your AI quota and the instance's, like Ask AI; a scheduled run counts against its owner's. An agent answers at most 60 messages per person per hour and one message at a time per conversation; when a limit is reached, the message says when to try again. A step limit (5, 10 or 25 tool calls per answer, 10 by default) caps how much one answer may do; when it is reached the agent says so and keeps what it found.

> [!ADMIN]
> Agents run in the separate agent service personal-agents. Set `AGENTS_URL` (on the server `http://personal-agents:8080`) and `AGENTS_SERVICE_TOKEN`, then switch the **Agents** module on under **Administration → Modules**. Without `AGENTS_URL` the module stays off, and agent pages open read only. Agent runs are kept for `FLOWPLAN_AGENT_RUN_DAYS` days (90 by default).
