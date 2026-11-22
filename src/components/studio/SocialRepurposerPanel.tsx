import { useEffect, useState } from 'react';
import { Check, Copy, Loader2, Sparkles } from 'lucide-react';
import { repurposeArticleForSocial } from '../../services/autopilotService.ts';
import type {
  AutopilotDraft,
  Post,
  SocialAngle,
  SocialRepurposeResult,
} from '../../types.ts';
import { useToast } from '../Toast.tsx';

interface SocialRepurposerPanelProps {
  drafts: AutopilotDraft[];
  posts: Post[];
  initialDraft?: AutopilotDraft | null;
}

const ANGLES: ReadonlyArray<{ id: SocialAngle; label: string; hint: string }> = [
  {
    id: 'builder-insight',
    label: 'Builder Insight',
    hint: 'Calm production engineering takeaway & concrete lesson learned.',
  },
  {
    id: 'contrarian-take',
    label: 'Contrarian Take',
    hint: 'Lead with the common assumption that breaks in production.',
  },
  {
    id: 'technical-breakdown',
    label: 'Technical Breakdown',
    hint: 'Compact architecture, numbers, and bottleneck mechanics.',
  },
];

export function SocialRepurposerPanel({
  drafts,
  posts,
  initialDraft,
}: SocialRepurposerPanelProps) {
  const { toast } = useToast();
  const [sourceKey, setSourceKey] = useState<string>('custom');
  const [title, setTitle] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [body, setBody] = useState('');
  const [postUrl, setPostUrl] = useState('');
  const [angle, setAngle] = useState<SocialAngle>('builder-insight');

  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState<SocialRepurposeResult | null>(null);
  const [linkedinText, setLinkedinText] = useState('');
  const [tweets, setTweets] = useState<string[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (initialDraft) {
      setSourceKey(`draft:${initialDraft.id}`);
      setTitle(initialDraft.title);
      setExcerpt(initialDraft.excerpt || initialDraft.summary || '');
      setBody(initialDraft.body);
      setPostUrl('');
    }
  }, [initialDraft]);

  const handleSelectSource = (key: string) => {
    setSourceKey(key);
    if (key === 'custom') return;
    if (key.startsWith('draft:')) {
      const id = key.slice(6);
      const found = drafts.find((d) => d.id === id);
      if (found) {
        setTitle(found.title);
        setExcerpt(found.excerpt || found.summary || '');
        setBody(found.body);
      }
      return;
    }
    if (key.startsWith('post:')) {
      const id = key.slice(5);
      const found = posts.find((p) => p.id === id);
      if (found) {
        setTitle(found.title);
        setExcerpt(found.excerpt || found.summary || '');
        setBody(found.body);
      }
    }
  };

  const handleGenerate = async () => {
    if (!title.trim() || body.trim().length < 120) {
      toast('Select an article or paste at least 120 characters of source text.', 'error');
      return;
    }
    setGenerating(true);
    try {
      const res = await repurposeArticleForSocial({
        title: title.trim(),
        excerpt: excerpt.trim(),
        body: body.trim(),
        postUrl: postUrl.trim() || undefined,
        angle,
      });
      setResult(res);
      setLinkedinText(res.linkedinPost);
      setTweets(res.xThread);
      toast('LinkedIn post and X thread generated.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to repurpose article.', 'error');
    } finally {
      setGenerating(false);
    }
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      toast('Clipboard access blocked by browser.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-[var(--border)] pb-4">
        <h2 className="font-serif text-[26px] font-medium text-[var(--fg)] tracking-tight">
          Social Distribution Lab
        </h2>
        <p className="mt-1 font-sans text-[13.5px] text-[var(--muted)]">
          Turn any queued draft or published portfolio essay into a sharp, zero-cringe LinkedIn post and numbered X thread governed by your Zero-Bill Gemini quota.
        </p>
      </div>

      {/* Source & Angle Selector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-5 space-y-4 border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 rounded-[3px]">
          <div className="space-y-1.5">
            <label className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
              Load From Queue or Live Portfolio
            </label>
            <select
              value={sourceKey}
              onChange={(e) => handleSelectSource(e.target.value)}
              className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] font-sans text-[13px] text-[var(--fg)] rounded-[3px]"
            >
              <option value="custom">Custom pasted draft…</option>
              {drafts.length > 0 && (
                <optgroup label="Autopilot Queue">
                  {drafts.map((d) => (
                    <option key={d.id} value={`draft:${d.id}`}>
                      {d.title}
                    </option>
                  ))}
                </optgroup>
              )}
              {posts.length > 0 && (
                <optgroup label="Published Portfolio Essays">
                  {posts.slice(0, 25).map((p) => (
                    <option key={p.id} value={`post:${p.id}`}>
                      {p.title}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
              Headline
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Article title…"
              className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] font-serif text-[15.5px] text-[var(--fg)] rounded-[3px]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
              Canonical Link (Optional)
            </label>
            <input
              type="url"
              value={postUrl}
              onChange={(e) => setPostUrl(e.target.value)}
              placeholder="https://yoursite.com/writing/your-slug"
              className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] rounded-[3px]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
              Editorial Angle
            </label>
            <div className="space-y-1.5">
              {ANGLES.map((item) => {
                const active = angle === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setAngle(item.id)}
                    className={`cursor-pointer w-full text-left px-3 py-2 border rounded-[3px] transition-colors ${
                      active
                        ? 'border-[var(--fg)] bg-[var(--bg)]'
                        : 'border-[var(--border)] bg-transparent hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="font-mono text-[12px] font-medium text-[var(--fg)]">
                      {item.label}
                    </div>
                    <div className="font-sans text-[12px] text-[var(--muted)]">{item.hint}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
              Source Body ({body.length.toLocaleString()} chars)
            </label>
            <textarea
              rows={8}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Paste the essay body or select one from the dropdown above…"
              className="w-full p-2.5 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] rounded-[3px] resize-y"
            />
          </div>

          <button
            type="button"
            onClick={() => void handleGenerate()}
            disabled={generating}
            className="cursor-pointer w-full h-10 inline-flex items-center justify-center gap-2 bg-[var(--accent)] text-[var(--accent-fg)] font-mono text-[12.5px] font-medium hover:opacity-90 disabled:opacity-50 rounded-[3px]"
          >
            {generating ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Drafting LinkedIn + X Thread…</span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                <span>Generate Social Kit</span>
              </>
            )}
          </button>
        </div>

        {/* Output Column */}
        <div className="lg:col-span-7 space-y-5">
          {!result ? (
            <div className="border border-[var(--border)] bg-[var(--surface)] p-7 rounded-[3px] space-y-2">
              <p className="font-serif text-[20px] text-[var(--fg)]">
                Ready to repurpose
              </p>
              <p className="font-sans text-[13.5px] text-[var(--muted)] leading-relaxed">
                Pick any draft or published essay on the left and click <strong className="text-[var(--fg)]">Generate Social Kit</strong>. You will get an editable LinkedIn post (zero hashtag spam) and a tight 5–7 tweet X thread with live 280-character validation.
              </p>
            </div>
          ) : (
            <>
              {/* One-liner hook */}
              {result.oneLiner && (
                <div className="border border-[var(--border)] bg-[var(--surface)] p-4 rounded-[3px] flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--accent)]">
                      Core Hook
                    </div>
                    <p className="font-serif text-[17px] text-[var(--fg)] leading-snug">
                      {result.oneLiner}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText('hook', result.oneLiner)}
                    className="cursor-pointer shrink-0 inline-flex items-center gap-1 px-2.5 py-1 border border-[var(--border)] bg-[var(--bg)] font-mono text-[11px] text-[var(--fg)] rounded-[2px]"
                  >
                    {copiedId === 'hook' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedId === 'hook' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              )}

              {/* LinkedIn Post */}
              <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[3px] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[var(--border)] bg-[var(--bg)]/50 flex items-center justify-between gap-2">
                  <div className="font-mono text-[11.5px] text-[var(--fg)] font-medium">
                    LINKEDIN POST <span className="text-[var(--muted)] font-normal tabular-nums">({linkedinText.length} chars)</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText('linkedin', linkedinText)}
                    className="cursor-pointer inline-flex items-center gap-1.5 px-2.5 py-1 border border-[var(--border)] bg-[var(--surface)] font-mono text-[11px] text-[var(--fg)] hover:border-[var(--border-strong)] rounded-[2px]"
                  >
                    {copiedId === 'linkedin' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedId === 'linkedin' ? 'Copied' : 'Copy LinkedIn'}</span>
                  </button>
                </div>
                <textarea
                  rows={11}
                  value={linkedinText}
                  onChange={(e) => setLinkedinText(e.target.value)}
                  className="w-full p-4 bg-transparent font-sans text-[14px] leading-relaxed text-[var(--fg)] focus:outline-none resize-y"
                />
              </div>

              {/* X Thread */}
              <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[3px] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[var(--border)] bg-[var(--bg)]/50 flex items-center justify-between gap-2">
                  <div className="font-mono text-[11.5px] text-[var(--fg)] font-medium">
                    X / TWITTER THREAD ({tweets.length} posts)
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        'thread-all',
                        tweets.map((t, i) => `${i + 1}/${tweets.length}\n${t}`).join('\n\n---\n\n'),
                      )
                    }
                    className="cursor-pointer inline-flex items-center gap-1.5 px-2.5 py-1 border border-[var(--border)] bg-[var(--surface)] font-mono text-[11px] text-[var(--fg)] hover:border-[var(--border-strong)] rounded-[2px]"
                  >
                    {copiedId === 'thread-all' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedId === 'thread-all' ? 'Copied All' : 'Copy Entire Thread'}</span>
                  </button>
                </div>

                <div className="divide-y divide-[var(--border)]">
                  {tweets.map((tweet, idx) => {
                    const over = tweet.length > 280;
                    return (
                      <div key={idx} className="p-3.5 space-y-2">
                        <div className="flex items-center justify-between font-mono text-[11px]">
                          <span className="text-[var(--muted)]">
                            Tweet {idx + 1} / {tweets.length}
                          </span>
                          <div className="flex items-center gap-2">
                            <span className={`tabular-nums ${over ? 'text-[var(--accent)] font-semibold' : 'text-[var(--muted)]'}`}>
                              {tweet.length} / 280
                            </span>
                            <button
                              type="button"
                              onClick={() => void copyText(`tweet-${idx}`, tweet)}
                              className="cursor-pointer text-[var(--muted)] hover:text-[var(--fg)]"
                            >
                              {copiedId === `tweet-${idx}` ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                        <textarea
                          rows={3}
                          value={tweet}
                          onChange={(e) => {
                            const next = [...tweets];
                            next[idx] = e.target.value;
                            setTweets(next);
                          }}
                          className="w-full p-2.5 border border-[var(--border)] bg-[var(--bg)] font-sans text-[13.5px] leading-relaxed text-[var(--fg)] rounded-[2px] resize-y"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
