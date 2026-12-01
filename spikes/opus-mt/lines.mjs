// Lines for the spike. English: real utterances (6-30 words) from the libri-call reference of the eval set (.eval/data/libri-call: read LibriSpeech sentences, AMI's server answered 503 on 2026-12-01;
// built by node eval/prepare.js; not committed). Portuguese: the written lines of eval/naming-transcripts.json (real-looking
// but invented dialogue) plus a few hand-written meeting lines marked as such; no real PT-PT meeting transcript exists in the repo yet (issue #82).
import fs from 'node:fs';
import path from 'node:path';

export function englishLines(n = 40, dataDir = process.env.EVAL_DIR || path.resolve('../../.eval/data/libri-call')) {
  const ref = JSON.parse(fs.readFileSync(path.join(dataDir, 'ref.json'), 'utf8')).words;
  const out = [];
  let cur = null;
  for (const w of ref) {
    if (cur && cur.speaker === w.speaker && w.start - cur.end < 0.01) { cur.words.push(w.word); cur.end = w.end; } else { if (cur) out.push(cur); cur = { speaker: w.speaker, words: [w.word], end: w.end }; }
  }
  const sentences = out.map((u) => u.words.join(' ')).filter((s) => { const k = s.split(' ').length; return k >= 6 && k <= 30; });
  const step = Math.max(1, Math.floor(sentences.length / n));
  const sentenceCase = (x) => { const l = x.toLowerCase().replace(/\bi\b/g, 'I'); return l[0].toUpperCase() + l.slice(1) + '.'; }; // the reference is upper case, a recognizer's lines are not
  return sentences.map(sentenceCase).filter((_, i) => i % step === 0).slice(0, n);
}

export function portugueseLines(root = path.resolve('../../')) {
  const fx = JSON.parse(fs.readFileSync(path.join(root, 'eval/naming-transcripts.json'), 'utf8')).fixtures;
  const fromFixtures = fx.filter((f) => /-pt$/.test(f.name || f.id || '')).flatMap((f) => f.lines.map((l) => l.text)).filter((s) => s.split(' ').length >= 5);
  const handWritten = [
    'Podemos fechar o orçamento até sexta-feira, se o fornecedor confirmar o preço hoje.',
    'Eu tenho dúvidas sobre o prazo, porque a equipa de dados ainda não validou a migração.',
    'O cliente pediu uma reunião extra para rever o contrato antes de assinarmos.',
    'Se o teste falhar outra vez, vamos reverter a versão e avisar toda a gente no canal.',
    'Fica combinado: eu envio a ata hoje à tarde e tu marcas a próxima sessão com o Rui.',
    'Não percebi bem o gráfico, podes explicar de onde vêm estes números do segundo trimestre?',
    'Ontem estive a falar com a Marta e ela acha que devíamos contratar mais dois programadores.',
    'A Undertalk grava a chamada no portátil e nada sai da máquina sem a minha autorização.',
    'Precisamos de decidir se usamos o Parakeet ou outro modelo para as reuniões em português.',
    'Isso depende do que o departamento jurídico disser sobre o prazo de retenção dos dados.',
  ];
  return [...fromFixtures, ...handWritten];
}
