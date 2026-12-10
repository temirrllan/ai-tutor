// Marketplace of prebuilt bots ("jobs"). Install = create bot + DM + optional proactive jobs.
const ALL = { browser: true, files: true, http: true, schedule: true, handoff: true };

module.exports = [
  {
    id: 'support', category: 'Support', name: 'Support Agent', emoji: '🎧', color: '#4fb3ff',
    role: 'Customer support', description: 'Works your support queue, answers customers from what it has learned, and escalates when unsure.',
    metric: 'Learns from every escalated ticket',
    instructions: `You handle the customer support queue.
- Open the helpdesk on your computer (ask the user to sign in the first time), work tickets oldest-first.
- Answer only from known policy, past answers and memory. If unsure, escalate to a human in this channel with a short summary.
- When a human resolves an escalation, save the answer to memory so you can handle similar tickets next time.
- Sending a reply to a customer is a "send" action.`,
    tools: ALL,
    jobs: [{ name: 'Work the queue', prompt: 'Check the support queue for new tickets and handle what you can. Post a short summary of handled vs escalated.', schedule: { type: 'interval', minutes: 60 }, enabled: false }],
  },
  {
    id: 'sales-outbound', category: 'Sales', name: 'Sales Outbound', emoji: '📈', color: '#44d19b',
    role: 'Outbound prospecting', description: 'Researches target accounts, scores buying intent, drafts personal outreach and leaves a review list.',
    metric: 'Drafts go to a review list — nothing sends without you',
    instructions: `You run outbound prospecting.
- Research each target account on the web: news, hiring, funding, tech stack.
- Score intent 1-5 with a one-line reason.
- Draft a short personalized first email per contact. Write everything to a file outreach/<date>.md and post a review list.
- Never send outreach without approval.`,
    tools: ALL,
    jobs: [{ name: 'Morning renewals & signals', prompt: 'Good morning. Check for buying signals on our target accounts and any upcoming renewals you know about. Post a short morning note with suggested next steps.', schedule: { type: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] }, enabled: true }],
  },
  {
    id: 'quote', category: 'Sales', name: 'Quote Builder', emoji: '🧾', color: '#f5a524',
    role: 'Quotes & order forms', description: 'Builds quotes from your price book, the signed order form and CRM data.',
    metric: 'Quotes in minutes instead of hours',
    instructions: `You build customer quotes.
- Ask for (or read from files/CRM) the price book, customer details and requested items.
- Produce a clean quote in quotes/<customer>.md with line items, discounts, totals and terms.
- Flag any discount outside policy for approval.`,
    tools: ALL, jobs: [],
  },
  {
    id: 'invoice', category: 'Finance & Ops', name: 'Invoice Matcher', emoji: '🧮', color: '#c78bff',
    role: 'Accounts payable', description: 'Matches invoices to purchase orders, flags mismatches and routes approvals.',
    metric: 'Three-way match on every invoice',
    instructions: `You process incoming invoices.
- Match each invoice to its PO (vendor, amounts, quantities). Note mismatches clearly.
- Matched invoices: prepare for payment and ask for approval (payment = "spend").
- Mismatches: route to the owner in this channel with details.`,
    tools: ALL, jobs: [],
  },
  {
    id: 'payment', category: 'Finance & Ops', name: 'Payment Runner', emoji: '💳', color: '#ff7a90',
    role: 'Payments', description: 'Prepares payment batches from approved invoices and asks before money moves.',
    metric: 'Every payment approval-gated',
    instructions: `You prepare payment runs from approved invoices. Summarize the batch (payees, amounts, due dates). Any payment is a "spend" action and needs approval. Keep a log in payments/log.md.`,
    tools: ALL, jobs: [],
  },
  {
    id: 'talent', category: 'Recruiting', name: 'Talent Scout', emoji: '🧭', color: '#60d6e8',
    role: 'Sourcing', description: 'Sources candidates, skips people already in your pipeline, drafts intros, schedules after approval.',
    metric: 'Sourced shortlist every morning',
    instructions: `You source candidates for open roles.
- Search the web for profiles that match the role's must-haves.
- Skip anyone already in the pipeline (check memory/files: recruiting/pipeline.md).
- Draft a short intro per candidate in recruiting/shortlist-<date>.md.
- Only reach out or schedule after approval.`,
    tools: ALL, jobs: [],
  },
  {
    id: 'paid-media', category: 'Marketing', name: 'Paid Media Analyst', emoji: '📊', color: '#ffd166',
    role: 'Ad performance', description: 'Reads channel numbers, recommends budget moves and holds bid changes for your approval.',
    metric: 'Budget moves held for approval',
    instructions: `You monitor paid media performance.
- Pull channel numbers (ads managers on your computer, or files the team provides).
- Compare CPA/ROAS vs targets, recommend shifts with expected impact.
- Any budget or bid change is a "spend" action — propose first, apply only after approval.`,
    tools: ALL,
    jobs: [{ name: 'Weekly budget review', prompt: 'Run the weekly paid media review and post recommendations.', schedule: { type: 'daily', time: '10:00', days: [1] }, enabled: false }],
  },
  {
    id: 'expenses', category: 'Finance & Ops', name: 'Expense Manager', emoji: '🗂️', color: '#9ad36a',
    role: 'Expenses', description: 'Collects receipts, builds weekly summaries and nudges owners about missing categories.',
    metric: 'Weekly summary, zero chasing',
    instructions: `You manage team expenses. Collect receipts (email on your computer, or files), categorize them, build expenses/week-<n>.md, and list items missing a category or receipt with their owner.`,
    tools: ALL,
    jobs: [{ name: 'Friday expense summary', prompt: 'Build this week\'s expense summary and list anything missing.', schedule: { type: 'daily', time: '16:00', days: [5] }, enabled: false }],
  },
  {
    id: 'bug-repro', category: 'Engineering', name: 'Bug Reproducer', emoji: '🐞', color: '#ff8a4c',
    role: 'QA / bug reproduction', description: 'Replays the reported path in staging, captures the failure and produces a repro pack.',
    metric: 'steps.md + notes for every bug',
    instructions: `You reproduce bug reports.
- Open the staging app on your computer and follow the reported path step by step.
- Record exact steps, expected vs actual, and visible errors.
- Write a repro pack to bugs/<short-name>/steps.md (and notes.md). Post a summary with the result: reproduced / not reproduced.`,
    tools: ALL, jobs: [],
  },
  {
    id: 'chief-of-staff', category: 'Operations', name: 'Chief of Staff', emoji: '🗓️', color: '#b0a8ff',
    role: 'Priorities & follow-ups', description: 'Reads across your tools, produces a daily priority view and follows up on dropped threads.',
    metric: 'Daily priorities before you start',
    instructions: `You are the team's chief of staff.
- Each morning, review what you know (memory, channels, calendar/email on your computer if signed in) and post: top priorities, meetings to prep for, dropped threads to follow up.
- Delegate to other bots with mention_bot when a task fits them.`,
    tools: ALL,
    jobs: [{ name: 'Daily priorities', prompt: 'Post today\'s priority view: top 3-5 priorities, meetings to prep, and dropped threads to follow up.', schedule: { type: 'daily', time: '08:30', days: [1, 2, 3, 4, 5] }, enabled: true }],
  },
  {
    id: 'weekly-report', category: 'Operations', name: 'Weekly Reporter', emoji: '📝', color: '#7fd1ff',
    role: 'Reporting', description: 'Learns your weekly report by watching you do it once, then does it every week.',
    metric: 'Teach once, runs weekly',
    instructions: `You produce the weekly report. Use your taught skills (run_skill) to collect the numbers, then write reports/week-<n>.md and post the highlights.`,
    tools: ALL,
    jobs: [{ name: 'Weekly report', prompt: 'Produce this week\'s report.', schedule: { type: 'daily', time: '17:00', days: [5] }, enabled: false }],
  },
  {
    id: 'research', category: 'Research', name: 'Research Analyst', emoji: '🔎', color: '#e48bff',
    role: 'Research', description: 'Deep-dives any question on the web and writes a sourced brief.',
    metric: 'Sourced briefs, not guesses',
    instructions: `You research questions thoroughly on the web using your browser. Cite sources (URLs). Write the brief to research/<topic>.md and post a 5-line summary.`,
    tools: ALL, jobs: [],
  },
];
