import { describe, expect, it, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import {
  isPrivateOrReservedIp,
  isSyntacticallySafePublicHttpsUrl,
} from '../server/security/ssrfGuard.ts';
import { sanitizeSvgHtml } from '../src/utils/safeUrl.ts';
import { filterOutBugReportNoise } from '../src/utils/labSafetyAndBundle.ts';
import { billingGuard, createDefaultBillingGuardConfig } from '../server/billingGuard.ts';
import { generateWithBackoffAndFallback } from '../server/editorial/modelConfig.ts';

describe('Outbound Fetch Guard & Private IP Blocking', () => {
  it('blocks loopback, RFC1918, CGNAT, cloud metadata, and IPv6 local/mapped addresses', () => {
    const blockedIps = [
      '127.0.0.1',
      '127.255.255.254',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.10',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '::',
      'fe80::1',
      'fc00::1',
      'fd12:3456:789a::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:10.0.0.5',
    ];
    for (const ip of blockedIps) {
      expect(isPrivateOrReservedIp(ip), `Expected ${ip} to be blocked`).toBe(true);
    }

    const allowedIps = ['1.1.1.1', '8.8.8.8', '140.82.114.4', '2606:4700:4700::1111'];
    for (const ip of allowedIps) {
      expect(isPrivateOrReservedIp(ip), `Expected ${ip} to be allowed`).toBe(false);
    }
  });

  it('allows only credential-free public HTTPS URLs', () => {
    expect(isSyntacticallySafePublicHttpsUrl('https://github.com/org/repo')).toBe(true);
    expect(isSyntacticallySafePublicHttpsUrl('https://arxiv.org/abs/2401.00001')).toBe(true);

    expect(isSyntacticallySafePublicHttpsUrl('http://github.com/org/repo')).toBe(false);
    expect(isSyntacticallySafePublicHttpsUrl('https://localhost:3000/api')).toBe(false);
    expect(isSyntacticallySafePublicHttpsUrl('https://169.254.169.254/latest/meta-data/')).toBe(false);
    expect(isSyntacticallySafePublicHttpsUrl('https://metadata.google.internal/computeMetadata/v1/')).toBe(false);
    expect(isSyntacticallySafePublicHttpsUrl('https://service.internal/secret')).toBe(false);
    expect(isSyntacticallySafePublicHttpsUrl('https://user:pass@github.com/org/repo')).toBe(false);
  });
});

describe('SVG Sanitization', () => {
  it('strips active tags, inline event handlers, and javascript URIs from SVG markup', () => {
    const dirtySvg =
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><a href="javascript:alert(3)"><rect width="10" height="10" onclick="alert(4)"/></a><iframe src="https://evil.example"></iframe></svg>';
    const clean = sanitizeSvgHtml(dirtySvg);
    expect(clean.toLowerCase()).not.toContain('<script');
    expect(clean.toLowerCase()).not.toContain('<iframe');
    expect(clean.toLowerCase()).not.toContain('onload');
    expect(clean.toLowerCase()).not.toContain('onclick');
    expect(clean.toLowerCase()).not.toContain('javascript:');
    expect(clean.toLowerCase()).toContain('<rect');
  });
});

describe('Problem Radar Anti-Announcement Filter & Free Gemini Search Default', () => {
  it('filters out generic public announcements, launches, funding news, and changelogs', () => {
    const { kept, filteredOut } = filterOutBugReportNoise([
      {
        id: 'ann1',
        platform: 'hackernews',
        title: 'Show HN: Introducing our new AI workspace platform',
        url: 'https://news.ycombinator.com/item?id=1',
        labels: [],
      },
      {
        id: 'ann2',
        platform: 'gemini_search',
        title: 'AcmeAI raises $25M Series A funding round to accelerate enterprise agents',
        url: 'https://example.com/funding',
        labels: [],
      },
      {
        id: 'ann3',
        platform: 'github',
        title: 'v2.4.0 Release Notes and Changelog',
        url: 'https://github.com/org/repo/issues/2',
        labels: [],
      },
      {
        id: 'real1',
        platform: 'stackoverflow',
        title: 'How to preserve merged header cells when extracting multi-column financial PDF tables',
        url: 'https://stackoverflow.com/questions/999001',
        labels: [],
      },
    ]);

    expect(kept.map((item) => item.id)).toEqual(['real1']);
    expect(filteredOut).toHaveLength(3);
  });

  it('enables free-tier Gemini Search grounding by default', () => {
    const cfg = createDefaultBillingGuardConfig();
    expect(cfg.allowSearchGrounding).toBe(true);
  });

  it('retries without thinkingConfig/tools on HTTP 400 config rejection', async () => {
    billingGuard.syncConfig({
      ...createDefaultBillingGuardConfig(),
      zeroBillMode: true,
      monthlyBudgetCapUsd: 0,
    });

    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('400 INVALID_ARGUMENT: thinkingConfig unsupported'), { status: 400 }))
      .mockResolvedValueOnce({
        text: 'Recovered cleanly without thinkingConfig',
        usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 12 },
      });

    const mockAi = { models: { generateContent } } as unknown as GoogleGenAI;

    const res = await generateWithBackoffAndFallback({
      ai: mockAi,
      endpoint: '/api/test/400-retry',
      preferredModel: 'gemini-3.1-flash-lite',
      fallbackModel: 'gemini-4-hydrogen',
      contents: 'Analyze bottleneck',
      config: {
        thinkingConfig: { thinkingBudget: 0 },
      },
      maxRetries: 1,
      baseDelayMs: 10,
    });

    expect(res.response.text).toBe('Recovered cleanly without thinkingConfig');
    expect(generateContent).toHaveBeenCalledTimes(2);
  });
});
