import {
  catalog,
  excerptChars,
  excerptLines,
  inquiryPrompt,
  maxExcerpts,
  rounds,
  type InquiryAnswer,
  type InquiryRequest,
} from '../../shared/inquiry.js';
import type { Session } from '../session.js';
import { completion, parseAnswer, validateRequest } from './provider.js';
import { pinRevision } from './snapshot.js';
import { validate } from '../validation.js';

export async function inquire(
  session: Session,
  req: InquiryRequest,
  signal: AbortSignal,
  checkRevision = pinRevision(session),
): Promise<InquiryAnswer> {
  if (
    !req ||
    req.workspace !== session.project.id ||
    !req.connection ||
    !Array.isArray(req.excerpts) ||
    !req.excerpts.length ||
    req.excerpts.length > maxExcerpts
  )
    throw new Error('Select 1–8 excerpts from the active workspace.');
  const { connection, question, excerpts } = req;
  const paths = new Set<string>();
  for (const item of excerpts) {
    if (
      typeof item?.text !== 'string' ||
      !item.text.trim() ||
      item.text.length > excerptChars ||
      item.text.includes('\r') ||
      paths.has(item.path)
    )
      throw new Error('Invalid or duplicate evidence.');
    paths.add(item.path);
    const count = item.text.split('\n').length;
    if (count > excerptLines) throw new Error('Too many source lines.');
    validate({ type: 'source', path: item.path, start: item.start, count });
  }
  const url = validateRequest({
    provider: connection.provider,
    endpoint: connection.endpoint,
    model: connection.model,
    key: connection.key,
    workspace: req.workspace,
    path: excerpts[0].path,
    start: 1,
    prompt: question,
    excerpt: '',
    evidence: '{}',
  });
  const files = catalog(excerpts);
  const check = async () => {
    for (const { path, start, end, index } of files) {
      signal.throwIfAborted();
      const rows = (await session.query({ type: 'source', path, start, count: end - start + 1 })) as string[];
      if (rows.join('\n') !== excerpts[index].text)
        throw new Error('Evidence changed. Refresh and restart the investigation.');
    }
    signal.throwIfAborted();
    checkRevision();
  };
  const visited = new Set<number>();
  const steps: number[][] = [];
  let next = [0];
  for (let step = 1; step <= rounds; step++) {
    await check();
    steps.push(next);
    for (const i of next) visited.add(i);
    const lastRound = step === rounds || visited.size === files.length;
    // Build the entire payload from validated fields. Model output can only
    // select indices from this catalog, never a new query, URL or disk path.
    const body = {
      question,
      catalog: files,
      lastRound,
      excerpts: [...visited].map((i) => ({ index: i, text: excerpts[i].text })),
    };
    const raw = await completion(
      url,
      connection,
      [
        { role: 'system', content: inquiryPrompt },
        { role: 'user', content: JSON.stringify(body) },
      ],
      signal,
      async () => {
        await session.checkGeneration?.();
        checkRevision();
      },
    );
    signal.throwIfAborted();
    checkRevision();
    if (raw.length > 64000) throw new Error('The model reply was too large.');
    let request: unknown;
    try {
      request = JSON.parse(
        raw
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, ''),
      )?.read;
    } catch {
      /* plain prose is a final answer */
    }
    if (request !== undefined) {
      if (
        !Array.isArray(request) ||
        !request.length ||
        request.length > 2 ||
        request.some((i) => !Number.isInteger(i) || i < 0 || i >= files.length || visited.has(i)) ||
        new Set(request).size !== request.length
      )
        throw new Error('The model requested repeated or unapproved evidence. Investigation stopped.');
      if (lastRound) break;
      next = request;
      continue;
    }
    const result = parseAnswer(raw);
    await check();
    return {
      rounds: steps,
      limited: false,
      answer: result.answer,
      verification: result.verification ?? [],
      findings: result.findings.filter((f) =>
        files.some(
          ({ index, path, start, end }) =>
            visited.has(index) && path === f.path && f.line >= start && f.line <= end,
        ),
      ),
    };
  }
  return {
    answer:
      'The model requested more evidence at the round limit. Review the local findings or narrow the question.',
    rounds: steps,
    verification: [],
    findings: [],
    limited: true,
  };
}
