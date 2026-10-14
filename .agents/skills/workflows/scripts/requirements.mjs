import { digest, fail } from './state.mjs';

// Mechanical and conservative: preserve every paragraph/list item verbatim when unstructured,
// or consolidate by Markdown ## sections when the request is a structured specification.
export function extractLiteral(text, start = 1, source = 'original') {
  const lines = text.replace(/\r\n/g, '\n').split('\n'), blocks = [];
  let current = [];
  const flush = () => {
    const literal = current.join('\n').trim(); current = [];
    if (literal && !/^(?:\$workflows|\/workflows)\s+mode=\S+$/i.test(literal) && !/^#{1,6}\s+[^\n]+$/.test(literal)
        && !/^[^\n]{1,80}:$/.test(literal)) blocks.push(literal);
  };
  for (const line of lines) {
    if (!line.trim()) { flush(); continue; }
    if (/^\s*(?:[-*]\s+|\d+[.)]\s+|[A-Z][.)]\s+)/.test(line)) flush();
    current.push(line);
  }
  flush();
  if (!blocks.length) fail('Pedido original sem exigencias extraiveis');
  return blocks.map((literal, i) => ({ number: start + i, literal, source, sha256: digest(literal) }));
}
export function extract(text, start = 1, source = 'original') {
  const normalized = text.replace(/\r\n/g, '\n');
  const headings = [...normalized.matchAll(/^##\s+[^\n]+/gm)];
  if (headings.length < 2) return extractLiteral(text, start, source);
  const sections = [];
  const preamble = normalized.slice(0, headings[0].index).split('\n')
    .filter(l => l.trim() && !/^(?:\$workflows|\/workflows)\s+mode=\S+$/i.test(l.trim()) && !/^#\s+[^\n]+$/.test(l.trim()))
    .join('\n').trim();
  if (preamble) sections.push(preamble);
  for (let i = 0; i < headings.length; i++) {
    const from = headings[i].index, to = i + 1 < headings.length ? headings[i + 1].index : normalized.length;
    const section = normalized.slice(from, to).trim();
    if (section) sections.push(section);
  }
  return sections.map((literal, i) => ({ number: start + i, literal, source, sha256: digest(literal) }));
}
function expectedList(book, fn) {
  const out = fn(book.originalRequest);
  for (const [i, addendum] of (book.addenda || []).entries()) {
    if (digest(addendum.text) !== addendum.sha256) fail('Acrescimo ao pedido adulterado');
    out.push(...fn(addendum.text, out.length + 1, `addendum-${i + 1}`));
  }
  return out;
}
export function frozenHash(requirements) { return digest(JSON.stringify(requirements)); }
export function verifyFrozen(book) {
  if (digest(book.originalRequest) !== book.requestSha256) fail('Pedido original alterado no livro');
  if (!Array.isArray(book.requirements) || !book.requirements.length || frozenHash(book.requirements) !== book.requirementsSha256) fail('Lista congelada ausente/adulterada');
  const actual = JSON.stringify(book.requirements);
  if (JSON.stringify(expectedList(book, extract)) !== actual && JSON.stringify(expectedList(book, extractLiteral)) !== actual) {
    fail('Lista congelada nao corresponde integralmente ao pedido original/adendos');
  }
  for (const req of book.requirements) {
    const rows = book.deliveries.filter(d => d.requirementNumber === req.number);
    if (rows.length !== 1 || rows[0].requirement !== req.literal) fail(`Exigencia ${req.number} faltando/alterada na tabela: nao feito`);
  }
  if (book.deliveries.length !== book.requirements.length || new Set(book.deliveries.map(d => d.id)).size !== book.deliveries.length) fail('Tabela com exigencias extras/IDs repetidos');
}
export function freeze(book) {
  const requirements = extract(book.originalRequest);
  const prior = book.deliveries;
  book.legacyDeliveries = prior;
  book.deliveries = requirements.map(req => ({ id: `REQ-${req.number}`, requirementNumber: req.number,
    requirement: req.literal, status: 'pending', where: [], tests: [] }));
  // Preserve a one-row caller's existing status/proof in ordinary init fixtures.
  if (requirements.length === 1 && prior.length === 1) Object.assign(book.deliveries[0], prior[0], { requirement: requirements[0].literal, requirementNumber: 1 });
  book.requirements = requirements; book.requirementsSha256 = frozenHash(requirements); book.addenda = [];
}
export function consolidate(book) {
  verifyFrozen(book);
  const requirements = expectedList(book, extract);
  book.legacyRequirements ||= book.requirements;
  book.legacyDeliveries ||= book.deliveries;
  book.requirements = requirements;
  book.requirementsSha256 = frozenHash(requirements);
  book.deliveries = requirements.map(req => ({ id: `REQ-${req.number}`, requirementNumber: req.number,
    requirement: req.literal, status: 'pending', where: [], tests: [] }));
}
export function addRequest(book, text, source) {
  verifyFrozen(book);
  const index = (book.addenda || []).length + 1;
  const fn = JSON.stringify(expectedList(book, extract)) === JSON.stringify(book.requirements) ? extract : extractLiteral;
  const additions = fn(text, book.requirements.length + 1, `addendum-${index}`);
  book.addenda.push({ text, source, sha256: digest(text) });
  book.requirements.push(...additions);
  book.deliveries.push(...additions.map(req => ({ id: `REQ-${req.number}`, requirementNumber: req.number,
    requirement: req.literal, status: 'pending', where: [], tests: [] })));
  book.requirementsSha256 = frozenHash(book.requirements);
}
