import { useRef } from "react";
import { ChatHeader } from "./ChatHeader";
import { Composer } from "./Composer";
import { MessageList, type MessageListHandle } from "./MessageList";
import { useChatStream } from "./useChatStream";
import "./ChatPanel.css";

export function ChatPanel({ project }: { project: { id: string; name: string } | null }) {
  const base = project ? `/api/projects/${project.id}/chat` : null;
  const chat = useChatStream(base);
  const list = useRef<MessageListHandle>(null);

  const reset = async () => {
    if (!base || chat.busy || !confirm(`Start a new chat for ${project!.name}? The board is unaffected.`)) return;
    await chat.reset();
    list.current?.jump("instant");
  };

  return (
    <aside className="chat">
      <ChatHeader project={project} planner={chat.planner} models={chat.models} busy={chat.busy} saving={chat.saving} onChoose={chat.choose} onReset={reset} />
      <MessageList ref={list} channel={base} events={chat.events} queue={chat.queue} busy={chat.busy} snapshot={chat.snapshot} arrival={chat.arrival} onUnqueue={chat.unqueue} />
      <Composer project={project} busy={chat.busy} saving={chat.saving} onSend={chat.send} />
    </aside>
  );
}
