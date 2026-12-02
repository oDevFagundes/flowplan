"use client";
// An agent's reply in a comment (agent-reply.tsx) for the comment lists of
// the workspace shell: its Markdown renderer (marked), the run's suggestions
// and the agent styles load with the first such reply, not with every page
// (scripts/quality-check.mjs measured +17 KB in the shell before).
import dynamic from "next/dynamic";
import type { AgentReplyView } from "@/lib/agents/mentions";
import type { T } from "./mention-notice";

export const AgentReplyContent = dynamic(() => import("./agent-reply").then((m) => m.AgentReplyContent), { ssr: false });

export const agentReplyAuthor = (reply: AgentReplyView, t: T) =>
  t(`${reply.agent.name} für ${reply.personName}`, `${reply.agent.name} for ${reply.personName}`);
