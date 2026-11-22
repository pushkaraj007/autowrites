import { SITE_INFO } from '../config/admin.ts';
import type { CareerItem, Post, Project, SiteContent } from '../types.ts';

export const DEFAULT_TECH_STACKS: string[] = [
  'Programming & Backend :: Python, SQL, TypeScript, JavaScript, FastAPI, REST APIs, GraphQL, Pydantic, PostgreSQL, DuckDB, Unit Testing',
  'Agentic AI & Frameworks :: LangGraph, LangChain, CrewAI, Multi-Agent Systems, Tool Calling',
  'RAG & Vector Search :: LanceDB, ChromaDB, pgvector, FAISS, Hybrid Retrieval, Embeddings',
  'Evaluation & LLM Platforms :: RAGAS, LangSmith, AWS Bedrock, Ollama, OpenAI, Anthropic',
  'Cloud, DevOps & Integrations :: Azure, Docker, Kubernetes, Git, GitHub Actions, Microsoft Graph API, Power Automate, MSAL, OAuth 2.0',
  'Frontend :: React, Next.js',
];

export const SEED_CAREER_TIMELINE: CareerItem[] = [
  {
    role: 'AI Engineer — AI Competency Center (AICC)',
    company: 'Linedata',
    period: '2025 — Present',
    location: 'Mumbai',
    summary:
      'Building internal agentic platform infrastructure, trajectory-level LangSmith evaluation gates, and automated balance-sheet reconciliation pipelines against legacy financial systems.',
  },
  {
    role: 'AI Engineer — Innovation Labs',
    company: 'Linedata',
    period: '2024 — 2025',
    location: 'Mumbai',
    summary:
      'Engineered compliance RAG for American Express AML & GRC analysts (85%+ RAGAS recall), an internal Azure copilot serving 500+ employees (60% lower LLM spend), and a semantic Text-to-SQL engine across 7 backends.',
  },
  {
    role: 'B.E. in Information Technology',
    company: 'University of Mumbai',
    period: '2020 — 2024',
    location: 'Mumbai',
    summary:
      'Completed undergraduate engineering in Information Technology with focus on distributed systems, relational databases, and applied machine learning.',
  },
];

export const SEED_SITE_CONTENT: SiteContent = {
  siteName: SITE_INFO.name,
  location: SITE_INFO.location,
  homeHeadline:
    "I'm an AI engineer at Linedata in Mumbai. I build retrieval and agent systems for finance and compliance teams, and write down what breaks along the way.",
  aboutTitle: 'About Me',
  aboutBody: `I'm Pushkaraj, an AI engineer based in Mumbai building retrieval systems, agentic workflows, and schema-intelligence data engines for enterprise databases and document catalogs.

At Linedata's AI Competency Center (AICC), I build platform infrastructure, evaluation harnesses, and governed multi-agent workflows—including automated balance-sheet reconciliation—against legacy financial systems. In Innovation Labs, I engineered compliance RAG for AML and GRC analysts, an internal copilot serving 500+ employees on Azure, and a semantic Text-to-SQL engine across 7 database backends.

I graduated with a B.E. in Information Technology from Mumbai University in 2024. Day to day, I work primarily with Python, TypeScript, SQL, and LangGraph across PostgreSQL, DuckDB, and vector stores, deploying services with Docker and Kubernetes.`,
  techStacks: DEFAULT_TECH_STACKS,
  careerTimeline: SEED_CAREER_TIMELINE,
  email: SITE_INFO.email,
  githubUrl: SITE_INFO.githubUrl,
  linkedinUrl: SITE_INFO.linkedinUrl,
  resumeUrl: SITE_INFO.resumeUrl,
  updatedAt: '2026-11-14T00:00:00.000Z',
};

export const SEED_POSTS: Omit<Post, 'id'>[] = [
  {
    slug: 'why-retrieval-breaks-before-prompts',
    title: 'Your RAG answer is wrong, and it is probably not the prompt',
    summary:
      'Debugging retrieval recall, chunk boundaries, and hybrid scoring before touching a single system instruction.',
    tags: ['rag', 'retrieval', 'evaluation'],
    status: 'published',
    publishedAt: '2026-11-12T09:00:00.000Z',
    updatedAt: '2026-11-12T09:00:00.000Z',
    body: `Most teams debug a bad RAG answer by rewriting the system prompt three times. Almost every time I actually inspect the retrieved chunks, the answer was never in the context window to begin with.

## Measure recall before tweaking tone

If the top-k chunks do not contain the policy clause or exception row, a smarter model just hallucinates more fluently. Measuring **context recall** separately from answer generation splits the problem in half immediately.

| Failure mode | Symptom in UI | Real fix |
| --- | --- | --- |
| Naive fixed-size splitting | Clause split from its exception | Structure-aware chunking with parent headers |
| Dense-only embeddings | Misses exact form codes or policy IDs | Hybrid BM25 + vector score fusion |
| Missing metadata filter | Pulls outdated 2022 policy PDF | Mandatory jurisdiction and effective-date filters |

## Why hybrid search catches exact identifiers

In financial compliance documents, analysts search for exact rule codes (\`AML-402B\`, \`FATCA-W8\`) alongside natural language questions. Dense vectors treat \`402B\` and \`402C\` as nearly identical neighbors.

\`\`\`python
def fuse_scores(
    dense_hits: list[tuple[str, float]],
    lexical_hits: list[tuple[str, float]],
    rrf_k: int = 60,
) -> list[str]:
    scores: dict[str, float] = {}
    for rank, (doc_id, _) in enumerate(dense_hits, start=1):
        scores[doc_id] = scores.get(doc_id, 0.0) + 1.0 / (rrf_k + rank)
    for rank, (doc_id, _) in enumerate(lexical_hits, start=1):
        scores[doc_id] = scores.get(doc_id, 0.0) + 1.0 / (rrf_k + rank)
    return [doc_id for doc_id, _ in sorted(scores.items(), key=lambda x: x[1], reverse=True)]
\`\`\`

## Keep chunks legible on their own

A chunk pulled out of a 90-page PDF without its section breadcrumb is half blind. Prepending the document title and section hierarchy (\`Section 4 > Exceptions > High-Risk Entities\`) before embedding gives both the retriever and the reranker enough signal to tell two similar clauses apart.

## Touch the prompt last

Once context recall sits above your threshold on a real test set of analyst queries, prompt edits suddenly become small and boring—usually just enforcing citation format and telling the model to refuse when sources conflict.`,
  },
  {
    slug: 'semantic-schema-catalogs-text-to-sql',
    title: 'Giving Text-to-SQL agents a schema catalog instead of raw DDL',
    summary:
      'Why dumping raw table definitions fails across multiple database backends and what belongs in a semantic catalog.',
    tags: ['text-to-sql', 'agents', 'langgraph'],
    status: 'published',
    publishedAt: '2026-11-04T09:00:00.000Z',
    updatedAt: '2026-11-04T09:00:00.000Z',
    body: `Dumping \`SHOW CREATE TABLE\` into a prompt works cleanly on five toy tables. On production financial schemas with cryptic column names, legacy views, and seven different SQL dialects, the model starts inventing joins on column names that only look similar.

## Raw schemas lie by omission

A raw DDL block tells the agent column types, not business meaning. It cannot tell whether \`amt_net\` already excludes tax, why \`acct_status = 'P'\` means pending rather than posted, or which timestamp column drives fiscal-quarter reporting.

## What belongs in a semantic catalog

Instead of shipping raw DDL, each table entry in our catalog carries only what an engineer would write on a whiteboard for a new teammate:

- **Business aliases**: plain-English phrases analysts actually type.
- **Canonical joins**: explicit foreign-key expressions so the agent never guesses composite keys.
- **Dialect hints**: small per-backend rules (DuckDB vs PostgreSQL date truncation, identifier quoting).
- **Safe filters**: mandatory tenant or active-record predicates enforced before execution.

\`\`\`sql
-- Dialect validation check before running generated SQL
SELECT account_id, SUM(settled_amount) AS total_settled
FROM ledger_entries
WHERE posting_status = 'POSTED'
  AND trade_date >= DATE_TRUNC('quarter', CURRENT_DATE)
GROUP BY account_id;
\`\`\`

## Separating schema lookup from SQL synthesis

Routing everything through a single monolithic prompt bloats token usage and accuracy drops fast. A two-step LangGraph flow—retrieve relevant catalog entities first, verify the join path, then synthesize dialect-specific SQL—cuts invalid column hallucinations sharply.

## Dry-run validation beats apology messages

Every generated query goes through read-only AST checks and an \`EXPLAIN\` pass against the target backend before returning rows. Catching syntax or missing-column errors deterministically lets the repair node fix them once instead of showing broken SQL to the user.`,
  },
  {
    slug: 'evaluating-multi-agent-workflows',
    title: 'Evaluating multi-agent workflows without fooling yourself',
    summary:
      'Separating tool-routing assertions from end-to-end trajectories so CI catches silent agent regressions.',
    tags: ['agents', 'evaluation', 'langgraph'],
    status: 'published',
    publishedAt: '2026-10-22T09:00:00.000Z',
    updatedAt: '2026-10-22T09:00:00.000Z',
    body: `End-to-end LLM-as-judge scores look reassuring on a dashboard until a tiny change in tool descriptions silently doubles step count and cost without changing the final answer string.

## Grade trajectories, not only final prose

In multi-step workflows—such as balance-sheet reconciliation—you care whether the agent fetched the right source ledger, invoked the comparison tool once, and respected guardrails on missing data.

## Deterministic checks first

Before spending tokens on an evaluation judge, run fast deterministic checks on the recorded trace:

1. Did the graph terminate within the maximum step budget?
2. Were restricted write tools skipped during read-only runs?
3. Do cited totals match the raw numbers returned by tool outputs?

## Pinning a small adversarial golden set

Twenty real failure cases collected from production bugs beat two hundred synthetic paraphrases. Every time a workflow breaks in staging, that exact trace input goes straight into the regression suite so it only surprises us once.

## Treating prompts and graphs like versioned code

Prompt templates, routing edges, and schema definitions ship together through CI. If an evaluation run drops tool-selection accuracy on the golden set, the pull request stops there.`,
  },
  {
    slug: 'why-this-site',
    title: 'Why this site exists',
    summary: 'Notes I keep rewriting at work, kept in one place.',
    tags: ['notes'],
    status: 'published',
    publishedAt: '2026-10-10T09:00:00.000Z',
    updatedAt: '2026-10-10T09:00:00.000Z',
    body: `I keep ending up with the same notes: why a retrieval pipeline failed, what a schema catalog actually needs to contain, which evaluation metric lied to me. They live in scattered docs and chat threads. This is where they go instead.

Most posts here are technical—RAG, agents, Text-to-SQL, LLM infrastructure. Some won't be. I write when I run into something worth remembering, not on a schedule.`,
  },
];

export const SEED_PROJECTS: Omit<Project, 'id'>[] = [
  {
    slug: 'text-to-sql-seven-backends',
    title: 'Multi-agent Text-to-SQL across 7 backends',
    oneLiner:
      'LangGraph Text-to-SQL engine with a custom schema-intelligence catalog across 7 database engines.',
    stack: ['Python', 'LangGraph', 'FastAPI', 'PostgreSQL', 'DuckDB', 'React'],
    links: {},
    order: 1,
    status: 'published',
    body: `## Problem

Analysts needed to query operational and reporting data spanning 7 different database engines plus Excel/Parquet files in plain English, without manually translating dialects or knowing obscure 100+ column legacy schemas.

## Constraints

- Support 7 distinct database backends and SQL dialects without turning prompts into brittle \`if/else\` spaghetti.
- Enforce strictly read-only, database-to-column RBAC before any query touches a production store.

## What I built

Built a full-stack multi-agent LangGraph + FastAPI + React analytics platform backed by a custom AI schema-intelligence catalog mapping foreign keys and column metadata into business aliases and canonical join paths, running schema lookup at 2.7 ms per query.

## What went wrong

Early prototypes passed raw DDL into a single prompt. Table-selection accuracy sat at 21% whenever tables shared generic column names like \`status\` or \`created_dt\`, and models frequently mixed PostgreSQL functions into non-Postgres queries.

## Result

Moving domain semantics and join paths into the structured catalog raised table-selection accuracy from 21% to 98% (4/18 to 18/18 join-plan coverage on benchmark) and reached 87% SQL accuracy—cutting reporting turnaround from 2–3 days to hours.`,
  },
  {
    slug: 'compliance-rag-aml-grc',
    title: 'Compliance RAG for AML & GRC analysts',
    oneLiner:
      'Traceable retrieval platform built in Innovation Labs for American Express AML and GRC analysts.',
    stack: ['Python', 'FastAPI', 'GraphQL', 'Hybrid Retrieval', 'RAGAS'],
    links: {},
    order: 2,
    status: 'published',
    body: `## Problem

AML and GRC compliance analysts spent hours cross-referencing dense regulatory circulars, policies, and risk intelligence where missing a single caveat invalidates a review.

## Constraints

- Every generated claim had to link back to exact retrieved passages with automated PII masking and output guardrails.
- Evaluation had to quantify retrieval recall separately from answer wording using RAGAS.

## What I built

Built a production compliance RAG platform hardening FastAPI and GraphQL services with custom structure-aware chunking, hybrid retrieval, metadata scoping, retrieval validation, and continuous RAGAS tracking.

## What went wrong

Dense-only embeddings missed exact policy identifiers, naive chunking separated clauses from exceptions, and initial unindexed queries took 60–90 seconds during compliance investigations.

## Result

Raised RAGAS context recall from 70% to 85%+ and cut investigation query latency from 60–90 seconds down to under 20 seconds while keeping every answer strictly citation-grounded.`,
  },
  {
    slug: 'agentic-developer-platform',
    title: 'Agentic Developer Platform',
    oneLiner:
      'Internal platform at Linedata AICC to compose, govern, and evaluate multi-agent workflows against legacy financial systems.',
    stack: ['Python', 'LangGraph', 'LangSmith', 'FastAPI', 'PostgreSQL', 'Docker', 'Kubernetes'],
    links: {},
    order: 3,
    status: 'published',
    body: `## Problem

Engineering teams building AI workflows against legacy financial systems were reinventing orchestration, RBAC, audit logging, and evaluation harnesses independently for each project.

## Constraints

- Integrate with legacy financial services and data formats without assuming clean greenfield REST APIs.
- Enforce granular RBAC, execution audit logging, and automated LangSmith evaluation gates before workflows move to production.

## What I built

Inside Linedata's AI Competency Center (AICC), built core platform infrastructure for composing, governing, and evaluating multi-agent workflows—including a LangGraph balance-sheet reconciliation pipeline and AI-assisted SDLC CI/CD tooling.

## What went wrong

Evaluating multi-step agents purely by comparing final text outputs hid subtle regressions where an agent took detours or retried failing tools silently.

## Result

Standardized workflow composition, trajectory-level evaluation via LangSmith, and governance across teams—saving financial analysts 40–50 minutes per reconciliation cycle.`,
  },
  {
    slug: 'internal-azure-copilot',
    title: 'Internal AI copilot & complexity router',
    oneLiner:
      'Enterprise Azure support copilot across 10,000+ docs for 500+ employees, paired with a bedrock-to-Ollama cost router.',
    stack: ['Python', 'FastAPI', 'Azure', 'LanceDB', 'ChromaDB', 'AWS Bedrock', 'Ollama', 'React'],
    links: {},
    order: 4,
    status: 'published',
    body: `## Problem

500+ employees across teams needed fast answers from 10,000+ technical documents, tickets, and incident resolutions without pasting proprietary context into consumer AI tools or burning cloud inference budget on trivial queries.

## Constraints

- Deploy inside governed Azure infrastructure with automated document sync and enterprise authentication.
- Reduce cloud LLM inference spend without sacrificing quality on complex multi-hop troubleshooting questions.

## What I built

Designed and shipped Linedata's internal AI copilot on Azure backed by LanceDB and ChromaDB, alongside a complexity-based router that offloads simpler queries and ingestion metadata generation from AWS Bedrock to local Ollama models.

## What went wrong

Early latency spikes during peak usage and ambiguous queries lacking team context degraded answer relevance until scoped retrieval routing and automated sync cadence were tuned.

## Result

Adopted by 500+ employees searching 10,000+ documents—cutting internal support effort by ~70% while lowering cloud LLM inference costs by 60%.`,
  },
];
