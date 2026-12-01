'use strict';
// Throwaway spike for ADR 0010 (#79): time and eyeball candidate GGUF models behind llama-server.
// usage: node spikes/text-model-bench.js <llama-server> <model.gguf> [ctx=16384] [threads]
// Writes the model's answers to stdout as markdown, plus a JSON line of numbers. Nothing here ships.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const [bin, model, ctxArg, threadsArg] = process.argv.slice(2);
const ctx = Number(ctxArg || 16384), port = 18080 + Math.floor(Math.random() * 500);

const EN = `Ana: Okay, let's start. Main point today is the Lisbon launch. Rui, where are we with the pricing page?
Rui: Pricing page is done in staging. I still need legal to approve the refund wording, I'll send it to Marta today.
Marta: Fine, I can review it by Thursday. One concern: the annual plan discount. Sales promised 20 percent but the page says 15.
Ana: Let's go with 20 percent for the first three months only. Decision made, Rui please update the page.
Rui: Will do, by Friday.
Ana: Next, the onboarding emails. Joao, status?
Joao: Three of five are written. The Portuguese versions need a native review. I think Marta's team could do that.
Marta: We can, but not before the 14th.
Ana: Then the launch email goes out on the 15th, not the 12th. Joao, move the date and tell support.
Joao: Sure. Also, support asked for a glossary of terms like "workspace" and "seat".
Ana: Good idea, Joao writes the glossary draft next week.
Ana: Last topic, budget. We spent 12 thousand on ads and have a cap of 15. Nobody pauses the campaign, but Rui should check numbers every Monday.
Rui: Agreed. Anything else? No. Thanks everyone.`;
const PT = `Ana: Vamos começar. O ponto principal é o lançamento em Lisboa. Rui, como está a página de preços?
Rui: A página está pronta em staging. Falta o jurídico aprovar o texto do reembolso, envio hoje à Marta.
Marta: Consigo rever até quinta-feira. Uma preocupação: o desconto do plano anual. Vendas prometeu 20 por cento mas a página diz 15.
Ana: Ficamos com 20 por cento só nos primeiros três meses. Decisão tomada, Rui atualiza a página.
Rui: Faço até sexta.
Ana: Seguinte, os emails de onboarding. João, ponto de situação?
João: Três de cinco estão escritos. As versões em português precisam de revisão por um nativo. A equipa da Marta pode fazer isso.
Marta: Podemos, mas só depois do dia 14.
Ana: Então o email de lançamento sai a dia 15 e não a 12. João, muda a data e avisa o suporte.
João: Combinado. O suporte também pediu um glossário com termos como "workspace" e "seat".
Ana: Boa ideia, o João escreve o rascunho do glossário na próxima semana.
Ana: Último tema, orçamento. Gastámos 12 mil em anúncios e o limite é 15. Ninguém pausa a campanha, mas o Rui verifica os números todas as segundas.`;

const SYSTEM = 'You write meeting notes. Reply in the language of the transcript. Use Markdown with these sections: ## Summary (3-5 sentences), ## Decisions (each with a short quote from the transcript as proof), ## Action items (owner — task — due date if said), ## Topics (bullets), ## Terms (term: one-line meaning). Never invent facts.';
const ask = (t) => [{ role: 'system', content: SYSTEM }, { role: 'user', content: `Transcript:\n${t}` }];
// ~30 minutes: the same meeting stretched with filler turns until it is about 4,500 words
const filler = 'Rui: Right, and on that point I would add that we should double check the numbers once more before we commit, because last time the estimate was off and nobody noticed until the review. Ana: Agreed, let us keep that in mind and come back to it.';
const LONG = (() => { let t = EN; while (t.split(/\s+/).length < 4500) t += '\n' + filler + ' ' + EN.split('\n')[Math.floor(Math.random() * 13)]; return t; })();

async function chat(messages, max = 700) {
  const t0 = Date.now();
  const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages, max_tokens: max, temperature: 0.2, chat_template_kwargs: { enable_thinking: false } }) });
  const j = await r.json();
  return { text: j.choices?.[0]?.message?.content || JSON.stringify(j).slice(0, 300), ms: Date.now() - t0, usage: j.usage, timings: j.timings };
}

(async () => {
  const args = ['-m', model, '-c', String(ctx), '--port', String(port), '--host', '127.0.0.1', '--no-webui', '-np', '1'];
  if (threadsArg) args.push('-t', threadsArg);
  const srv = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, LD_LIBRARY_PATH: require('node:path').dirname(bin) } });
  let log = ''; srv.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 120; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  const out = { model: require('node:path').basename(model), ctx, threads: threadsArg || 'auto' };
  const en = await chat(ask(EN)), pt = await chat(ask(PT)), long = await chat(ask(LONG), 500);
  out.en = { sec: en.ms / 1000, genTps: en.timings?.predicted_per_second }; out.pt = { sec: pt.ms / 1000, genTps: pt.timings?.predicted_per_second };
  out.long = { promptTokens: long.usage?.prompt_tokens, sec: long.ms / 1000, promptTps: long.timings?.prompt_per_second, genTps: long.timings?.predicted_per_second };
  const pid = srv.pid; try { out.rssMB = Math.round(Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024); } catch {}
  srv.kill();
  console.log(`## ${out.model}\n\n### EN\n${en.text}\n\n### PT\n${pt.text}\n\n### LONG (first 600 chars)\n${long.text.slice(0, 600)}\n`);
  console.log('RESULT ' + JSON.stringify(out));
})();
