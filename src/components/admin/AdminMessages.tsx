import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  deleteContactMessage,
  subscribeContactMessagesAdmin,
  type ContactMessageItem,
} from '../../services/socialService.ts';
import { formatDate } from '../../utils/markdown.ts';
import { safeHref } from '../../utils/safeUrl.ts';
import { useToast } from './AdminToast.tsx';

type MessageFilter = 'all' | 'unread' | 'read';

const READ_STORAGE_KEY = 'pc_admin_read_messages';

function getStoredReadIds(): Set<string> {
  try {
    const raw = localStorage.getItem(READ_STORAGE_KEY);
    if (!raw) return new Set();
    const list = JSON.parse(raw);
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}

function saveStoredReadIds(ids: Set<string>): void {
  try {
    localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    // Ignore storage quota
  }
}

function formatExactTime(iso: string): string {
  try {
    const d = new Date(iso);
    return new Intl.DateTimeFormat('en-IN', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      timeZoneName: 'short',
    }).format(d);
  } catch {
    return '';
  }
}

export function AdminMessages() {
  const { toast } = useToast();

  const [messages, setMessages] = useState<ContactMessageItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [readIds, setReadIds] = useState<Set<string>>(getStoredReadIds);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<MessageFilter>('all');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [copiedEmailId, setCopiedEmailId] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    const unsub = subscribeContactMessagesAdmin(
      (items) => {
        setMessages(items);
        setLoading(false);
      },
      () => {
        setLoading(false);
        toast('Failed to load contact messages.', 'error');
      },
    );
    return () => unsub();
  }, [toast]);

  const toggleReadStatus = (id: string) => {
    setReadIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      saveStoredReadIds(next);
      return next;
    });
  };

  const markAllAsRead = () => {
    const next = new Set(readIds);
    for (const m of messages) {
      next.add(m.id);
    }
    setReadIds(next);
    saveStoredReadIds(next);
    toast('Marked all messages as read.', 'success');
  };

  const handleCopyEmail = async (id: string, email: string) => {
    try {
      await navigator.clipboard.writeText(email);
      setCopiedEmailId(id);
      setTimeout(() => setCopiedEmailId(null), 1800);
      toast(`Copied ${email} to clipboard.`, 'success');
    } catch {
      toast('Failed to copy email.', 'error');
    }
  };

  const handleDelete = async (id: string, name: string) => {
    const confirmed = window.confirm(`Permanently delete message from ${name}?`);
    if (!confirmed) return;

    setDeletingId(id);
    try {
      await deleteContactMessage(id);
      setMessages((prev) => prev.filter((m) => m.id !== id));
      setReadIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        saveStoredReadIds(next);
        return next;
      });
      toast('Message deleted.', 'success');
    } catch {
      toast('Failed to delete message.', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const unreadCount = useMemo(() => {
    return messages.filter((m) => !readIds.has(m.id)).length;
  }, [messages, readIds]);

  const filteredMessages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return messages.filter((m) => {
      const isRead = readIds.has(m.id);
      if (filter === 'unread' && isRead) return false;
      if (filter === 'read' && !isRead) return false;

      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.email.toLowerCase().includes(q) ||
        m.message.toLowerCase().includes(q)
      );
    });
  }, [messages, readIds, filter, searchQuery]);

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="font-serif text-[20px] font-medium text-[var(--fg)]">
            Contact Messages ({messages.length})
          </h2>
          {unreadCount > 0 && (
            <span
              className="font-mono text-[11px] font-semibold text-[var(--accent)] border border-[var(--accent)]/40 bg-[var(--accent)]/10 px-2 py-0.5"
              style={{ borderRadius: '3px' }}
            >
              {unreadCount} unread
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={markAllAsRead}
              className="cursor-pointer min-h-[38px] px-3 font-sans text-[12.5px] text-[var(--muted)] hover:text-[var(--fg)] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] transition-colors"
              style={{ borderRadius: '4px' }}
            >
              Mark all read
            </button>
          )}

          {/* Search box */}
          <div className="w-full sm:w-64">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search sender or message…"
              className="w-full min-h-[38px] bg-[var(--surface)] border border-[var(--border)] px-3 font-sans text-[13px] text-[var(--fg)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--accent)]"
              style={{ borderRadius: '4px' }}
            />
          </div>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-5 border-b border-[var(--border)] pb-2 text-[13px] font-sans">
        <button
          type="button"
          onClick={() => setFilter('all')}
          className={`cursor-pointer min-h-[36px] transition-colors ${
            filter === 'all'
              ? 'font-semibold text-[var(--accent)] underline underline-offset-4'
              : 'text-[var(--muted)] hover:text-[var(--fg)]'
          }`}
        >
          All ({messages.length})
        </button>
        <button
          type="button"
          onClick={() => setFilter('unread')}
          className={`cursor-pointer min-h-[36px] transition-colors ${
            filter === 'unread'
              ? 'font-semibold text-[var(--accent)] underline underline-offset-4'
              : 'text-[var(--muted)] hover:text-[var(--fg)]'
          }`}
        >
          Unread ({unreadCount})
        </button>
        <button
          type="button"
          onClick={() => setFilter('read')}
          className={`cursor-pointer min-h-[36px] transition-colors ${
            filter === 'read'
              ? 'font-semibold text-[var(--accent)] underline underline-offset-4'
              : 'text-[var(--muted)] hover:text-[var(--fg)]'
          }`}
        >
          Read ({Math.max(0, messages.length - unreadCount)})
        </button>
      </div>

      {/* Message List */}
      {loading ? (
        <div className="py-12 text-center font-sans text-[14px] text-[var(--muted)]">
          Loading contact inquiries from Firestore…
        </div>
      ) : filteredMessages.length === 0 ? (
        <div className="border border-[var(--border)] bg-[var(--surface)] p-10 text-center space-y-3">
          <p className="font-serif text-[18px] text-[var(--fg)]">
            {searchQuery
              ? 'No matching messages found.'
              : filter === 'unread'
                ? 'All caught up! No unread messages.'
                : 'No contact messages yet'}
          </p>
          <p className="font-sans text-[13.5px] text-[var(--muted)] max-w-md mx-auto">
            {searchQuery
              ? 'Try clearing your search term to see all messages.'
              : 'When visitors sign in with Google and submit the Contact form on your About page, their inquiries arrive here in real time.'}
          </p>
          {!searchQuery && (
            <div className="pt-2">
              <Link
                to="/about"
                className="inline-flex items-center gap-1 min-h-[40px] px-4 font-sans text-[13px] font-medium border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] text-[var(--accent)]"
                style={{ borderRadius: '4px' }}
              >
                <span>View Contact form on About page →</span>
              </Link>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {filteredMessages.map((msg) => {
            const isRead = readIds.has(msg.id);
            const timeFormatted = formatExactTime(msg.createdAt);
            const dateFormatted = formatDate(msg.createdAt);
            const replyMailto = safeHref(
              `mailto:${msg.email}?subject=Re:%20Inquiry%20via%20Pushkaraj%20Chaudhari%20Portfolio&body=Hi%20${encodeURIComponent(
                msg.name,
              )},%0A%0A`,
            );

            return (
              <article
                key={msg.id}
                className={`border bg-[var(--surface)] p-5 space-y-4 transition-colors ${
                  isRead ? 'border-[var(--border)] opacity-90' : 'border-[var(--accent)] shadow-xs'
                }`}
                style={{ borderRadius: '4px' }}
              >
                {/* Message Header */}
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-[var(--border)]/60 pb-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <span
                      className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${
                        isRead ? 'bg-[var(--muted)]/40' : 'bg-[var(--accent)]'
                      }`}
                      title={isRead ? 'Read' : 'Unread message'}
                    />
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-serif text-[17px] font-medium text-[var(--fg)]">
                          {msg.name}
                        </h3>
                        <span className="font-mono text-[12px] text-[var(--muted)]">
                          &lt;{msg.email}&gt;
                        </span>
                      </div>
                      <p className="font-mono text-[11.5px] text-[var(--muted)]">
                        Received on {dateFormatted} {timeFormatted && `at ${timeFormatted}`}
                      </p>
                    </div>
                  </div>

                  {/* Top-Right Quick Actions */}
                  <div className="flex items-center gap-2 shrink-0 pt-1 sm:pt-0">
                    <a
                      href={replyMailto}
                      className="cursor-pointer min-h-[36px] px-3 font-sans text-[12.5px] font-medium bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 flex items-center gap-1.5 shadow-xs"
                      style={{ borderRadius: '4px' }}
                    >
                      <span>Reply via Email</span>
                      <span className="font-mono text-[11px]">↗</span>
                    </a>

                    <button
                      type="button"
                      onClick={() => handleCopyEmail(msg.id, msg.email)}
                      title="Copy sender email address"
                      className="cursor-pointer min-h-[36px] px-2.5 font-mono text-[12px] text-[var(--muted)] hover:text-[var(--fg)] border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)]"
                      style={{ borderRadius: '4px' }}
                    >
                      {copiedEmailId === msg.id ? 'Copied ✓' : 'Copy Email'}
                    </button>
                  </div>
                </div>

                {/* Message Content */}
                <div className="pl-5 text-[14.5px] leading-relaxed font-sans text-[var(--fg)] whitespace-pre-wrap selection:bg-[var(--accent)] selection:text-white">
                  {msg.message}
                </div>

                {/* Message Footer Controls */}
                <div className="flex items-center justify-between gap-3 pt-2 pl-5 border-t border-[var(--border)]/40 text-[12.5px] font-sans">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => toggleReadStatus(msg.id)}
                      className="cursor-pointer text-[var(--muted)] hover:text-[var(--accent)] underline underline-offset-3"
                    >
                      {isRead ? 'Mark as unread' : 'Mark as read'}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleDelete(msg.id, msg.name)}
                    disabled={deletingId === msg.id}
                    className="cursor-pointer text-rose-600 dark:text-rose-400 hover:underline underline-offset-3 disabled:opacity-50"
                  >
                    {deletingId === msg.id ? 'Deleting…' : 'Delete message'}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
