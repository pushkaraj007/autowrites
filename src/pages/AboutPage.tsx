import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileDown } from 'lucide-react';
import { ExpandDivider, FadeUp, StaggerGrid, StaggerTile } from '../components/EditorialMotion.tsx';
import { Layout } from '../components/Layout.tsx';
import { MarkdownRenderer } from '../components/MarkdownRenderer.tsx';
import { useToast } from '../components/Toast.tsx';
import { useFirebase } from '../contexts/FirebaseContext.tsx';
import { useSiteData } from '../contexts/SiteDataContext.tsx';
import { sendContactMessage } from '../services/socialService.ts';
import { safeHref } from '../utils/safeUrl.ts';
import { usePageSeo } from '../utils/seo.ts';
import { formatSeoPageTitle } from '../utils/seoFormatting.ts';
import { parseTechStackGroups } from '../utils/techStack.ts';

export function AboutPage() {
  const { siteContent, projects } = useSiteData();
  const { user, openSignInSheet } = useFirebase();
  const { toast } = useToast();

  usePageSeo({
    title: formatSeoPageTitle('About', siteContent.siteName || 'Pushkaraj Chaudhari', 59),
    description:
      (siteContent.aboutBody || siteContent.homeHeadline).split('\n\n')[0]?.slice(0, 220) ||
      siteContent.homeHeadline,
    path: '/about',
    type: 'profile',
  });

  const [stackGroups] = useMemo(
    () => [parseTechStackGroups(siteContent.techStacks)],
    [siteContent.techStacks],
  );

  const careerTimeline = siteContent.careerTimeline || [];

  const projectStackLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const proj of projects) {
      for (const s of proj.stack) {
        map.set(s.toLowerCase(), s);
      }
    }
    return map;
  }, [projects]);

  const cleanedAboutBody = useMemo(() => {
    return (siteContent.aboutBody || '')
      .replace(/^##\s+Now\s*/gim, '')
      .replace(/^##\s+Previously\s*/gim, '')
      .replace(/^##\s+Before\s*/gim, '')
      .replace(/^##\s+Toolkit\s*&\s*Life\s*/gim, '')
      .trim();
  }, [siteContent.aboutBody]);

  // Contact form state
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactMessage, setContactMessage] = useState('');
  const [sendingMessage, setSendingMessage] = useState(false);

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactName.trim() || !contactEmail.trim() || !contactMessage.trim()) {
      toast('Please fill out all fields.', 'error');
      return;
    }

    if (!user) {
      toast('Please sign in with Google to send a message.', 'info');
      openSignInSheet();
      return;
    }

    setSendingMessage(true);
    try {
      await sendContactMessage({
        uid: user.uid,
        name: contactName,
        email: contactEmail,
        message: contactMessage,
      });
      toast('Message sent successfully. Thank you!', 'success');
      setContactName('');
      setContactEmail('');
      setContactMessage('');
    } catch {
      toast('Failed to send message. Please try again.', 'error');
    } finally {
      setSendingMessage(false);
    }
  };

  return (
    <Layout>
      <article className="w-full pb-12 space-y-10">
        {/* Header — clean title & location only */}
        <FadeUp delay={0} y={8} duration={0.34} className="space-y-3">
          <h1 className="font-serif text-[34px] sm:text-[42px] font-medium tracking-[-0.02em] leading-[1.15] text-[var(--fg)]">
            {siteContent.aboutTitle || 'About'}
          </h1>
          <div className="h-[2px] w-10 bg-[var(--accent)]" />
          <p className="font-mono text-[13px] text-[var(--muted)]">
            {siteContent.location || 'Mumbai, India'}
          </p>
        </FadeUp>

        <ExpandDivider delay={0.06} />

        {/* Full-width Editorial Bio */}
        <FadeUp delay={0.1} y={10} duration={0.38} className="w-full pb-8 border-b border-[var(--border)]">
          <div className="w-full [&_.editorial-prose]:max-w-none">
            <MarkdownRenderer content={cleanedAboutBody} />
          </div>
        </FadeUp>

        {/* Two-column responsive layout below: Career Timeline + Core Stack | Contact Card */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          {/* Left Column: Career Timeline & Core Stack */}
          <div className="lg:col-span-7 space-y-10">
            {careerTimeline.length > 0 && (
              <FadeUp delay={0.14} y={10} duration={0.38} className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-serif text-[22px] font-medium tracking-tight text-[var(--fg)]">
                    Experience &amp; Education
                  </h2>
                  {siteContent.resumeUrl && (
                    <a
                      href={safeHref(siteContent.resumeUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-md bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--accent)] font-mono text-[12px] text-[var(--fg)] hover:text-[var(--accent)] transition-colors shrink-0"
                    >
                      <FileDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Resume PDF</span>
                      <span className="opacity-70">↗</span>
                    </a>
                  )}
                </div>

                <ol className="relative border-l border-[var(--border)] ml-2 space-y-7">
                  {careerTimeline.map((item, idx) => (
                    <li key={`${item.company}-${item.role}-${idx}`} className="pl-6 relative">
                      <span
                        aria-hidden="true"
                        className={`absolute -left-[5px] top-1.5 w-[9px] h-[9px] rounded-full border ${
                          idx === 0
                            ? 'bg-[var(--accent)] border-[var(--accent)]'
                            : 'bg-[var(--bg)] border-[var(--border-strong)]'
                        }`}
                      />
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                          <span
                            className={`font-mono text-[12px] ${
                              idx === 0 ? 'text-[var(--accent)] font-medium' : 'text-[var(--muted)]'
                            }`}
                          >
                            {item.period}
                          </span>
                          {item.location && (
                            <span className="font-mono text-[11.5px] text-[var(--muted)]">
                              {item.location}
                            </span>
                          )}
                        </div>

                        <h3 className="font-serif text-[18px] font-medium text-[var(--fg)] leading-snug">
                          {item.role}
                        </h3>

                        <p className="font-mono text-[12.5px] text-[var(--muted)]">
                          {item.company}
                        </p>

                        {item.summary && (
                          <p className="font-sans text-[14.5px] leading-relaxed text-[var(--muted)] pt-1">
                            {item.summary}
                          </p>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              </FadeUp>
            )}

            {stackGroups.length > 0 && (
              <FadeUp delay={0.18} y={10} duration={0.38} className="space-y-6 pt-2 border-t border-[var(--border)]">
                <h2 className="font-serif text-[22px] font-medium tracking-tight text-[var(--fg)] pt-4">
                  Core technologies &amp; stack
                </h2>

                <StaggerGrid className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {stackGroups.map((group: { category: string; items: string[] }, idx: number) => (
                    <StaggerTile
                      key={`${group.category}-${idx}`}
                      index={idx}
                      className="p-4 rounded-lg bg-[var(--surface)] border border-[var(--border)] space-y-2.5"
                    >
                      <h3 className="font-sans text-[12px] font-medium text-[var(--muted)] uppercase tracking-wider">
                        {group.category}
                      </h3>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {group.items.map((tech, techIdx) => {
                          const matchedProjectStack = projectStackLookup.get(
                            tech.toLowerCase(),
                          );
                          return matchedProjectStack ? (
                            <Link
                              key={`${tech}-${techIdx}`}
                              to={`/work?stack=${encodeURIComponent(matchedProjectStack)}`}
                              title={`View projects built with ${matchedProjectStack}`}
                              className="inline-flex items-center px-2.5 py-1 rounded bg-[var(--bg)] border border-[var(--border)] font-mono text-[12px] text-[var(--fg)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors"
                            >
                              {tech}
                            </Link>
                          ) : (
                            <span
                              key={`${tech}-${techIdx}`}
                              className="inline-flex items-center px-2.5 py-1 rounded bg-[var(--bg)] border border-[var(--border)] font-mono text-[12px] text-[var(--muted)]"
                            >
                              {tech}
                            </span>
                          );
                        })}
                      </div>
                    </StaggerTile>
                  ))}
                </StaggerGrid>
              </FadeUp>
            )}
          </div>

          {/* Right Column: Contact Me Form */}
          <aside id="contact" className="lg:col-span-5 lg:sticky lg:top-24 scroll-mt-20">
            <FadeUp delay={0.16} y={10} duration={0.38}>
              <section className="p-5 sm:p-7 rounded-lg bg-[var(--surface)] border border-[var(--border)] space-y-6">
                <div className="space-y-1">
                  <h2 className="font-serif text-[22px] font-medium tracking-tight text-[var(--fg)]">
                    Contact me
                  </h2>
                  <p className="font-sans text-[13.5px] text-[var(--muted)]">
                    Send a message directly. It will be delivered securely to the admin panel.
                  </p>
                </div>

                <form onSubmit={handleSendMessage} className="space-y-4">
                  <div className="space-y-1.5">
                    <label htmlFor="contact-name" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                      Your name
                    </label>
                    <input
                      id="contact-name"
                      type="text"
                      value={contactName}
                      onChange={(e) => setContactName(e.target.value)}
                      maxLength={120}
                      placeholder="Jane Doe"
                      className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-md px-3.5 py-2.5 font-sans text-[14px] text-[var(--fg)] placeholder:text-[var(--muted)]/60 focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="contact-email" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                      Email address
                    </label>
                    <input
                      id="contact-email"
                      type="email"
                      value={contactEmail}
                      onChange={(e) => setContactEmail(e.target.value)}
                      maxLength={160}
                      placeholder="jane@example.com"
                      className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-md px-3.5 py-2.5 font-sans text-[14px] text-[var(--fg)] placeholder:text-[var(--muted)]/60 focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="contact-message" className="block font-sans text-[13px] font-medium text-[var(--fg)]">
                      Message
                    </label>
                    <textarea
                      id="contact-message"
                      value={contactMessage}
                      onChange={(e) => setContactMessage(e.target.value)}
                      maxLength={2000}
                      rows={5}
                      placeholder="What would you like to discuss?"
                      className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-md px-3.5 py-2.5 font-sans text-[14px] text-[var(--fg)] placeholder:text-[var(--muted)]/60 focus:outline-none focus:border-[var(--accent)] resize-none"
                    />
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <span className="font-mono text-[11.5px] text-[var(--muted)]">
                      {contactMessage.length}/2000
                    </span>
                    <button
                      type="submit"
                      disabled={sendingMessage}
                      className="cursor-pointer min-h-[44px] px-6 rounded-md font-sans text-[13.5px] font-semibold bg-[var(--fg)] text-[var(--bg)] hover:opacity-90 active:scale-[0.98] disabled:opacity-50 transition-all"
                    >
                      {sendingMessage ? 'Sending…' : 'Send message'}
                    </button>
                  </div>
                </form>
              </section>
            </FadeUp>
          </aside>
        </div>
      </article>
    </Layout>
  );
}
