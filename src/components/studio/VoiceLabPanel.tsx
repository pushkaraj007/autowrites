import { useCallback, useEffect, useState } from 'react';
import {
  DollarSign,
  Plus,
  RefreshCw,
  Save,
  Send,
  Trash2,
  Webhook,
} from 'lucide-react';
import {
  dispatchWebhookPublish,
  fetchAuthorStyleProfile,
  fetchPublicMonetization,
  loadLocalPublishTargets,
  saveLocalPublishTargets,
  savePublicMonetization,
} from '../../services/autopilotService.ts';
import type {
  AuthorStyleProfileDto,
  EditorialPublishTarget,
  PublicMonetizationConfig,
} from '../../types.ts';
import { useToast } from '../Toast.tsx';

export function VoiceLabPanel() {
  const { toast } = useToast();

  // Author Stylometry state
  const [topicHint, setTopicHint] = useState('RAG vector databases Postgres');
  const [profile, setProfile] = useState<AuthorStyleProfileDto | null>(null);
  const [totalPosts, setTotalPosts] = useState(0);
  const [loadingProfile, setLoadingProfile] = useState(true);

  // Multi-Site Webhook Targets state
  const [targets, setTargets] = useState<EditorialPublishTarget[]>(() => loadLocalPublishTargets());
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newAuthHeader, setNewAuthHeader] = useState('Authorization');
  const [newAuthValue, setNewAuthValue] = useState('');
  const [testingTargetId, setTestingTargetId] = useState<string | null>(null);

  // Public Monetization Links state
  const [monetization, setMonetization] = useState<PublicMonetizationConfig | null>(null);
  const [savingMonetization, setSavingMonetization] = useState(false);

  const loadProfile = useCallback(
    async (forceRefresh = false) => {
      setLoadingProfile(true);
      try {
        const res = await fetchAuthorStyleProfile(topicHint.trim() || undefined, forceRefresh);
        setProfile(res.profile);
        setTotalPosts(res.totalPublishedPosts);
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to load stylometry profile.', 'error');
      } finally {
        setLoadingProfile(false);
      }
    },
    [topicHint, toast],
  );

  useEffect(() => {
    void loadProfile(false);
    void fetchPublicMonetization()
      .then((cfg) => setMonetization(cfg))
      .catch(() => {});
  }, [loadProfile]);

  const handleAddTarget = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newName.trim();
    const cleanUrl = newUrl.trim();
    if (!cleanName || !/^https?:\/\//i.test(cleanUrl)) {
      toast('Enter a target name and a valid https:// webhook URL.', 'error');
      return;
    }
    const next: EditorialPublishTarget[] = [
      ...targets,
      {
        id: `wh_${Date.now().toString(36)}`,
        name: cleanName.slice(0, 60),
        type: 'webhook',
        url: cleanUrl.slice(0, 400),
        authHeaderName: newAuthValue.trim() ? newAuthHeader.trim() || 'Authorization' : undefined,
        authHeaderValue: newAuthValue.trim() || undefined,
        enabled: true,
      },
    ];
    setTargets(next);
    saveLocalPublishTargets(next);
    setNewName('');
    setNewUrl('');
    setNewAuthValue('');
    toast(`Added publishing target "${cleanName}".`, 'success');
  };

  const handleToggleTarget = (id: string) => {
    const next = targets.map((t) => (t.id === id ? { ...t, enabled: !t.enabled } : t));
    setTargets(next);
    saveLocalPublishTargets(next);
  };

  const handleDeleteTarget = (id: string) => {
    const next = targets.filter((t) => t.id !== id);
    setTargets(next);
    saveLocalPublishTargets(next);
    toast('Webhook target removed.');
  };

  const handleTestWebhook = async (target: EditorialPublishTarget) => {
    setTestingTargetId(target.id);
    try {
      const res = await dispatchWebhookPublish({
        target,
        draft: {
          title: 'SignalDesk Webhook Connectivity Test',
          slug: 'signaldesk-webhook-test',
          excerpt: 'Test payload dispatched from SignalDesk Editorial Workbench.',
          summary: 'Connectivity check payload.',
          tags: ['signaldesk', 'test'],
          body: '## Webhook Test\n\nThis test confirms SignalDesk can push Markdown drafts to your endpoint.',
        },
      });
      toast(`${target.name} responded with HTTP ${res.status}.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Webhook test failed.', 'error');
    } finally {
      setTestingTargetId(null);
    }
  };

  const handleSaveMonetization = async () => {
    if (!monetization) return;
    setSavingMonetization(true);
    try {
      const saved = await savePublicMonetization(monetization);
      setMonetization(saved);
      toast('Public monetization cards updated live on /.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save monetization links.', 'error');
    } finally {
      setSavingMonetization(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* SECTION 1: Live Author Stylometry Lab */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 border-b border-[var(--border)] pb-4">
          <div>
            <h2 className="font-serif text-[26px] font-medium text-[var(--fg)] tracking-tight">
              Voice Lab &amp; Stylometry Fingerprint
            </h2>
            <p className="mt-1 font-sans text-[13.5px] text-[var(--muted)]">
              Measured deterministically across your {totalPosts} published portfolio essays—injected directly into the 2-pass writer so every draft matches your real sentence cadence.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={topicHint}
              onChange={(e) => setTopicHint(e.target.value)}
              placeholder="Test topic hint for exemplar matching…"
              className="h-8 w-56 px-2.5 border border-[var(--border)] bg-[var(--surface)] font-sans text-[12.5px] text-[var(--fg)] rounded-[3px]"
            />
            <button
              type="button"
              onClick={() => void loadProfile(true)}
              disabled={loadingProfile}
              className="cursor-pointer inline-flex h-8 items-center gap-1.5 px-3 border border-[var(--border)] bg-[var(--surface)] font-mono text-[11.5px] text-[var(--fg)] hover:border-[var(--border-strong)] disabled:opacity-50 rounded-[3px]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingProfile ? 'animate-spin' : ''}`} />
              <span>Recompute</span>
            </button>
          </div>
        </div>

        {profile ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border border-[var(--border)] bg-[var(--surface)] rounded-[3px] divide-x divide-y lg:divide-y-0 divide-[var(--border)]">
              <div className="p-3.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
                  Avg Sentence
                </div>
                <div className="mt-1 font-mono text-[20px] font-medium tabular-nums text-[var(--fg)]">
                  {profile.avgSentenceWords}w
                </div>
              </div>
              <div className="p-3.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
                  Cadence StdDev
                </div>
                <div className="mt-1 font-mono text-[20px] font-medium tabular-nums text-[var(--fg)]">
                  ±{profile.sentenceStdDev}
                </div>
              </div>
              <div className="p-3.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
                  Punchy &le;10w
                </div>
                <div className="mt-1 font-mono text-[20px] font-medium tabular-nums text-[var(--fg)]">
                  {profile.shortSentencePct}%
                </div>
              </div>
              <div className="p-3.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
                  Avg Paragraph
                </div>
                <div className="mt-1 font-mono text-[20px] font-medium tabular-nums text-[var(--fg)]">
                  {profile.avgParagraphWords}w
                </div>
              </div>
              <div className="p-3.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
                  Code Blocks
                </div>
                <div className="mt-1 font-mono text-[20px] font-medium tabular-nums text-[var(--fg)]">
                  {profile.usesCodeBlocksPct}%
                </div>
              </div>
              <div className="p-3.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
                  Tables Used
                </div>
                <div className="mt-1 font-mono text-[20px] font-medium tabular-nums text-[var(--fg)]">
                  {profile.usesTablesPct}%
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="border border-[var(--border)] bg-[var(--surface)] p-4 rounded-[3px] space-y-2">
                <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--accent)]">
                  Active Rhythm Directive (Injected into Writer)
                </div>
                <p className="font-mono text-[12px] leading-relaxed text-[var(--fg)] whitespace-pre-wrap">
                  {profile.rhythmDirective}
                </p>
              </div>

              <div className="border border-[var(--border)] bg-[var(--surface)] p-4 rounded-[3px] space-y-3">
                <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
                  Topic-Matched Style Exemplars ({profile.exemplars.length})
                </div>
                {profile.exemplars.length === 0 ? (
                  <p className="font-sans text-[13px] text-[var(--muted)]">
                    No published essays found yet to extract exemplars.
                  </p>
                ) : (
                  <ul className="space-y-2.5 divide-y divide-[var(--border)]">
                    {profile.exemplars.map((ex, idx) => (
                      <li key={idx} className={idx > 0 ? 'pt-2.5' : ''}>
                        <div className="font-serif text-[15px] font-medium text-[var(--fg)]">
                          {ex.title}
                        </div>
                        <p className="font-sans text-[12.5px] text-[var(--muted)] line-clamp-2">
                          {ex.excerpt}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="border border-[var(--border)] bg-[var(--surface)] p-5 rounded-[3px] font-mono text-[12.5px] text-[var(--muted)]">
            Analyzing published corpus…
          </div>
        )}
      </section>

      {/* SECTION 2: Multi-Site Custom Webhook Targets */}
      <section className="space-y-4 border-t border-[var(--border)] pt-7">
        <div className="flex items-center gap-2">
          <Webhook className="w-4 h-4 text-[var(--accent)]" />
          <h3 className="font-serif text-[22px] font-medium text-[var(--fg)]">
            Multi-Site Publishing Targets (Webhooks)
          </h3>
        </div>
        <p className="font-sans text-[13.5px] text-[var(--muted)]">
          Push finished Markdown essays from the Draft Editor to Hashnode, Ghost, WordPress, n8n, Zapier, or any secondary site webhook via our SSRF-safe server proxy.
        </p>

        <form
          onSubmit={handleAddTarget}
          className="grid grid-cols-1 md:grid-cols-12 gap-2.5 border border-[var(--border)] bg-[var(--surface)] p-4 rounded-[3px]"
        >
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Target name (e.g. Ghost Blog)"
            className="md:col-span-3 h-9 px-3 border border-[var(--border)] bg-[var(--bg)] font-sans text-[13px] text-[var(--fg)] rounded-[3px]"
          />
          <input
            type="url"
            value={newUrl}
            onChange={(e) => setNewUrl(e.target.value)}
            placeholder="https://hooks.example.com/publish"
            className="md:col-span-4 h-9 px-3 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] rounded-[3px]"
          />
          <input
            type="text"
            value={newAuthHeader}
            onChange={(e) => setNewAuthHeader(e.target.value)}
            placeholder="Header (Authorization)"
            className="md:col-span-2 h-9 px-2.5 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] rounded-[3px]"
          />
          <input
            type="password"
            value={newAuthValue}
            onChange={(e) => setNewAuthValue(e.target.value)}
            placeholder="Optional token/secret"
            className="md:col-span-2 h-9 px-2.5 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] rounded-[3px]"
          />
          <button
            type="submit"
            className="md:col-span-1 cursor-pointer h-9 inline-flex items-center justify-center gap-1 bg-[var(--fg)] text-[var(--bg)] font-mono text-[12px] hover:opacity-90 rounded-[3px]"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add</span>
          </button>
        </form>

        {targets.length > 0 && (
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-[3px] divide-y divide-[var(--border)]">
            {targets.map((t) => (
              <div key={t.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-sans text-[14px] font-medium text-[var(--fg)]">{t.name}</div>
                  <div className="font-mono text-[11.5px] text-[var(--muted)] truncate max-w-md">
                    {t.url} {t.authHeaderValue ? `· ${t.authHeaderName || 'Authorization'} set` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleToggleTarget(t.id)}
                    className={`cursor-pointer px-2.5 py-1 border font-mono text-[11px] rounded-[2px] ${
                      t.enabled
                        ? 'border-emerald-600/40 text-emerald-700 dark:text-emerald-400'
                        : 'border-[var(--border)] text-[var(--muted)]'
                    }`}
                  >
                    {t.enabled ? 'Enabled' : 'Paused'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTestWebhook(t)}
                    disabled={testingTargetId === t.id}
                    className="cursor-pointer inline-flex items-center gap-1 px-2.5 py-1 border border-[var(--border)] bg-[var(--bg)] font-mono text-[11px] text-[var(--fg)] hover:border-[var(--border-strong)] disabled:opacity-50 rounded-[2px]"
                  >
                    <Send className="w-3 h-3" />
                    <span>{testingTargetId === t.id ? 'Testing…' : 'Test'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteTarget(t.id)}
                    aria-label={`Remove ${t.name}`}
                    className="cursor-pointer p-1.5 text-[var(--muted)] hover:text-rose-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* SECTION 3: Public Pocket-Money Monetization Links */}
      {monetization && (
        <section className="space-y-4 border-t border-[var(--border)] pt-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <DollarSign className="w-4 h-4 text-[var(--accent)]" />
                <h3 className="font-serif text-[22px] font-medium text-[var(--fg)]">
                  Public Pocket-Money Monetization (on /)
                </h3>
              </div>
              <p className="mt-1 font-sans text-[13.5px] text-[var(--muted)]">
                Paste your Buy Me a Coffee / Ko-fi / Razorpay / Gumroad / Lemon Squeezy links to monetize public visitors on the free Live Radar &amp; Draft Auditor with zero maintenance.
              </p>
            </div>

            <button
              type="button"
              onClick={() => void handleSaveMonetization()}
              disabled={savingMonetization}
              className="cursor-pointer inline-flex h-9 items-center gap-1.5 px-4 bg-[var(--accent)] text-[var(--accent-fg)] font-mono text-[12px] font-medium hover:opacity-90 disabled:opacity-50 rounded-[3px]"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingMonetization ? 'Saving…' : 'Save Public Links'}</span>
            </button>
          </div>

          <div className="border border-[var(--border)] bg-[var(--surface)] p-5 rounded-[3px] space-y-5">
            <label className="inline-flex items-center gap-2.5 cursor-pointer font-sans text-[13.5px] font-medium text-[var(--fg)]">
              <input
                type="checkbox"
                checked={monetization.enabled}
                onChange={(e) => setMonetization({ ...monetization, enabled: e.target.checked })}
                className="accent-[var(--accent)]"
              />
              <span>Show monetization cards &amp; sponsor slot on the public / page</span>
            </label>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 border-t border-[var(--border)] pt-4">
              {/* Tip Jar */}
              <div className="space-y-3">
                <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
                  1. Tip Jar (Buy Me a Coffee / Ko-fi / Razorpay)
                </div>
                <input
                  type="text"
                  value={monetization.tipLabel}
                  onChange={(e) => setMonetization({ ...monetization, tipLabel: e.target.value })}
                  placeholder="Button label (e.g. Buy me a coffee)"
                  className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)] rounded-[3px]"
                />
                <input
                  type="url"
                  value={monetization.tipUrl}
                  onChange={(e) => setMonetization({ ...monetization, tipUrl: e.target.value })}
                  placeholder="https://buymeacoffee.com/yourhandle"
                  className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] rounded-[3px]"
                />
                <textarea
                  rows={2}
                  value={monetization.tipNote}
                  onChange={(e) => setMonetization({ ...monetization, tipNote: e.target.value })}
                  placeholder="Short note explaining what tips support…"
                  className="w-full p-2.5 border border-[var(--border)] bg-[var(--bg)] text-[12.5px] text-[var(--fg)] rounded-[3px]"
                />
              </div>

              {/* Pro Digital Kit */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
                    2. One-Time Digital Kit (Gumroad / Lemon Squeezy)
                  </span>
                  <label className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--muted)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={monetization.proKitEnabled}
                      onChange={(e) => setMonetization({ ...monetization, proKitEnabled: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    <span>Show</span>
                  </label>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    value={monetization.proKitTitle}
                    onChange={(e) => setMonetization({ ...monetization, proKitTitle: e.target.value })}
                    placeholder="Kit title"
                    className="col-span-2 h-9 px-3 border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)] rounded-[3px]"
                  />
                  <input
                    type="text"
                    value={monetization.proKitPriceLabel}
                    onChange={(e) => setMonetization({ ...monetization, proKitPriceLabel: e.target.value })}
                    placeholder="$9 one-time"
                    className="col-span-1 h-9 px-2.5 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] rounded-[3px]"
                  />
                </div>
                <input
                  type="url"
                  value={monetization.proKitUrl}
                  onChange={(e) => setMonetization({ ...monetization, proKitUrl: e.target.value })}
                  placeholder="https://yourstore.gumroad.com/l/prompt-pack"
                  className="w-full h-9 px-3 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] rounded-[3px]"
                />
                <textarea
                  rows={2}
                  value={monetization.proKitDescription}
                  onChange={(e) => setMonetization({ ...monetization, proKitDescription: e.target.value })}
                  placeholder="What buyers receive immediately…"
                  className="w-full p-2.5 border border-[var(--border)] bg-[var(--bg)] text-[12.5px] text-[var(--fg)] rounded-[3px]"
                />
              </div>

              {/* Weekly Sponsor Slot */}
              <div className="md:col-span-2 space-y-3 border-t border-[var(--border)] pt-4">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
                    3. Inline Weekly Sponsor Slot (appears after story #3 in Live Radar)
                  </span>
                  <label className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--muted)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={monetization.sponsorEnabled}
                      onChange={(e) => setMonetization({ ...monetization, sponsorEnabled: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    <span>Show</span>
                  </label>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  <input
                    type="text"
                    value={monetization.sponsorLabel}
                    onChange={(e) => setMonetization({ ...monetization, sponsorLabel: e.target.value })}
                    placeholder="Sponsor Slot · $15/week"
                    className="h-9 px-3 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] rounded-[3px]"
                  />
                  <input
                    type="text"
                    value={monetization.sponsorPitch}
                    onChange={(e) => setMonetization({ ...monetization, sponsorPitch: e.target.value })}
                    placeholder="Reach engineers reading this live wire — reserve a clean text slot."
                    className="h-9 px-3 border border-[var(--border)] bg-[var(--bg)] text-[13px] text-[var(--fg)] rounded-[3px]"
                  />
                  <input
                    type="url"
                    value={monetization.sponsorUrl}
                    onChange={(e) => setMonetization({ ...monetization, sponsorUrl: e.target.value })}
                    placeholder="https://cal.com/... or mailto:..."
                    className="h-9 px-3 border border-[var(--border)] bg-[var(--bg)] font-mono text-[12px] text-[var(--fg)] rounded-[3px]"
                  />
                </div>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
