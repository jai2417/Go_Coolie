import React, { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { apiRequest } from '../services/api';
import type { ChatMessage } from '../types';
import { useToast } from '../hooks/useToast';

interface ChatPanelProps {
  bookingId: number;
  currentRole: 'CUSTOMER' | 'WORKER';
  peerName: string;
}

export const ChatPanel: React.FC<ChatPanelProps> = ({ bookingId, currentRole, peerName }) => {
  const { toast } = useToast();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let active = true;
    const fetchNow = () => {
      apiRequest<{ messages: ChatMessage[] }>(`/bookings/${bookingId}/messages`)
        .then((res) => {
          if (active) setMessages(res.messages);
        })
        .catch(() => undefined);
    };
    fetchNow();
    const id = setInterval(fetchNow, 4000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [bookingId]);

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      const res = await apiRequest<{ messages: ChatMessage[] }>(`/bookings/${bookingId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ message_text: text.trim() }),
      });
      setMessages(res.messages);
      setText('');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to send message', 'error');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="gc-card p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between border-b border-border pb-2.5">
        <div className="text-xs font-bold uppercase tracking-wider text-mid">
          Chat with {peerName}
        </div>
        <span className="text-[11px] text-sage font-semibold">Live</span>
      </div>

      <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
        {messages.length === 0 ? (
          <div className="text-center text-xs text-muted py-6">
            No messages yet. Say hello to coordinate details.
          </div>
        ) : (
          messages.map((m) => {
            const isMine = m.sender_role === currentRole;
            return (
              <div
                key={m.id}
                className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[82%] px-3.5 py-2 rounded-lg text-sm ${
                    isMine
                      ? 'bg-gold text-white rounded-br-none'
                      : 'bg-parchment text-charcoal border border-border rounded-bl-none'
                  }`}
                >
                  {m.message_text}
                </div>
                <span className="text-[10px] text-muted mt-0.5 px-1">
                  {new Date(m.created_at).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            );
          })
        )}
      </div>

      <form onSubmit={handleSend} className="flex gap-2">
        <input
          className="gc-input py-2.5 text-sm"
          placeholder={`Message ${peerName}...`}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="submit"
          disabled={sending || !text.trim()}
          className="gc-btn-gold px-4 py-2.5 flex items-center gap-1.5 shrink-0"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
};
