"use client";
// The comment box of a page or a record with the "@" list (openspec
// add-comment-mention-list): a plain <textarea> or <input> – the comment
// stays plain text – and a floating list of the agents and people this
// person may mention here, from /api/threads/mentions (the same source as
// the text comment composer). A pick inserts what the server already
// resolves when the comment is saved: "@handle" for an agent
// (textAgentIds), "@Full Name" for a person (commentTextMentions).
import { Robot } from "@phosphor-icons/react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import { serverMessage } from "@/lib/server-message";
import {
  insertTextMention,
  mentionedAgentIds,
  offeredMentions,
  textMentionQuery,
  type MentionAgent,
  type TextMentionRange,
} from "@/lib/mention-trigger";
import { useT } from "./i18n";
import { Avatar } from "./ui";

export type MentionChoice = { id: string; name: string; email: string; kind?: "agent"; handle?: string; renamedFrom?: string };
type Field = HTMLTextAreaElement | HTMLInputElement;
// The "@" that was picked from or closed: it stays closed while the text
// up to it is the same.
type Closed = { from: number; prefix: string };
const LIST_ROOM = 260;

export function MentionField({
  value,
  onChange,
  pageId,
  rowId,
  multiline = false,
  onKeyDown,
  className,
  ...rest
}: {
  value: string;
  onChange: (value: string) => void;
  pageId: string;
  rowId?: string;
  multiline?: boolean;
  onKeyDown?: (event: KeyboardEvent<Field>) => void;
  className?: string;
  placeholder?: string;
  maxLength?: number;
  required?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const t = useT();
  const listId = useId();
  const field = useRef<Field | null>(null);
  const caret = useRef<number | null>(null);
  // Every agent the list has shown, to find the ones the text mentions.
  const seen = useRef(new Map<string, MentionAgent>());
  const [range, setRange] = useState<TextMentionRange | null>(null),
    [choices, setChoices] = useState<MentionChoice[]>([]),
    [active, setActive] = useState(0),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [below, setBelow] = useState(false);

  // A ref, not state: onSelect can follow a key in the same event, before
  // a re-render.
  const closed = useRef<Closed | null>(null);
  const setClosed = (mark: Closed | null) => void (closed.current = mark);
  const closedAt = (text: string, mark: Closed | null) =>
    mark && text.slice(0, mark.from + 1) === mark.prefix ? mark.from : null;
  const update = (el: Field) => {
    if (el.selectionStart === null || el.selectionStart !== el.selectionEnd) return setRange(null);
    const mark = closedAt(el.value, closed.current);
    if (closed.current && mark === null) setClosed(null);
    const next = textMentionQuery(el.value, el.selectionStart, mark);
    setRange((now) => (now && next && now.from === next.from && now.to === next.to && now.query === next.query ? now : next));
  };
  const close = () => {
    if (range) setClosed({ from: range.from, prefix: value.slice(0, range.from + 1) });
    setRange(null);
  };

  // The text without the "@query" being typed: what it mentions already.
  const others = range ? value.slice(0, range.from) + value.slice(range.to) : value;
  // Narrowed here too, by the server's rules (inlineMentionCandidates): an
  // answer to an earlier query never offers what no longer matches.
  const q = (range?.query || "").trim().replace(/^@/, "").toLocaleLowerCase();
  const matching = choices.filter((c) =>
    c.kind === "agent"
      ? c.renamedFrom
        ? !!q && c.renamedFrom.startsWith(q)
        : !q || (c.handle || "").includes(q) || c.name.toLocaleLowerCase().includes(q)
      : c.name.toLocaleLowerCase().includes(q) || c.email.toLocaleLowerCase().includes(q),
  );
  const shown = offeredMentions(matching, mentionedAgentIds(others, [...seen.current.values()]));
  const agents = shown.filter((c) => c.kind === "agent"),
    people = shown.filter((c) => c.kind !== "agent"),
    ordered = [...agents, ...people];
  const current = ordered.length ? Math.min(active, ordered.length - 1) : -1;
  const open = !!range;

  const pick = (choice: MentionChoice) => {
    if (!range) return;
    const next = insertTextMention(value, range, choice.kind === "agent" ? choice.handle || choice.name : choice.name);
    caret.current = next.cursor;
    setClosed({ from: range.from, prefix: next.text.slice(0, range.from + 1) });
    setRange(null);
    setChoices([]);
    onChange(next.text);
  };

  // After a pick the cursor goes behind the inserted mention.
  useLayoutEffect(() => {
    const el = field.current;
    if (el && caret.current !== null && el.value === value) {
      el.focus();
      el.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  }, [value]);

  // Above the field, below it when there is no room above.
  useLayoutEffect(() => {
    if (open && field.current) setBelow(field.current.getBoundingClientRect().top < LIST_ROOM);
  }, [open]);

  // Asked 150 ms after the last keystroke; a newer question cancels the older.
  const query = range?.query ?? null,
    from = range?.from ?? -1;
  useEffect(() => {
    if (query === null) {
      setChoices([]);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setActive(0);
    setError("");
    const timer = setTimeout(() => {
      void fetch(`/api/threads/mentions?page=${pageId}${rowId ? `&row=${rowId}` : ""}&q=${encodeURIComponent(query.trim())}`, {
        signal: controller.signal,
        cache: "no-store",
      })
        .then(async (r) => {
          const data = await r.json();
          if (!r.ok) throw new Error(serverMessage(data.error) || t("Personen konnten nicht geladen werden.", "People could not be loaded."));
          if (controller.signal.aborted) return;
          const list = (Array.isArray(data) ? data : []) as MentionChoice[];
          for (const c of list)
            if (c.kind === "agent" && c.handle)
              seen.current.set(`${c.id}:${c.renamedFrom || ""}`, { id: c.id, handle: c.handle, renamedFrom: c.renamedFrom });
          setChoices(list);
          // A space typed without a match closes the list.
          if (!list.length && /\s$/.test(query)) {
            setClosed({ from, prefix: (field.current?.value || "").slice(0, from + 1) });
            setRange(null);
          }
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError((e as Error).message);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 150);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, from, pageId, rowId]);

  const keyDown = (e: KeyboardEvent<Field>) => {
    if (open && !e.nativeEvent.isComposing) {
      if (e.key === "Escape") {
        // Only the list closes; the panel around stays open.
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      if (ordered.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        setActive((current + (e.key === "ArrowDown" ? 1 : -1) + ordered.length) % ordered.length);
        return;
      }
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
      if (plain && (e.key === "Enter" || e.key === "Tab") && (ordered.length || loading)) {
        // Enter picks and never posts while the list is open.
        e.preventDefault();
        if (ordered[current]) pick(ordered[current]);
        return;
      }
    }
    onKeyDown?.(e);
  };

  const shared = {
    ...rest,
    value,
    className,
    role: multiline ? undefined : "combobox",
    "aria-autocomplete": "list" as const,
    "aria-expanded": open,
    "aria-controls": open ? listId : undefined,
    "aria-activedescendant": open && current >= 0 ? `${listId}-${current}` : undefined,
    onChange: (e: { currentTarget: Field }) => {
      onChange(e.currentTarget.value);
      update(e.currentTarget);
    },
    onSelect: (e: SyntheticEvent<Field>) => update(e.currentTarget),
    onKeyDown: keyDown,
    onBlur: () => setRange(null),
  };
  // Two people of the same name: their e-mail tells them apart.
  const twice = new Set(people.map((p) => p.name).filter((n, i, all) => all.indexOf(n) !== i));
  const option = (choice: MentionChoice, index: number) => (
    <div
      role="option"
      id={`${listId}-${index}`}
      key={`${choice.kind || "person"}-${choice.id}-${choice.renamedFrom || ""}`}
      aria-selected={index === current}
      className={choice.kind === "agent" ? "mention-option agent" : "mention-option"}
      onMouseDown={(e) => e.preventDefault()}
      onMouseEnter={() => setActive(index)}
      onClick={() => pick(choice)}
    >
      {choice.kind === "agent" ? (
        <>
          <span className="mention-option-icon" aria-hidden>
            <Robot size={14} />
          </span>
          <span className="mention-option-text">
            <span>{choice.name}</span>
            <small>
              {choice.renamedFrom
                ? t(`@${choice.renamedFrom} heißt jetzt @${choice.handle}`, `@${choice.renamedFrom} renamed to @${choice.handle}`)
                : `@${choice.handle}`}
            </small>
          </span>
        </>
      ) : (
        <>
          <span aria-hidden>
            <Avatar name={choice.name} userId={choice.id} small />
          </span>
          <span className="mention-option-text">
            <span>{choice.name}</span>
            {twice.has(choice.name) && choice.email && <small>{choice.email}</small>}
          </span>
        </>
      )}
    </div>
  );
  return (
    <div className={`mention-field${multiline ? " multiline" : ""}`}>
      {multiline ? (
        <textarea {...shared} ref={(el) => void (field.current = el)} />
      ) : (
        <input {...shared} ref={(el) => void (field.current = el)} />
      )}
      {open && (
        <div className={`comment-mention-picker mention-field-list${below ? " below" : ""}`}>
          <div id={listId} role="listbox" aria-label={t("Erwähnen", "Mention")}>
            {agents.length > 0 && (
              <div role="group" aria-labelledby={`${listId}-agents`}>
                <div className="mention-group" id={`${listId}-agents`} role="presentation">
                  {t("Agenten", "Agents")}
                </div>
                {agents.map((c, i) => option(c, i))}
              </div>
            )}
            {people.length > 0 && (
              <div role="group" aria-labelledby={`${listId}-people`}>
                <div className="mention-group" id={`${listId}-people`} role="presentation">
                  {t("Personen", "People")}
                </div>
                {people.map((c, i) => option(c, agents.length + i))}
              </div>
            )}
          </div>
          {error ? (
            <p role="alert">{error}</p>
          ) : loading && !ordered.length ? (
            <p role="status">{t("Wird geladen …", "Loading …")}</p>
          ) : !ordered.length ? (
            <p role="status">
              {range.query.trim()
                ? t(`Keine Person und kein Agent passt zu „${range.query.trim()}“.`, `No person or agent matches “${range.query.trim()}”.`)
                : t("Keine Person und kein Agent zum Erwähnen.", "No person or agent to mention.")}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
