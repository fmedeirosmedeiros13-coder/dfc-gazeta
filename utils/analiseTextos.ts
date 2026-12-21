// ─── Textos da "Análise do Período" (Demonstrativo Executivo) ────────────────
// Quatro redações diferentes sobre os MESMOS números, seguindo os modelos da
// Tesouraria (Resumo Gerencial da gestora e "Principais Recebimentos e
// Pagamentos"). São geradas por regras a partir dos dados do sistema — não há
// modelo de IA externo. Todo texto deve ser revisado antes de circular.

export interface DadosAnalise {
  inicio: string; fim: string;                 // dd/mm/aaaa
  saldoInicial: number; entradas: number; saidasTotal: number; saidasOp: number; capex: number; lucros: number;
  resgPor: Record<string, number>; aplPor: Record<string, number>;
  resgPorDia: Record<string, number>; aplPorDia: Record<string, number>;   // dd/mm
  appIni: number;
  mutuos: { de: string; para: string; valor: number; dias: string[] } | null;   // nomes completos
  mutuosDet?: { de: string; para: string; valor: number; dia: string }[];   // mútuos LANÇADOS (origem → destino, nomes completos, dia dd/mm)
  zeradas: string[];
  recPorDia: Record<string, number>;
  recParticular: number; recGovF: number; recGovE: number; recGovM: number;
  topClientesParticular: string[];
  recPorSegmento: { tv: number; agDigital: number; radios: number };
  pagPorCategoria: Record<string, number>;     // Folha, Administrativas, Operativas, Impostos…
  rubricas: [string, number][];                // 5 maiores rubricas (Folha, INSS, FIBRA…)
  diaFolha?: string; diaImpostos?: string;
  topFornecedoresNF: string[];
  siglas: Record<string, string>;              // id → sigla (VÍDEO, TVN…)
  top10Particular?: number;                    // soma dos 10 maiores clientes da carteira Particular
  diaFornecedores?: string;                    // dia (dd/mm) com mais pagamentos a fornecedores
  appBTG?: number;                             // parte da posição aplicada em Fundo BTG (resto = CDB Banestes)
  nomes?: Record<string, string>;              // id → nome completo da empresa
  necessidade?: { inicio: string; total: number; falta: number; porEmpresa: [string, number][] } | null;   // resgate ainda não lançado (FC Diário)
}

const mil = (v: number) => `R$ ${Math.round(Math.abs(v) / 1000).toLocaleString('pt-BR')} mil`;
const milS = (v: number) => `${v < 0 ? '-' : ''}${mil(v)}`;
const reais = (v: number) => `${v < 0 ? '-' : ''}R$ ${Math.round(Math.abs(v)).toLocaleString('pt-BR')}`;
/** "R$ 2 milhões e 523 mil" / "R$ 274 mil" (modelo Análise). */
const extensoMil = (v: number) => {
  const a = Math.round(Math.abs(v) / 1000);          // em mil
  const mi = Math.floor(a / 1000), k = a % 1000;
  if (!mi) return `R$ ${k.toLocaleString('pt-BR')} mil`;
  return `R$ ${mi.toLocaleString('pt-BR')} ${mi === 1 ? 'milhão' : 'milhões'}${k ? ` e ${k} mil` : ''}`;
};
const pctN = (v: number, t: number) => (t ? (v / t) * 100 : 0);
const pct = (v: number, t: number, casas = 0) => `${pctN(v, t).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })}%`;
const lista = (xs: string[]) => xs.length <= 1 ? (xs[0] || '') : `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`;
const dm = (d: string) => d.slice(0, 5);
const dma = (d: string) => `${d.slice(0, 6)}${d.slice(8, 10)}`;   // dd/mm/aa
const ordDias = (o: Record<string, number>) => Object.entries(o).filter(([, v]) => v > 0).sort((a, b) => (a[0].slice(3) + a[0].slice(0, 2)).localeCompare(b[0].slice(3) + b[0].slice(0, 2)));

/** Valor por extenso (inteiro, em reais). Ex.: 1.460.000 → "um milhão, quatrocentos e sessenta mil reais". */
export function porExtenso(valor: number): string {
  const n = Math.round(Math.abs(valor));
  if (n === 0) return 'zero real';
  const u = ['', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
  const d = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
  const c = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];
  const ate999 = (x: number): string => {
    if (x === 100) return 'cem';
    const p: string[] = [];
    if (x >= 100) { p.push(c[Math.floor(x / 100)]); x %= 100; }
    if (x >= 20) { p.push(d[Math.floor(x / 10)]); x %= 10; }
    if (x > 0) p.push(u[x]);
    return p.join(' e ');
  };
  const grupos: [number, string, string][] = [[1e9, 'bilhão', 'bilhões'], [1e6, 'milhão', 'milhões'], [1e3, 'mil', 'mil'], [1, '', '']];
  const partes: string[] = []; let resto = n;
  for (const [div, sing, plur] of grupos) {
    const q = Math.floor(resto / div); resto %= div;
    if (!q) continue;
    if (div === 1e3 && q === 1) partes.push('mil');
    else partes.push(div === 1 ? ate999(q) : `${ate999(q)} ${q === 1 ? sing : plur}`);
  }
  let txt = partes.length > 1 ? partes.slice(0, -1).join(', ') + (resto < 100 || n % 1000 === 0 || n % 100 === 0 ? ' e ' : ', ') + partes[partes.length - 1] : partes[0];
  if (/(milhão|milhões|bilhão|bilhões)$/.test(txt)) txt += ' de';
  return `${txt} ${n === 1 ? 'real' : 'reais'}`;
}

export function gerarAnalise(variante: number, x: DadosAnalise): string {
  const resultadoOp = x.entradas - x.saidasOp;
  const variacao = resultadoOp - x.capex - x.lucros;
  const totResg = Object.values(x.resgPor).reduce((a, b) => a + b, 0);
  const totApl = Object.values(x.aplPor).reduce((a, b) => a + b, 0);
  const nec = x.necessidade && x.necessidade.total > 0.5 ? x.necessidade : null;
  // A necessidade de resgate é só ALERTA (fraseNec): não entra nos saldos —
  // só o resgate efetivamente lançado no FC Diário (totResg) conta.
  const appFim = x.appIni + totApl - totResg;
  const caixaFim = x.saldoInicial + x.entradas - x.saidasTotal + totResg - totApl;
  const dispon = caixaFim + appFim;
  const sg = (id: string) => x.siglas[id] || id;
  const det = (m: Record<string, number>) => Object.entries(m).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([c, v]) => `${sg(c)}: ${mil(v)}`).join(' | ');
  const gov = x.recGovF + x.recGovE + x.recGovM;
  const totRec = x.recParticular + gov || x.entradas;
  const [diaTop, vTop] = Object.entries(x.recPorDia).sort((a, b) => b[1] - a[1])[0] || ['', 0];
  const cats = Object.entries(x.pagPorCategoria).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const encargos = ['Folha', '13º Salário', 'INSS', 'FGTS', 'IR/PIS'];
  const enc = x.rubricas.filter(([g]) => encargos.includes(g)), op = x.rubricas.filter(([g]) => !encargos.includes(g));
  const somaRub = x.rubricas.reduce((a, [, v]) => a + v, 0), somaEnc = enc.reduce((a, [, v]) => a + v, 0);
  const extrasInv = [x.capex > 0 ? `${mil(x.capex)} de CAPEX` : '', x.lucros > 0 ? `${mil(x.lucros)} de distribuição de lucros` : ''].filter(Boolean);

  // frases reaproveitadas
  const fraseResgates = (cheio: boolean) => ordDias(x.resgPorDia).map(([d, v]) => cheio
      ? `resgatar no dia ${dm(d)} o montante de ${reais(v)} (${porExtenso(v)})` : `resgatar ${mil(v)} em ${dm(d)}`);
  const fraseAplic = (cheio: boolean) => ordDias(x.aplPorDia).map(([d, v]) => cheio
      ? `aplicar no dia ${dm(d)} o valor de ${reais(v)} (${porExtenso(v)})` : `aplicar ${mil(v)} em ${dm(d)}`);
  const fraseMutuo = (estilo: 'gestora' | 'curto') => !x.mutuos ? '' : estilo === 'gestora'
      ? `Previsto repasse de mútuo de ${mil(x.mutuos.valor)} da ${x.mutuos.de} para a ${x.mutuos.para}${x.mutuos.dias.length ? ` em ${lista(x.mutuos.dias)}` : ''}. Efeito neutro no caixa consolidado do grupo, mas reduz a disponibilidade da ${x.mutuos.de} e reforça o caixa da ${x.mutuos.para}.`
      : `Também está previsto mútuo de ${reais(x.mutuos.valor)} da ${x.mutuos.de} para a ${x.mutuos.para}${x.mutuos.dias.length ? ` (${lista(x.mutuos.dias)})` : ''}.`;
  const fraseNec = !nec ? '' : `Necessidade total de resgate prevista para a semana: ${mil(nec.total)}, a partir de ${dm(nec.inicio)} (${nec.porEmpresa.map(([n, v]) => `${n} ${mil(v)}`).join(' · ')}). ${nec.falta > 0.5 ? `A aplicação não cobre tudo — falta aporte/mútuo de ${mil(nec.falta)}.` : 'Há saldo em aplicação suficiente.'}`;
  const fraseZeradas = x.zeradas.length ? `Com os resgates previstos, a aplicação da ${lista(x.zeradas)} ficará ZERADA.` : '';
  const govDet = () => {
    const p: string[] = [];
    // só níveis que arredondam para 1% ou mais (evita "0% Gov. Federal")
    if (pctN(x.recGovF, totRec) >= 0.5) p.push(`${pct(x.recGovF, totRec)} Gov. Federal`);
    if (pctN(x.recGovE, totRec) >= 0.5) p.push(`${pct(x.recGovE, totRec)} Gov. Estadual`);
    if (pctN(x.recGovM, totRec) >= 0.5) p.push(`${pct(x.recGovM, totRec)} Gov. Municipal`);
    return p;
  };
  const segmentos = () => {
    const s = x.recPorSegmento, t = s.tv + s.agDigital + s.radios || totRec;
    return `A Televisão contempla ${pct(s.tv, t)} desta previsão, AG Digital ${pct(s.agDigital, t)} e Rádios ${pct(s.radios, t)}.`;
  };
  const debitos = [x.diaFolha ? `Folha de pagamento (dia ${x.diaFolha})` : '', x.diaImpostos ? `Impostos (dia ${x.diaImpostos})` : ''].filter(Boolean);

  const out: string[] = [];
  const v = ((variante - 1) % 5 + 5) % 5 + 1;

  if (v === 1) {
    // ── Modelo da gestora (Resumo Gerencial) ──
    out.push('CAIXA OPERACIONAL E TOTAL DE DISPONIBILIDADES');
    out.push(`Resumo Gerencial: ${resultadoOp >= 0 ? 'Superávit' : 'Déficit'} operacional de ${mil(resultadoOp)} (entradas de ${mil(x.entradas)} vs. saídas de ${mil(x.saidasOp)}). ${extrasInv.length ? `Somando ${lista(extrasInv)}, a` : 'A'} variação líquida de caixa é de ${milS(variacao)}, ${variacao < 0 ? `absorvida pelo saldo inicial em conta corrente${totResg > 0 ? ' e resgates' : ''}` : 'reforçando o saldo em conta corrente'}.`);
    if (x.appIni > 0 || totResg || totApl) {
      const movs = [totResg ? `resgates de ${mil(totResg)} (${det(x.resgPor)})` : '', totApl ? `aplicações de ${mil(totApl)} (${det(x.aplPor)})` : ''].filter(Boolean);
      out.push(`Saldo em Aplicações: Posição inicial de ${mil(x.appIni)}.${movs.length ? ` Com ${lista(movs)}, o saldo final aplicado encerra em ${mil(appFim)}` : ' Sem aplicações ou resgates previstos, o saldo aplicado se mantém'} — totalizando ${mil(dispon)} em disponibilidades consolidadas.`);
    }
    if (x.entradas > 0 && diaTop) out.push(pctN(vTop, x.entradas) >= 40
      ? `Entradas (${mil(x.entradas)}): Forte concentração no dia ${dm(diaTop)} (${mil(vTop)} | ${pct(vTop, x.entradas, 1)} do total), garantindo liquidez imediata; os demais dias somam ${mil(x.entradas - vTop)} (${pct(x.entradas - vTop, x.entradas, 1)}).`
      : `Entradas (${mil(x.entradas)}): Distribuídas ao longo do período; o maior dia é ${dm(diaTop)} (${mil(vTop)} | ${pct(vTop, x.entradas, 1)} do total).`);
    if (x.rubricas.length) {
      const l = [`Saídas (${mil(x.saidasOp)}): ${pct(somaRub, x.saidasOp, 1)} concentrados em ${x.rubricas.length} rubricas principais:`];
      if (enc.length) l.push(`• Folha e Encargos (${pct(somaEnc, x.saidasOp, 1)}): ${lista(enc.map(([g, val]) => `${g} (${mil(val)})`))}.`);
      const opI = op.map(([g, val]) => `${g} (${mil(val)} | ${pct(val, x.saidasOp, 1)})`);
      const demais = x.saidasOp - somaRub; if (demais > 0.5) opI.push(`demais pagamentos (${mil(demais)} | ${pct(demais, x.saidasOp, 1)})`);
      if (opI.length) l.push(`• Operacional e Outros (${pct(x.saidasOp - somaEnc, x.saidasOp, 1)}): ${lista(opI)}.`);
      out.push(l.join('\n'));
    }
    const dest = [fraseNec, fraseMutuo('gestora'), fraseZeradas].filter(Boolean);
    if (dest.length) out.push(`⚠ ATENÇÃO / DESTAQUE: ${dest.join(' ')}`);
  } else if (v === 2) {
    // ── Modelo "Principais Recebimentos e Pagamentos" (redação revisada pela Tesouraria, dez/2026) ──
    out.push('ANÁLISE GERAL — PRINCIPAIS RECEBIMENTOS E PAGAMENTOS');
    const semMov = x.saldoInicial + x.entradas - x.saidasTotal;          // caixa final SEM resgates/aplicações
    const resgDias = ordDias(x.resgPorDia), aplDias = ordDias(x.aplPorDia);
    const porDiaTxt = (ds: [string, number][], tot: number) =>
      `${lista(ds.map(([d, val]) => `${reais(val)} (${dm(d)})`))}${ds.length > 1 ? `, totalizando ${reais(tot)}` : ''}`;
    const movs = [resgDias.length ? `${resgDias.length > 1 ? 'resgates' : 'resgate'} de ${porDiaTxt(resgDias, totResg)}` : '',
                  aplDias.length ? `${aplDias.length > 1 ? 'aplicações' : 'aplicação'} de ${porDiaTxt(aplDias, totApl)}` : ''].filter(Boolean);
    let caixa = `Saldo nas Contas-Correntes: Saldo Inicial de ${reais(x.saldoInicial)}, com previsão de ${reais(x.entradas)} em recebimentos e ${reais(x.saidasTotal)} em pagamentos`;
    if (semMov < -0.5 && totResg > 0) {
      caixa += ` — sem movimentar as aplicações, o caixa fecharia negativo em ${reais(Math.abs(semMov))}. Para cobrir o fluxo e fechar em ${reais(caixaFim)}, estão previstos ${lista(movs)}.`;
    } else if (semMov < -0.5) {
      caixa += `, o que levaria o caixa a fechar negativo em ${reais(Math.abs(semMov))}${movs.length ? ` (já considerando ${lista(movs)})` : ''}.`;
    } else {
      caixa += `, fechando em ${reais(caixaFim)}${movs.length ? `, já considerando ${lista(movs)}` : ''}.`;
    }
    const det = (x.mutuosDet || []).filter(m => m.valor > 0.5);
    if (det.length) {
      const totM = det.reduce((a, m) => a + m.valor, 0);
      caixa += ` Também ${det.length > 1 ? 'estão previstos mútuos' : 'está previsto mútuo'} entre as empresas${det.length > 1 ? `, totalizando ${reais(totM)}` : ''}: ${lista(det.map(m => `${reais(m.valor)} da ${m.de} para a ${m.para} (${m.dia})`))} — efeito neutro no caixa consolidado.`;
    } else if (x.mutuos) {
      caixa += ` Também está previsto mútuo de ${reais(x.mutuos.valor)} da ${x.mutuos.de} para a ${x.mutuos.para}${x.mutuos.dias.length ? ` (${lista(x.mutuos.dias)})` : ''} — efeito neutro no caixa consolidado.`;
    }
    if (fraseNec) caixa += ` ⚠ ${fraseNec}`;
    if (fraseZeradas) caixa += ` ${fraseZeradas}`;
    out.push(caixa);

    const r = [`Recebimentos:`, `• Total de ${reais(x.entradas)} de ${dma(x.inicio)} a ${dma(x.fim)};`];
    if (totRec) {
      const govN: string[] = [];
      if (pctN(x.recGovF, totRec) >= 0.5) govN.push(`${pct(x.recGovF, totRec)} Federal`);
      if (pctN(x.recGovE, totRec) >= 0.5) govN.push(`${pct(x.recGovE, totRec)} Estadual`);
      if (pctN(x.recGovM, totRec) >= 0.5) govN.push(`${pct(x.recGovM, totRec)} Municipal`);
      r.push(`• ${pct(x.recParticular, totRec)} Particular${x.topClientesParticular.length ? ` (${lista(x.topClientesParticular.slice(0, 3))})` : ''}${gov ? ` e ${pct(gov, totRec)} Governo${govN.length ? ` (${govN.join(', ')})` : ''}` : ''};`);
    }
    { const sgm = x.recPorSegmento, t = sgm.tv + sgm.agDigital + sgm.radios || totRec;
      r.push(`• ${pct(sgm.tv, t)} Televisão, ${pct(sgm.agDigital, t)} AG Digital e ${pct(sgm.radios, t)} Rádios.`); }
    out.push(r.join('\n'));

    const p = [`Pagamentos:`, `• Desembolso estimado de ${reais(x.saidasTotal)};`];
    // Grupos nomeados (os 4 maiores, do maior para o menor); "Outros" NÃO aparece (pedido da gestora) — entra nos demais grupos.
    const nomeados = cats.filter(([c]) => c !== 'Outros').slice(0, 4);
    if (nomeados.length) {
      const resto = x.saidasTotal - nomeados.reduce((a, [, val]) => a + val, 0);
      const itens = nomeados.map(([c, val]) => `${pct(val, x.saidasTotal)} ${c}`);
      if (pctN(resto, x.saidasTotal) >= 0.5) itens.push(`${pct(resto, x.saidasTotal)} demais grupos`);
      p.push(`• ${lista(itens)};`);
    }
    // (Linha "Inclui Folha de pagamento… e Impostos…" retirada a pedido da Tesouraria, 21/12/2026.)
    if (x.topFornecedoresNF.length) p.push(`• Principais NFs: ${lista(x.topFornecedoresNF.slice(0, 4))}.`);
    p[p.length - 1] = p[p.length - 1].replace(/;$/, '.');
    out.push(p.join('\n'));
  } else if (v === 3) {
    // ── Gestora, redação alternativa (visão executiva) ──
    out.push('POSIÇÃO DE CAIXA E DISPONIBILIDADES DO PERÍODO');
    out.push(`Visão Geral: O período parte de ${mil(x.saldoInicial)} em conta corrente e deve encerrar em ${mil(caixaFim)}. As entradas previstas (${mil(x.entradas)}) ${resultadoOp >= 0 ? 'superam' : 'não cobrem'} as saídas operacionais (${mil(x.saidasOp)}), gerando ${resultadoOp >= 0 ? 'superávit' : 'déficit'} operacional de ${mil(resultadoOp)}${extrasInv.length ? `; com ${lista(extrasInv)}, o caixa varia ${milS(variacao)}` : ''}.`);
    if (x.appIni > 0 || totResg || totApl) out.push(`Aplicações: O saldo aplicado passa de ${mil(x.appIni)} para ${mil(appFim)}${totResg ? `, com ${mil(totResg)} resgatados (${det(x.resgPor)})` : ''}${totApl ? `${totResg ? ' e' : ', com'} ${mil(totApl)} aplicados (${det(x.aplPor)})` : ''}${!totResg && !totApl ? ', sem movimentação prevista' : ''}. As disponibilidades consolidadas somam ${mil(dispon)}.`);
    if (x.entradas > 0 && diaTop) out.push(`Recebimentos: O pico de entradas ocorre em ${dm(diaTop)}, com ${mil(vTop)} (${pct(vTop, x.entradas)} da semana)${x.topClientesParticular.length ? `; os maiores clientes são ${lista(x.topClientesParticular.slice(0, 3))}` : ''}${gov ? `, e o Governo responde por ${pct(gov, totRec)} do previsto` : ''}.`);
    if (x.rubricas.length) out.push(`Desembolsos: ${enc.length ? `Folha e encargos respondem por ${pct(somaEnc, x.saidasOp)} das saídas operacionais (${lista(enc.map(([g, val]) => `${g} ${mil(val)}`))})` : `As cinco maiores rubricas somam ${pct(somaRub, x.saidasOp)} das saídas`}${op.length ? `; entre os demais, destaca-se ${op[0][0]} (${mil(op[0][1])})` : ''}${debitos.length ? `. Datas-chave: ${lista(debitos)}` : ''}.`);
    const dest = [fraseNec, fraseMutuo('gestora'), fraseZeradas].filter(Boolean);
    if (dest.length) out.push(`⚠ PONTO DE ATENÇÃO: ${dest.join(' ')}`);
  } else if (v === 5) {
    // ── Modelo "Análise" (Atividades Operacionais / Financiamento / Geração de Caixa / Aplicações) ──
    const nome = (id: string) => (x.nomes && x.nomes[id]) || sg(id);
    out.push('ATIVIDADES OPERACIONAIS');
    const ent = [`Entradas:`, `• O total de recebimentos previstos no período é de ${extensoMil(x.entradas)};`];
    if (x.top10Particular && x.entradas) ent.push(`• Do total a receber, ${pct(x.top10Particular, x.entradas)} (${extensoMil(x.top10Particular)}) estão concentrados em 10 clientes da carteira Particular.`);
    out.push(ent.join('\n'));
    const c = x.pagPorCategoria, T = x.saidasTotal;
    const FORN = ['Operativas', 'Administrativas', 'Comerciais', 'Promocionais', 'Programação', 'Materiais', 'Projetos', 'Insumos', 'Custos', 'Outros', 'Investimento'];
    const forn = FORN.reduce((a, k) => a + (c[k] || 0), 0), pes = c['Folha'] || 0, imp = c['Impostos'] || 0, com = c['Comissão'] || 0;
    const demais = Math.max(0, T - forn - pes - imp - com);
    const destaques = FORN.filter(k => (c[k] || 0) > 0).sort((a, b) => (c[b] || 0) - (c[a] || 0)).slice(0, 2).map(k => `Desp. ${k} (${extensoMil(c[k])})`);
    const sai: [number, string][] = [];
    if (forn) sai.push([forn, `• ${pct(forn, T)} (${extensoMil(forn)}) dos pagamentos previstos referem-se a fornecedores diversos${x.diaFornecedores ? `, concentrados no dia ${x.diaFornecedores}` : ''}${destaques.length ? `, com destaque para ${lista(destaques)}` : ''};`]);
    if (pes) sai.push([pes, `• ${pct(pes, T)} (${extensoMil(pes)}) referem-se a despesas com Pessoal (folha e encargos);`]);
    if (imp) sai.push([imp, `• ${pct(imp, T)} (${extensoMil(imp)}) referem-se a impostos e contribuições;`]);
    if (com) sai.push([com, `• ${pct(com, T)} (${extensoMil(com)}) referem-se a repasse de comissões para agências de publicidade;`]);
    const l = [`Saídas:`, `• O total de desembolsos previstos é de ${extensoMil(T)};`, ...sai.sort((a, b) => b[0] - a[0]).map(([, t]) => t)];
    if (demais > 0.5) l.push(`• ${pct(demais, T)} (${extensoMil(demais)}) restantes, distribuídos nas demais despesas.`);
    l[l.length - 1] = l[l.length - 1].replace(/;$/, '.');
    out.push(l.join('\n'));
    if (x.mutuos) out.push(`Atividades de Financiamento:\n• Está previsto um empréstimo (mútuo) da ${x.mutuos.de} para a ${x.mutuos.para} de ${extensoMil(x.mutuos.valor)}${x.mutuos.dias.length ? ` (${lista(x.mutuos.dias)})` : ''}.`);
    out.push(`Geração de Caixa Operacional:\n• Saldo inicial de caixa é de ${extensoMil(x.saldoInicial)};\n• A previsão de geração de caixa operacional do período é de ${extensoMil(resultadoOp)}${resultadoOp < 0 ? ' negativos' : ' positivos'}.`);
    if (x.appIni > 0) {
      const btg = x.appBTG || 0, cdb = Math.max(0, x.appIni - btg);
      const a = [`Estoque médio de reserva de caixa (aplicações):`, `• O saldo de aplicações está em ${extensoMil(x.appIni)}${btg && cdb ? `, sendo ${pct(btg, x.appIni)} (${extensoMil(btg)}) em Fundo de investimentos no BTG Pactual e ${pct(cdb, x.appIni)} (${extensoMil(cdb)}) em renda fixa (CDB) no Banestes` : ''};`];
      const r = Object.entries(x.resgPor).filter(([, v]) => v > 0).map(([id]) => nome(id)), ap = Object.entries(x.aplPor).filter(([, v]) => v > 0).map(([id]) => nome(id));
      const prev: string[] = [];
      if (totResg) prev.push(`resgate de ${extensoMil(totResg)} na ${lista(r)}`);
      if (totApl) prev.push(`aplicações no montante de ${extensoMil(totApl)} na ${lista(ap)}`);
      if (nec) prev.push(`necessidade de resgate de ${extensoMil(nec.total)} ainda não lançada (${nec.porEmpresa.map(([n]) => n).join(', ')})`);
      a.push(prev.length ? `• Há previsão de ${lista(prev)}.` : '• Não há previsão de resgates ou aplicações no período.');
      out.push(a.join('\n'));
    }
  } else {
    // ── "Principais Recebimentos e Pagamentos", redação compacta ──
    out.push(`RESUMO DA SEMANA (${dm(x.inicio)} A ${dm(x.fim)})`);
    const acoes = [...fraseResgates(false), ...fraseAplic(false)];
    out.push(`Caixa: Começamos com ${reais(x.saldoInicial)} e devemos fechar com ${reais(caixaFim)}, após receber ${reais(x.entradas)} e pagar ${reais(x.saidasTotal)}.${acoes.length ? ` Para isso, está previsto ${lista(acoes)}.` : ''}${x.mutuos ? ` ${fraseMutuo('curto')}` : ''}`);
    if (totRec) out.push(`Origem das entradas: ${pct(x.recParticular, totRec)} vêm da carteira Particular${x.topClientesParticular.length ? ` (${lista(x.topClientesParticular.slice(0, 3))})` : ''}${gov ? ` e ${pct(gov, totRec)} do Governo` : ''}. Por segmento: TV ${pct(x.recPorSegmento.tv, totRec)}, AG Digital ${pct(x.recPorSegmento.agDigital, totRec)} e Rádios ${pct(x.recPorSegmento.radios, totRec)}.`);
    const nom4 = cats.filter(([c]) => c !== 'Outros').slice(0, 4), resto4 = x.saidasTotal - nom4.reduce((a, [, val]) => a + val, 0);   // gestora: sem "Outros" — vai para os demais grupos
    if (nom4.length) out.push(`Destino das saídas: ${nom4.map(([c, val]) => `${c} ${pct(val, x.saidasTotal)}`).join(', ')}${pctN(resto4, x.saidasTotal) >= 0.5 ? `, demais grupos ${pct(resto4, x.saidasTotal)}` : ''}.${debitos.length ? ` Atenção às datas de ${lista(debitos)}.` : ''}`);
    if (x.topFornecedoresNF.length) out.push(`Fornecedores em destaque: ${lista(x.topFornecedoresNF)}.`);
    const dest4 = [fraseNec, fraseZeradas].filter(Boolean);
    if (dest4.length) out.push(`⚠ ATENÇÃO: ${dest4.join(' ')}`);
  }
  return out.join('\n\n');
}
