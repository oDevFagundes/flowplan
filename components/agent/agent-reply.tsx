"use client";
// An agent's reply to a mention in a comment (openspec add-agents §9, task
// 9.5): shown as "<agent> for <person>", the answer as Markdown – or, when
// it went privately to the person (or this viewer may not see everything
// the run read), only a note. Suggestions of the run show under it only for
// the person who mentioned the agent. Handles in the answer stay plain text.
import { useCallback, type ReactNode } from "react";
import { Robot } from "@phosphor-icons/react";
import { AiMarkdown } from "../ai-markdown";
import { useT } from "../i18n";
import { pageLocationHash } from "@/lib/page-location";
import type { AgentReplyView } from "@/lib/agents/mentions";
import "@/app/agent.css";
import { flowplanLink } from "./model";
import dynamic from "next/dynamic";
import type { T } from "./mention-notice";

// The suggestions' card of the agent chat, loaded only for the person's own replies.
const RunChanges = dynamic(() => import("./agent-chat").then((m) => m.RunChanges), { ssr: false });

export const agentReplyAuthor = (reply: AgentReplyView, t: T) =>
  t(`${reply.agent.name} für ${reply.personName}`, `${reply.agent.name} for ${reply.personName}`);

const open = (pageId: string, rowId?: string) => {
  location.hash = pageLocationHash({ pageId, ...(rowId ? { rowId } : {}) });
};

export function AgentReplyContent({ reply, onChanged }: { reply: AgentReplyView; onChanged?: () => void }) {
  const t = useT();
  const renderLink = useCallback((href: string, label: ReactNode[], key: string) => {
    const target = flowplanLink(href);
    if (!target) return null;
    return (
      <a key={key} href={pageLocationHash(target)}>
        {label}
      </a>
    );
  }, []);
  const agentLink = reply.agent.deleted ? null : pageLocationHash({ pageId: reply.agent.pageId });
  return (
    <div className="agent-reply">
      {reply.answer !== null ? (
        <AiMarkdown text={reply.answer} renderLink={renderLink} />
      ) : (
        <p className="agent-reply-note">
          <Robot size={14} aria-hidden />{" "}
          {reply.mine ? (
            <>
              {t("Dir privat geantwortet", "Answered you privately")}
              {agentLink && (
                <>
                  {" · "}
                  <a href={agentLink}>{t("Antwort in deiner Unterhaltung öffnen", "Open the answer in your conversation")}</a>
                </>
              )}
            </>
          ) : reply.private ? (
            t(`Privat an ${reply.personName} geantwortet`, `Answered ${reply.personName} privately`)
          ) : (
            t(`An ${reply.personName} geantwortet; die Antwort nutzt Inhalte, die du nicht sehen kannst.`, `Answered ${reply.personName}; the answer uses content you cannot see.`)
          )}
        </p>
      )}
      {reply.run && <RunChanges run={reply.run} pages={[]} onOpen={open} onError={() => onChanged?.()} onChanged={() => onChanged?.()} />}
    </div>
  );
}
