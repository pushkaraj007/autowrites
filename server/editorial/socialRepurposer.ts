import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { SocialAngle, SocialRepurposeResult } from '../../src/types.ts';
import { billingGuard, BillingGuardBlockedError } from '../billingGuard.ts';
import { analyzeAuthorStyle, type AuthorPostCorpusItem } from './styleAnalyzer.ts';

const SOCIAL_MODEL = 'gemini-3.1-flash-lite';
const SOCIAL_FALLBACK_MODEL = 'gemini-4-hydrogen';

const SOCIAL_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    oneLiner: {
      type: Type.STRING,
      description: 'One punchy 1-sentence hook summarizing the core engineering insight (<= 160 chars).',
    },
    linkedinPost: {
      type: Type.STRING,
      description:
        'A crisp, builder-style LinkedIn post (160-260 words). Open with a concrete hook in 1-2 short lines, use short readable paragraphs, zero corporate cringe, zero emojis spam, max 3 subtle hashtags at the end.',
    },
    xThread: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        'A 5 to 7 tweet X/Twitter thread. Every single tweet MUST be strictly under 270 characters, punchy, concrete, and numbered (1/N ... N/N).',
    },
  },
  required: ['oneLiner', 'linkedinPost', 'xThread'],
};

const ANGLE_DIRECTIVES: Record<SocialAngle, string> = {
  'builder-insight':
    'Lead with the practical engineering takeaway — what actually changes for engineers shipping production systems this week.',
  'contrarian-take':
    'Lead with a calm, grounded contrarian stance challenging the mainstream launch hype with concrete system trade-offs.',
  'technical-breakdown':
    'Lead with how the mechanism actually works under the hood — architecture, bottlenecks, latency/memory math, and real constraints.',
};

export async function generateSocialRepurpose(params: {
  ai: GoogleGenAI;
  title: string;
  excerpt: string;
  body: string;
  postUrl?: string;
  angle: SocialAngle;
  authorCorpus: AuthorPostCorpusItem[];
}): Promise<SocialRepurposeResult> {
  billingGuard.assertGeminiAllowed({
    endpoint: 'autopilot:repurpose-social',
    wantsGrounding: false,
    isBackground: false,
  });

  const style = analyzeAuthorStyle(params.authorCorpus, `${params.title} ${params.excerpt}`);
  const angleNote = ANGLE_DIRECTIVES[params.angle] || ANGLE_DIRECTIVES['builder-insight'];

  const systemInstruction = `You repurpose technical engineering essays into high-signal LinkedIn posts and X threads for a senior AI & systems engineer.

MEASURED AUTHOR VOICE:
${style.rhythmDirective}

STRICT ANTI-CRINGE RULES:
1. NEVER use LinkedIn bro-etry clichés ("I was today years old", "Agree?", "Unpopular opinion:", "Let's unpack", "Here's the kicker", "Game-changer", "Mind-blown", "🚀🔥💡").
2. Keep every X/Twitter post strictly under 270 characters.
3. Ground every number, benchmark, and architectural detail strictly in the source essay below — never invent metrics.
4. Keep tone calm, sharp, technically credible, and concise.`;

  const contents = `Repurpose this technical essay into a LinkedIn post and an X thread.

ANGLE: ${angleNote}
ESSAY TITLE: ${params.title}
ESSAY EXCERPT: ${params.excerpt}
${params.postUrl ? `OPTIONAL LINK TO INCLUDE IN FINAL POST/TWEET: ${params.postUrl}` : ''}

ESSAY BODY:
${params.body.slice(0, 9500)}`;

  const runModel = async (model: string) => {
    const res = await params.ai.models.generateContent({
      model,
      contents,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: SOCIAL_SCHEMA,
      } as never,
    });
    const text = (res.text || '').trim();
    billingGuard.recordGeminiUsage({
      endpoint: 'autopilot:repurpose-social',
      model,
      grounded: false,
      usageMetadata: res.usageMetadata,
      fallbackPromptChars: contents.length + systemInstruction.length,
      fallbackOutputChars: text.length,
    });
    return JSON.parse(text) as {
      oneLiner?: string;
      linkedinPost?: string;
      xThread?: string[];
    };
  };

  let parsed: { oneLiner?: string; linkedinPost?: string; xThread?: string[] };
  try {
    parsed = await runModel(SOCIAL_MODEL);
  } catch (err) {
    if (err instanceof BillingGuardBlockedError) throw err;
    parsed = await runModel(SOCIAL_FALLBACK_MODEL);
  }

  const xThread = Array.isArray(parsed.xThread)
    ? parsed.xThread
        .map((t) => String(t || '').trim())
        .filter(Boolean)
        .slice(0, 8)
    : [];

  return {
    oneLiner: String(parsed.oneLiner || params.excerpt || params.title).trim().slice(0, 220),
    linkedinPost: String(parsed.linkedinPost || '').trim(),
    xThread,
    angle: params.angle,
    generatedAt: new Date().toISOString(),
  };
}
