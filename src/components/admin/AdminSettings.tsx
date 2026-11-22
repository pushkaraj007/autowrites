import { useEffect, useState } from 'react';
import firebaseConfig from '../../../firebase-applet-config.json';
import {
  deleteResumeFromFirestore,
  fetchResumeMetadata,
  fetchSiteContent,
  saveSiteContent,
  seedInitialContentInFirestore,
  syncBundledResumeToFirestore,
  uploadResumePdfToFirestore,
} from '../../services/firestoreService.ts';
import type { CareerItem, ResumeMetadata, SiteContent } from '../../types.ts';
import { parseTechStackGroups, serializeTechStackGroup } from '../../utils/techStack.ts';
import { useToast } from './AdminToast.tsx';

interface AdminSettingsProps {
  onNavigateToInsights: () => void;
  onNavigateToBilling?: () => void;
  onSignOut: () => void;
  userEmail?: string;
  onRefreshData?: () => void;
}

interface StackRow {
  category: string;
  itemsText: string;
}

const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
const FIREBASE_CONSOLE_URL = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}`;
const CLOUD_RUN_URL = `https://console.cloud.google.com/run?project=${FIREBASE_PROJECT_ID}`;

export function AdminSettings({
  onNavigateToInsights,
  onNavigateToBilling,
  onSignOut,
  userEmail,
  onRefreshData,
}: AdminSettingsProps) {
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showDangerConfirm, setShowDangerConfirm] = useState(false);
  const [restoringSamples, setRestoringSamples] = useState(false);

  // Form Fields
  const [siteName, setSiteName] = useState('');
  const [location, setLocation] = useState('');
  const [homeHeadline, setHomeHeadline] = useState('');
  const [aboutTitle, setAboutTitle] = useState('About');
  const [aboutBody, setAboutBody] = useState('');
  const [email, setEmail] = useState('');
  const [githubUrl, setGithubUrl] = useState('');
  const [linkedinUrl, setLinkedinUrl] = useState('');
  const [resumeUrl, setResumeUrl] = useState('');
  const [stackRows, setStackRows] = useState<StackRow[]>([]);
  const [careerTimeline, setCareerTimeline] = useState<CareerItem[]>([]);
  const [resumeMeta, setResumeMeta] = useState<ResumeMetadata | null>(null);
  const [uploadingResume, setUploadingResume] = useState(false);
  const [deletingResume, setDeletingResume] = useState(false);
  const [showDeleteResumeConfirm, setShowDeleteResumeConfirm] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([fetchSiteContent(), fetchResumeMetadata().catch(() => null)])
      .then(([data, meta]: [SiteContent, ResumeMetadata | null]) => {
        if (!active) return;
        setSiteName(data.siteName);
        setLocation(data.location);
        setHomeHeadline(data.homeHeadline);
        setAboutTitle(data.aboutTitle);
        setAboutBody(data.aboutBody);
        setEmail(data.email);
        setGithubUrl(data.githubUrl);
        setLinkedinUrl(data.linkedinUrl);
        setResumeUrl(data.resumeUrl);
        setResumeMeta(meta);
        setCareerTimeline(data.careerTimeline || []);
        const parsed = parseTechStackGroups(data.techStacks);
        setStackRows(
          parsed.map((g) => ({
            category: g.category,
            itemsText: g.items.join(', '),
          })),
        );
      })
      .catch(() => {
        if (active) toast('Failed to load site content', 'error');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [toast]);

  const handleUploadResume = async (file: File) => {
    setUploadingResume(true);
    try {
      const meta = await uploadResumePdfToFirestore(file);
      setResumeMeta(meta);
      setResumeUrl('/api/resume');

      // Sync site settings so resumeUrl points to /api/resume
      const serializedStacks = stackRows
        .map((r) =>
          serializeTechStackGroup({
            category: r.category.trim(),
            items: r.itemsText
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          }),
        )
        .filter(Boolean);

      await saveSiteContent({
        siteName: siteName.trim() || 'Pushkaraj Chaudhari',
        location: location.trim() || 'Mumbai, India',
        homeHeadline: homeHeadline.trim(),
        aboutTitle: aboutTitle.trim() || 'About',
        aboutBody: aboutBody.trim(),
        techStacks: serializedStacks,
        careerTimeline,
        email: email.trim(),
        githubUrl: githubUrl.trim(),
        linkedinUrl: linkedinUrl.trim(),
        resumeUrl: '/api/resume',
      });

      toast(`Latest resume "${file.name}" uploaded. Previous version replaced.`, 'success');
      if (onRefreshData) onRefreshData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to upload PDF';
      toast(msg, 'error');
    } finally {
      setUploadingResume(false);
    }
  };

  const handleRemoveResume = async () => {
    setDeletingResume(true);
    setShowDeleteResumeConfirm(false);
    try {
      await deleteResumeFromFirestore();
      setResumeMeta(null);
      setResumeUrl('');

      // Also persist empty resumeUrl in Firestore site content
      const serializedStacks = stackRows
        .map((r) =>
          serializeTechStackGroup({
            category: r.category.trim(),
            items: r.itemsText
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          }),
        )
        .filter(Boolean);

      await saveSiteContent({
        siteName: siteName.trim() || 'Pushkaraj Chaudhari',
        location: location.trim() || 'Mumbai, India',
        homeHeadline: homeHeadline.trim(),
        aboutTitle: aboutTitle.trim() || 'About',
        aboutBody: aboutBody.trim(),
        techStacks: serializedStacks,
        careerTimeline,
        email: email.trim(),
        githubUrl: githubUrl.trim(),
        linkedinUrl: linkedinUrl.trim(),
        resumeUrl: '',
      });

      toast('Resume permanently deleted from database. /api/resume will now return 404.', 'success');
      if (onRefreshData) onRefreshData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to delete resume';
      toast(msg, 'error');
    } finally {
      setDeletingResume(false);
    }
  };

  const handleSyncBundledResume = async () => {
    setUploadingResume(true);
    try {
      const meta = await syncBundledResumeToFirestore(false);
      if (meta) {
        setResumeMeta(meta);
        setResumeUrl('/api/resume');
        toast('Synced bundled resume PDF to Firestore.', 'success');
        if (onRefreshData) onRefreshData();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to sync resume';
      toast(msg, 'error');
    } finally {
      setUploadingResume(false);
    }
  };

  const handleSave = async () => {
    if (!homeHeadline.trim() || !aboutBody.trim() || !email.trim()) {
      toast('Home headline, about text, and email are required.', 'error');
      return;
    }

    setSaving(true);
    try {
      const serializedStacks = stackRows
        .map((r) =>
          serializeTechStackGroup({
            category: r.category.trim(),
            items: r.itemsText.split(',').map((s) => s.trim()).filter(Boolean),
          }),
        )
        .filter(Boolean);

      await saveSiteContent({
        siteName: siteName.trim() || 'Pushkaraj Chaudhari',
        location: location.trim() || 'Mumbai, India',
        homeHeadline: homeHeadline.trim(),
        aboutTitle: aboutTitle.trim() || 'About',
        aboutBody: aboutBody.trim(),
        techStacks: serializedStacks,
        careerTimeline,
        email: email.trim(),
        githubUrl: githubUrl.trim(),
        linkedinUrl: linkedinUrl.trim(),
        resumeUrl: resumeUrl.trim(),
      });

      toast('Site copy and links saved to Firestore.', 'success');
      if (onRefreshData) onRefreshData();
    } catch {
      toast('Failed to save settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreSamples = async () => {
    setRestoringSamples(true);
    setShowDangerConfirm(false);
    try {
      const res = await seedInitialContentInFirestore(true);
      toast(
        `Restored samples: added ${res.seededPosts} post(s) and ${res.seededProjects} project(s).`,
        'success',
      );
      if (onRefreshData) onRefreshData();
    } catch {
      toast('Failed to restore samples', 'error');
    } finally {
      setRestoringSamples(false);
    }
  };

  const addStackRow = () => {
    setStackRows([...stackRows, { category: 'Category', itemsText: 'Tool 1, Tool 2' }]);
  };

  const removeStackRow = (index: number) => {
    setStackRows(stackRows.filter((_, i) => i !== index));
  };

  const addCareerRow = () => {
    setCareerTimeline([
      {
        role: 'Role or Degree',
        company: 'Organization',
        period: '2025 — Present',
        location: 'Mumbai',
        summary: '',
      },
      ...careerTimeline,
    ]);
  };

  const updateCareerRow = (index: number, field: keyof CareerItem, value: string) => {
    setCareerTimeline((prev) =>
      prev.map((row, i) => (i === index ? { ...row, [field]: value } : row)),
    );
  };

  const moveCareerRow = (index: number, dir: -1 | 1) => {
    const nextIndex = index + dir;
    if (nextIndex < 0 || nextIndex >= careerTimeline.length) return;
    const copy = [...careerTimeline];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIndex, 0, moved);
    setCareerTimeline(copy);
  };

  const removeCareerRow = (index: number) => {
    setCareerTimeline((prev) => prev.filter((_, i) => i !== index));
  };

  if (loading) {
    return (
      <div className="py-12 text-center font-sans text-[14px] text-[var(--muted)]">
        Loading site settings…
      </div>
    );
  }

  return (
    <div className="space-y-10 text-[var(--fg)] max-w-[720px] pb-16">
      {/* Quick Navigation Callout */}
      <div className="border border-[var(--border)] bg-[var(--surface)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="font-sans text-[14px] font-medium text-[var(--fg)]">
            Cloud Metrics, Quotas &amp; Zero-Bill Guard
          </h3>
          <p className="font-sans text-[12.5px] text-[var(--muted)]">
            Monitor Firestore free tiers, Gemini token caps, server RAM caches, and GCP budget locks.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onNavigateToBilling && (
            <button
              type="button"
              onClick={onNavigateToBilling}
              className="cursor-pointer min-h-[44px] px-3.5 border border-[var(--accent)] bg-[var(--bg)] font-sans text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] flex items-center gap-1.5 transition-colors"
              style={{ borderRadius: '4px' }}
            >
              <span>Billing &amp; Guardrails →</span>
            </button>
          )}
          <button
            type="button"
            onClick={onNavigateToInsights}
            className="cursor-pointer min-h-[44px] px-3.5 border border-[var(--border)] bg-[var(--bg)] font-sans text-[13px] font-medium text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center gap-1.5 transition-colors"
            style={{ borderRadius: '4px' }}
          >
            <span>Insights →</span>
          </button>
        </div>
      </div>

      {/* Direct Cloud Links */}
      <div className="border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2">
        <h3 className="font-sans text-[13.5px] font-medium text-[var(--fg)]">
          Infrastructure Consoles
        </h3>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <a
            href={FIREBASE_CONSOLE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="cursor-pointer min-h-[44px] px-3.5 border border-[var(--border)] bg-[var(--bg)] font-sans text-[13px] text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center gap-1.5"
            style={{ borderRadius: '4px' }}
          >
            <span>Firebase Console ({FIREBASE_PROJECT_ID})</span>
            <span className="font-mono text-[11px]">↗</span>
          </a>
          <a
            href={CLOUD_RUN_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="cursor-pointer min-h-[44px] px-3.5 border border-[var(--border)] bg-[var(--bg)] font-sans text-[13px] text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)] flex items-center gap-1.5"
            style={{ borderRadius: '4px' }}
          >
            <span>Cloud Run Server Dashboard</span>
            <span className="font-mono text-[11px]">↗</span>
          </a>
        </div>
      </div>

      {/* Main Settings Form */}
      <div className="space-y-6">
        <div className="border-b border-[var(--border)] pb-2">
          <h2 className="font-serif text-[20px] font-medium">Site &amp; Bio Information</h2>
        </div>

        {/* Site Name & Currently Line */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="settings-site-name" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
              Site Name
            </label>
            <input
              id="settings-site-name"
              type="text"
              value={siteName}
              onChange={(e) => setSiteName(e.target.value)}
              className="w-full bg-[var(--surface)] border border-[var(--border)] px-3 py-2 font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              style={{ borderRadius: '4px' }}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="settings-location" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
              Location / Tagline
            </label>
            <input
              id="settings-location"
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="Mumbai, India"
              className="w-full bg-[var(--surface)] border border-[var(--border)] px-3 py-2 font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              style={{ borderRadius: '4px' }}
            />
          </div>
        </div>

        {/* Home Intro Headline */}
        <div className="space-y-1.5">
          <label htmlFor="settings-home-headline" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
            Home Headline / Introduction Line
          </label>
          <textarea
            id="settings-home-headline"
            value={homeHeadline}
            onChange={(e) => setHomeHeadline(e.target.value)}
            rows={2}
            className="w-full bg-[var(--surface)] border border-[var(--border)] px-3 py-2 font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)] resize-none"
            style={{ borderRadius: '4px' }}
          />
        </div>

        {/* About Section */}
        <div className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <label htmlFor="settings-about-title" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
              About Heading
            </label>
            <input
              id="settings-about-title"
              type="text"
              value={aboutTitle}
              onChange={(e) => setAboutTitle(e.target.value)}
              className="w-full bg-[var(--surface)] border border-[var(--border)] px-3 py-2 font-sans text-[13.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              style={{ borderRadius: '4px' }}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="settings-about-body" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
              About Bio (Markdown supported)
            </label>
            <textarea
              id="settings-about-body"
              value={aboutBody}
              onChange={(e) => setAboutBody(e.target.value)}
              rows={8}
              className="w-full bg-[var(--surface)] border border-[var(--border)] px-3 py-2 font-mono text-[13px] leading-relaxed text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
              style={{ borderRadius: '4px' }}
            />
          </div>
        </div>

        {/* Tech Stacks Group */}
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <span className="font-sans text-[13px] font-medium text-[var(--fg)]">
              Tech Stack Groups
            </span>
            <button
              type="button"
              onClick={addStackRow}
              className="cursor-pointer min-h-[36px] px-2.5 font-mono text-[12px] text-[var(--muted)] hover:text-[var(--fg)] border border-[var(--border)] bg-[var(--surface)]"
              style={{ borderRadius: '4px' }}
            >
              + Add Group
            </button>
          </div>

          <div className="space-y-2">
            {stackRows.map((row, idx) => (
              <div
                key={idx}
                className="flex items-center gap-2 border border-[var(--border)] bg-[var(--surface)] p-2"
                style={{ borderRadius: '4px' }}
              >
                <input
                  type="text"
                  value={row.category}
                  onChange={(e) => {
                    const next = [...stackRows];
                    next[idx].category = e.target.value;
                    setStackRows(next);
                  }}
                  placeholder="Category"
                  className="w-36 bg-transparent border-r border-[var(--border)] pr-2 font-sans text-[13px] text-[var(--fg)] focus:outline-none"
                />
                <input
                  type="text"
                  value={row.itemsText}
                  onChange={(e) => {
                    const next = [...stackRows];
                    next[idx].itemsText = e.target.value;
                    setStackRows(next);
                  }}
                  placeholder="Item 1, Item 2, Item 3"
                  className="flex-1 bg-transparent px-2 font-mono text-[12.5px] text-[var(--fg)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => removeStackRow(idx)}
                  aria-label="Remove stack group"
                  className="cursor-pointer text-[var(--muted)] hover:text-rose-500 font-bold px-2"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Career Timeline Editor */}
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <div>
              <span className="font-sans text-[13px] font-medium text-[var(--fg)] block">
                Career Timeline (Experience &amp; Education)
              </span>
              <span className="font-sans text-[12px] text-[var(--muted)]">
                Displayed chronologically on the About page.
              </span>
            </div>
            <button
              type="button"
              onClick={addCareerRow}
              disabled={careerTimeline.length >= 15}
              className="cursor-pointer min-h-[36px] px-2.5 font-mono text-[12px] text-[var(--muted)] hover:text-[var(--fg)] border border-[var(--border)] bg-[var(--surface)] disabled:opacity-50"
              style={{ borderRadius: '4px' }}
            >
              + Add Entry
            </button>
          </div>

          <div className="space-y-3">
            {careerTimeline.map((entry, idx) => (
              <div
                key={idx}
                className="border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2.5"
                style={{ borderRadius: '4px' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
                    Entry {idx + 1}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => moveCareerRow(idx, -1)}
                      disabled={idx === 0}
                      aria-label="Move entry up"
                      className="cursor-pointer px-2 py-0.5 font-mono text-[11px] text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-30"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      onClick={() => moveCareerRow(idx, 1)}
                      disabled={idx === careerTimeline.length - 1}
                      aria-label="Move entry down"
                      className="cursor-pointer px-2 py-0.5 font-mono text-[11px] text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-30"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      onClick={() => removeCareerRow(idx)}
                      aria-label="Remove career entry"
                      className="cursor-pointer text-[var(--muted)] hover:text-rose-500 font-bold px-2"
                    >
                      ✕
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={entry.role}
                    onChange={(e) => updateCareerRow(idx, 'role', e.target.value)}
                    placeholder="Role / Title (e.g. AI Engineer)"
                    maxLength={160}
                    className="w-full bg-[var(--bg)] border border-[var(--border)] px-2.5 py-1.5 font-sans text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                    style={{ borderRadius: '4px' }}
                  />
                  <input
                    type="text"
                    value={entry.company}
                    onChange={(e) => updateCareerRow(idx, 'company', e.target.value)}
                    placeholder="Company or University"
                    maxLength={160}
                    className="w-full bg-[var(--bg)] border border-[var(--border)] px-2.5 py-1.5 font-sans text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                    style={{ borderRadius: '4px' }}
                  />
                  <input
                    type="text"
                    value={entry.period}
                    onChange={(e) => updateCareerRow(idx, 'period', e.target.value)}
                    placeholder="Period (e.g. 2024 — Present)"
                    maxLength={80}
                    className="w-full bg-[var(--bg)] border border-[var(--border)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                    style={{ borderRadius: '4px' }}
                  />
                  <input
                    type="text"
                    value={entry.location}
                    onChange={(e) => updateCareerRow(idx, 'location', e.target.value)}
                    placeholder="Location (e.g. Mumbai)"
                    maxLength={120}
                    className="w-full bg-[var(--bg)] border border-[var(--border)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                    style={{ borderRadius: '4px' }}
                  />
                </div>

                <textarea
                  value={entry.summary}
                  onChange={(e) => updateCareerRow(idx, 'summary', e.target.value)}
                  placeholder="Concise summary of impact and systems built..."
                  rows={2}
                  maxLength={800}
                  className="w-full bg-[var(--bg)] border border-[var(--border)] px-2.5 py-1.5 font-sans text-[13px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)] resize-none"
                  style={{ borderRadius: '4px' }}
                />
              </div>
            ))}
          </div>
        </div>

        {/* Links & Socials */}
        <div className="space-y-4 pt-2">
          <h3 className="font-sans text-[13.5px] font-medium text-[var(--fg)]">
            Contact &amp; Public URLs
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="settings-email" className="block font-sans text-[12.5px] text-[var(--muted)]">
                Email Address
              </label>
              <input
                id="settings-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full bg-[var(--surface)] border border-[var(--border)] px-3 py-2 font-mono text-[12.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                style={{ borderRadius: '4px' }}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="settings-resume-url" className="block font-sans text-[12.5px] text-[var(--muted)]">
                Resume PDF URL
              </label>
              <input
                id="settings-resume-url"
                type="url"
                value={resumeUrl}
                onChange={(e) => setResumeUrl(e.target.value)}
                className="w-full bg-[var(--surface)] border border-[var(--border)] px-3 py-2 font-mono text-[12.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                style={{ borderRadius: '4px' }}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="settings-github-url" className="block font-sans text-[12.5px] text-[var(--muted)]">
                GitHub Profile URL
              </label>
              <input
                id="settings-github-url"
                type="url"
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
                className="w-full bg-[var(--surface)] border border-[var(--border)] px-3 py-2 font-mono text-[12.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                style={{ borderRadius: '4px' }}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="settings-linkedin-url" className="block font-sans text-[12.5px] text-[var(--muted)]">
                LinkedIn Profile URL
              </label>
              <input
                id="settings-linkedin-url"
                type="url"
                value={linkedinUrl}
                onChange={(e) => setLinkedinUrl(e.target.value)}
                className="w-full bg-[var(--surface)] border border-[var(--border)] px-3 py-2 font-mono text-[12.5px] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                style={{ borderRadius: '4px' }}
              />
            </div>
          </div>
        </div>

        {/* Resume PDF Management in Firestore */}
        <div
          className="border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-4"
          style={{ borderRadius: '4px' }}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
            <div>
              <h3 className="font-sans text-[14px] font-medium text-[var(--fg)]">
                Resume PDF (Firestore Storage)
              </h3>
              <p className="font-sans text-[12.5px] text-[var(--muted)]">
                Stored in Firestore <code className="font-mono text-[11.5px]">resume/main</code>. Visitors have read-only access via <code className="font-mono text-[11.5px]">/api/resume</code>.
              </p>
            </div>
            {resumeMeta ? (
              <span
                className="inline-flex items-center gap-1.5 font-mono text-[11.5px] text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 shrink-0"
                style={{ borderRadius: '3px' }}
              >
                Active ({(resumeMeta.sizeBytes / 1024).toFixed(1)} KB)
              </span>
            ) : (
              <span
                className="font-mono text-[11.5px] text-amber-600 dark:text-amber-400 border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 shrink-0"
                style={{ borderRadius: '3px' }}
              >
                No Resume Stored
              </span>
            )}
          </div>

          {resumeMeta ? (
            <div className="space-y-3">
              <div className="font-mono text-[12px] bg-[var(--bg)] border border-[var(--border)] p-3 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-[var(--fg)] truncate max-w-sm">
                    {resumeMeta.fileName}
                  </span>
                  <span className="text-[var(--muted)]">
                    {(resumeMeta.sizeBytes / 1024).toFixed(1)} KB
                  </span>
                </div>
                <div className="text-[11px] text-[var(--muted)]">
                  Last updated: {new Date(resumeMeta.updatedAt).toLocaleString()}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {/* Replace with New PDF */}
                <label
                  className="cursor-pointer min-h-[40px] px-3.5 border border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 font-sans text-[13px] font-medium flex items-center gap-1.5 transition-all"
                  style={{ borderRadius: '4px' }}
                >
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    className="hidden"
                    disabled={uploadingResume || deletingResume}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadResume(f);
                    }}
                  />
                  <span>
                    {uploadingResume ? 'Replacing PDF…' : 'Upload & Replace with New PDF'}
                  </span>
                </label>

                {/* Remove / Delete Resume */}
                <button
                  type="button"
                  onClick={() => setShowDeleteResumeConfirm(true)}
                  disabled={uploadingResume || deletingResume}
                  className="cursor-pointer min-h-[40px] px-3.5 border border-rose-500/40 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 font-sans text-[13px] font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  style={{ borderRadius: '4px' }}
                >
                  <span>{deletingResume ? 'Deleting…' : 'Remove / Delete Resume'}</span>
                </button>

                {/* Open Live PDF */}
                <a
                  href="/api/resume"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="cursor-pointer min-h-[40px] px-3.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] font-sans text-[13px] text-[var(--fg)] hover:text-[var(--accent)] flex items-center gap-1 transition-colors ml-auto"
                  style={{ borderRadius: '4px' }}
                >
                  <span>Open PDF ↗</span>
                </a>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="font-sans text-[13px] text-[var(--muted)]">
                There is currently no resume PDF stored in Firestore. Visitors will see that no resume is available, and <code className="font-mono text-[11.5px]">/api/resume</code> will return 404.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <label
                  className="cursor-pointer min-h-[40px] px-3.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] font-sans text-[13px] font-medium text-[var(--fg)] flex items-center gap-1.5 transition-colors"
                  style={{ borderRadius: '4px' }}
                >
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    className="hidden"
                    disabled={uploadingResume}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadResume(f);
                    }}
                  />
                  <span>{uploadingResume ? 'Uploading…' : 'Upload Latest Resume PDF (max 700 KB)'}</span>
                </label>

                <button
                  type="button"
                  onClick={handleSyncBundledResume}
                  disabled={uploadingResume}
                  className="cursor-pointer min-h-[40px] px-3.5 border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)] font-sans text-[13px] text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-50 transition-colors"
                  style={{ borderRadius: '4px' }}
                >
                  Restore Default Bundled PDF
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Delete Resume Confirmation Modal */}
        {showDeleteResumeConfirm && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-resume-dialog-title"
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
          >
            <div
              className="bg-[var(--surface)] border border-rose-500/40 p-6 max-w-md w-full space-y-4 shadow-xl"
              style={{ borderRadius: '6px' }}
            >
              <h3 id="delete-resume-dialog-title" className="font-serif text-[19px] font-medium text-rose-600 dark:text-rose-400">
                Permanently Delete Resume?
              </h3>
              <p className="font-sans text-[13.5px] text-[var(--fg)] leading-relaxed">
                This will delete the current resume PDF from Firestore (<code className="font-mono text-[12px]">resume/main</code>) and clear the resume download link.
              </p>
              <p className="font-sans text-[12.5px] text-[var(--muted)]">
                The endpoint <code className="font-mono text-[11.5px]">/api/resume</code> will immediately respond with 404 until you upload a new PDF.
              </p>
              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowDeleteResumeConfirm(false)}
                  disabled={deletingResume}
                  className="cursor-pointer min-h-[40px] px-4 font-sans text-[13px] text-[var(--muted)] hover:text-[var(--fg)]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleRemoveResume}
                  disabled={deletingResume}
                  className="cursor-pointer min-h-[40px] px-4 font-sans text-[13px] font-medium bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50 transition-colors"
                  style={{ borderRadius: '4px' }}
                >
                  {deletingResume ? 'Deleting…' : 'Delete Resume Permanently'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Save Changes Button */}
        <div className="pt-2">
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="cursor-pointer min-h-[44px] px-6 font-sans text-[13.5px] font-semibold bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 active:scale-[0.98] disabled:opacity-50 transition-all"
            style={{ borderRadius: '4px' }}
          >
            {saving ? 'Saving changes…' : 'Save Site Settings'}
          </button>
        </div>
      </div>

      {/* Account & Sign Out */}
      <div className="border-t border-[var(--border)] pt-8 space-y-4">
        <h3 className="font-serif text-[18px] font-medium text-[var(--fg)]">
          Admin Session
        </h3>
        <div className="flex items-center justify-between border border-[var(--border)] bg-[var(--surface)] p-4">
          <div>
            <p className="font-sans text-[13px] font-medium text-[var(--fg)]">
              Authorized Account
            </p>
            <p className="font-mono text-[12px] text-[var(--muted)]">
              {userEmail || 'pushkarajchaudhary@gmail.com'}
            </p>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            className="cursor-pointer min-h-[44px] px-4 font-sans text-[13px] text-rose-600 dark:text-rose-400 border border-rose-500/30 hover:bg-rose-500/10 transition-colors"
            style={{ borderRadius: '4px' }}
          >
            Sign out
          </button>
        </div>
      </div>

      {/* Danger Zone */}
      <div className="border border-rose-500/30 bg-rose-500/5 p-5 space-y-3" style={{ borderRadius: '4px' }}>
        <div>
          <h3 className="font-serif text-[18px] font-medium text-rose-600 dark:text-rose-400">
            Danger Zone
          </h3>
          <p className="font-sans text-[13px] text-[var(--muted)]">
            Restore sample posts and project case studies into Firestore if needed.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowDangerConfirm(true)}
          disabled={restoringSamples}
          className="cursor-pointer min-h-[44px] px-4 font-sans text-[13px] font-medium text-rose-700 dark:text-rose-300 border border-rose-500/40 hover:bg-rose-500/15 transition-colors"
          style={{ borderRadius: '4px' }}
        >
          {restoringSamples ? 'Restoring samples…' : 'Restore Samples'}
        </button>
      </div>

      {/* Confirm Modal for Danger Zone */}
      {showDangerConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="danger-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
        >
          <div
            className="w-full max-w-[440px] bg-[var(--surface)] border border-rose-500/40 p-6 space-y-4 shadow-2xl"
            style={{ borderRadius: '4px' }}
          >
            <h3 id="danger-confirm-title" className="font-serif text-[20px] font-medium text-rose-600 dark:text-rose-400">
              Restore Sample Content?
            </h3>
            <p className="font-sans text-[13.5px] text-[var(--fg)] leading-relaxed">
              This will populate missing default articles and case studies into your Firestore database. Existing posts and projects will not be overwritten.
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowDangerConfirm(false)}
                className="cursor-pointer min-h-[44px] px-4 font-sans text-[13px] text-[var(--muted)] hover:text-[var(--fg)] border border-[var(--border)] bg-[var(--bg)]"
                style={{ borderRadius: '4px' }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRestoreSamples}
                className="cursor-pointer min-h-[44px] px-4 font-sans text-[13px] font-semibold bg-rose-600 text-white hover:bg-rose-700 active:scale-[0.98]"
                style={{ borderRadius: '4px' }}
              >
                Confirm Restore
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
