import fs from 'node:fs/promises';
import path from 'node:path';
import type { PublicMonetizationConfig } from '../../src/types.ts';

const CONFIG_FILE = path.resolve(process.cwd(), '.signaldesk-monetization.json');

export function createDefaultMonetizationConfig(): PublicMonetizationConfig {
  return {
    enabled: true,
    tipLabel: 'Buy me a coffee',
    tipNote: 'SignalDesk runs 100% free with zero paywalls. If the daily radar or writing grader saves you time, a small tip keeps it online.',
    tipUrl: '',
    proKitEnabled: true,
    proKitTitle: 'Self-Hosted Editorial Autopilot Kit',
    proKitDescription:
      'Get the multi-engine RRF signal ranker, stylometry voice cloner, and Gemini prompt blueprint to run your own private writing desk.',
    proKitPriceLabel: '$9 one-time',
    proKitUrl: '',
    sponsorEnabled: true,
    sponsorLabel: 'Weekly Sponsor Slot · $15/wk',
    sponsorPitch:
      'Put your developer tool, newsletter, or open-source project in front of AI engineers and technical writers reading SignalDesk.',
    sponsorUrl: 'mailto:pushkarajchaudhary@gmail.com?subject=SignalDesk%20Weekly%20Sponsor%20Slot',
    updatedAt: new Date().toISOString(),
  };
}

function sanitizeSafeUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, 400);
  if (!trimmed) return '';
  if (/^(https?:\/\/|mailto:)/i.test(trimmed)) return trimmed;
  return '';
}

function sanitizeConfig(next: Partial<PublicMonetizationConfig>, base: PublicMonetizationConfig): PublicMonetizationConfig {
  return {
    enabled: typeof next.enabled === 'boolean' ? next.enabled : base.enabled,
    tipLabel:
      typeof next.tipLabel === 'string' && next.tipLabel.trim()
        ? next.tipLabel.trim().slice(0, 60)
        : base.tipLabel,
    tipNote:
      typeof next.tipNote === 'string' && next.tipNote.trim()
        ? next.tipNote.trim().slice(0, 260)
        : base.tipNote,
    tipUrl: typeof next.tipUrl === 'string' ? sanitizeSafeUrl(next.tipUrl) : base.tipUrl,
    proKitEnabled: typeof next.proKitEnabled === 'boolean' ? next.proKitEnabled : base.proKitEnabled,
    proKitTitle:
      typeof next.proKitTitle === 'string' && next.proKitTitle.trim()
        ? next.proKitTitle.trim().slice(0, 80)
        : base.proKitTitle,
    proKitDescription:
      typeof next.proKitDescription === 'string' && next.proKitDescription.trim()
        ? next.proKitDescription.trim().slice(0, 280)
        : base.proKitDescription,
    proKitPriceLabel:
      typeof next.proKitPriceLabel === 'string' && next.proKitPriceLabel.trim()
        ? next.proKitPriceLabel.trim().slice(0, 40)
        : base.proKitPriceLabel,
    proKitUrl: typeof next.proKitUrl === 'string' ? sanitizeSafeUrl(next.proKitUrl) : base.proKitUrl,
    sponsorEnabled: typeof next.sponsorEnabled === 'boolean' ? next.sponsorEnabled : base.sponsorEnabled,
    sponsorLabel:
      typeof next.sponsorLabel === 'string' && next.sponsorLabel.trim()
        ? next.sponsorLabel.trim().slice(0, 80)
        : base.sponsorLabel,
    sponsorPitch:
      typeof next.sponsorPitch === 'string' && next.sponsorPitch.trim()
        ? next.sponsorPitch.trim().slice(0, 260)
        : base.sponsorPitch,
    sponsorUrl:
      typeof next.sponsorUrl === 'string' ? sanitizeSafeUrl(next.sponsorUrl) : base.sponsorUrl,
    updatedAt: new Date().toISOString(),
  };
}

let cachedConfig: PublicMonetizationConfig | null = null;

export async function getPublicMonetizationConfig(): Promise<PublicMonetizationConfig> {
  if (cachedConfig) return { ...cachedConfig };
  const defaults = createDefaultMonetizationConfig();
  try {
    const raw = await fs.readFile(CONFIG_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PublicMonetizationConfig>;
    cachedConfig = sanitizeConfig(parsed, defaults);
  } catch {
    cachedConfig = defaults;
  }
  return { ...cachedConfig };
}

export async function savePublicMonetizationConfig(
  incoming: Partial<PublicMonetizationConfig>,
): Promise<PublicMonetizationConfig> {
  const current = await getPublicMonetizationConfig();
  const next = sanitizeConfig(incoming, current);
  cachedConfig = next;
  try {
    await fs.writeFile(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf-8');
  } catch {
    // Non-fatal on read-only ephemeral filesystems; in-memory state remains active
  }
  return { ...next };
}
