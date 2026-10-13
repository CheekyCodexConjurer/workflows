import { digest, fail } from './state.mjs';

// Mechanical and conservative: preserve every paragraph/list item verbatim.
// Context that looks like a demand is never silently dropped by a model summary.
export function extract(text, start = 1, source = 'original') {
  const lines = text.replace(/\r\n/g, '\n').split('\n'), blocks = [];
  let current = [];
  const flush = () => {
    const literal = current.join('\n').trim(); current = [];
    if (literal && !/^\$workflows mode=\S+$/.test(literal) && !/^#{1,6}\s+[^\n]+$/.test(literal)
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
export function frozenHash(requirements) { return digest(JSON.stringify(requirements)); }
export function verifyFrozen(book) {
  if (digest(book.originalRequest) !== book.requestSha256) fail('Pedido original alterado no livro');
  if (!Array.isArray(book.requirements) || !book.requirements.length || frozenHash(book.requirements) !== book.requirementsSha256) fail('Lista congelada ausente/adulterada');
  const expected = extract(book.originalRequest);
  for (const [i, addendum] of (book.addenda || []).entries()) {
    if (digest(addendum.text) !== addendum.sha256) fail('Acrescimo ao pedido adulterado');
    expected.push(...extract(addendum.text, expected.length + 1, `addendum-${i + 1}`));
  }
  if (JSON.stringify(expected) !== JSON.stringify(book.requirements)) fail('Lista congelada nao corresponde integralmente ao pedido original/adendos');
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
export function addRequest(book, text, source) {
  verifyFrozen(book);
  const index = (book.addenda || []).length + 1;
  const additions = extract(text, book.requirements.length + 1, `addendum-${index}`);
  book.addenda.push({ text, source, sha256: digest(text) });
  book.requirements.push(...additions);
  book.deliveries.push(...additions.map(req => ({ id: `REQ-${req.number}`, requirementNumber: req.number,
    requirement: req.literal, status: 'pending', where: [], tests: [] })));
  book.requirementsSha256 = frozenHash(book.requirements);
}
