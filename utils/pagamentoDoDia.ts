/**
 * utils/pagamentoDoDia.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Conferência do "Pagamento do dia seguinte" × Previsto da DFC.
 *
 * No dia do pagamento a tesouraria importa a planilha "PAGAMENTOS DO DIA"
 * (aba DADOS: Emp, Fornec, Título, Saldo Apres, Prev Pagto, BANCO…). O sistema
 * soma por EMPRESA e confronta com o Previsto (Contas a Pagar PREVISTO) que
 * está no DFC para o mesmo dia — o previsto importado na segunda.
 *
 * Regra (Fábio, dez/2026 — revisada em 14/12/2026):
 *   • Previsto MENOR ou MAIOR que o Pagamento do Dia → ao clicar em "Igualar"
 *     o previsto da empresa no dia passa a ser exatamente o da planilha,
 *     título a título:
 *       – título que SAIU (previsto e não veio na planilha) → zera;
 *       – título que veio com valor MENOR → reduz para o valor da planilha;
 *       – título que ENTROU ou veio com valor MAIOR → a diferença entra como
 *         ajuste ("AJ PAGTO DIA") na empresa/dia.
 *     O lançamento reduzido guarda o valor original em `valorAntesPagtoDia`
 *     (nenhum valor fica negativo — o sinal é dado pelo tipo, ver toSignedValue).
 *   • Diferença dentro da tolerância → nada muda (só aparece na conferência).
 *   • Reimportar a planilha do mesmo dia SUBSTITUI os ajustes anteriores
 *     daquele dia: reduções são desfeitas e os AJ removidos (o confronto é
 *     sempre contra o previsto original).
 *
 * O confronto é pelo DIA do pagamento (Prev Pagto da planilha × data do previsto
 * no DFC, ambos no dia útil). Dentro de cada empresa o sistema também mostra,
 * título a título (Empresa + Fornecedor + Título), o que ENTROU (está na
 * planilha e não no previsto), o que SAIU (estava previsto e não veio) e o que
 * MUDOU DE VALOR.
 *
 * O ajuste não tem Tipo de Fluxo: na DFC Consolidada cai em Fornecedores
 * (linha residual) e, no FC Diário Banco, na linha do Banestes (padrão).
 * ─────────────────────────────────────────────────────────────────────────────
 */
import * as XLSX from 'xlsx';
import { Transaction, TransactionType } from '../types';
import { COMPANIES, moveToNextBusinessDay, normCompanyCode, parseDate, nome12 } from './finance';

/** Diferenças abaixo disso são arredondamento — não geram ajuste. */
export const TOLERANCIA_AJUSTE = 1;

export const AJUSTE_FORNECEDOR = 'AJ PAGTO DIA';
export const AJUSTE_DESCRICAO  = 'AJUSTE PAGAMENTO DO DIA';
export const AJUSTE_CATEGORIA  = 'Ajuste Pagamento do Dia';

export interface LinhaPagtoDia {
  data: string;        // dd/mm/aaaa (Prev Pagto)
  empresa: string;     // código normalizado ("002" → "2")
  valor: number;       // Saldo Apres
  banco: string;
  fornecedor: string;
  fornecCodigo: string;
  titulo: string;
  parcela: string;
}

export type TipoDiferenca = 'ENTROU' | 'SAIU' | 'VALOR' | 'ANTECIPADO';

/** Um título que difere entre o Previsto e o Pagamento do Dia. */
export interface DiferencaTitulo {
  tipo: TipoDiferenca;
  fornecedor: string;   // nome (até 12 caracteres)
  fornecCodigo: string;
  titulo: string;
  previsto: number;
  pagtoDia: number;
  diferenca: number;    // pagtoDia − previsto
  calendario?: boolean; // previsto gerado pelo Calendário (sem título real)
  dataOriginal?: string; // ANTECIPADO: Prev Pagto do título (ex.: 21/12), pago no dia do pagamento
}

export interface LeituraPagtoDia {
  linhas: LinhaPagtoDia[];
  aba: string;
  erro?: string;
}

export interface ConfrontoEmpresa {
  data: string;
  empresa: string;
  nome: string;
  previsto: number;     // Previsto da DFC (sem ajustes anteriores)
  pagtoDia: number;     // soma da planilha
  diferenca: number;    // pagtoDia − previsto
  ajuste: number;       // = diferenca quando passa da tolerância (+ previsto menor, − previsto maior); 0 = confere
  acrescimo: number;    // valor do lançamento AJ PAGTO DIA (títulos que entraram / subiram)
  reducoes: ReducaoTitulo[];       // lançamentos do previsto que serão reduzidos/zerados
  titulos: number;      // nº de títulos na planilha
  porBanco: Record<string, number>;
  diferencas: DiferencaTitulo[];   // título a título, maior diferença primeiro
  titulosTodos: DiferencaTitulo[]; // TODOS os títulos do dia (previsto e/ou pagos) — histórico por fornecedor
}

/** Um lançamento do previsto que o "Igualar" reduz (ou zera). */
export interface ReducaoTitulo {
  id: string;
  de: number;     // valor original
  para: number;   // valor da planilha (0 = saiu)
}

export interface ResultadoConfronto {
  datas: string[];
  empresas: ConfrontoEmpresa[];
  ajustesAnterioresIds: string[];   // ajustes AJ já lançados nesses dias (serão substituídos)
  ajustesAnterioresValor: number;
  reduzidosAnterioresIds: string[]; // lançamentos reduzidos antes nesses dias (voltam ao valor original)
  antecipacoes: ReducaoTitulo[];    // previsto de outra data pago antecipado no dia → zerado na data original
}

/** O que o "Igualar" faz nos lançamentos. */
export interface AplicacaoPagtoDia {
  remover: string[];         // AJ PAGTO DIA anteriores
  adicionar: Transaction[];  // novos AJ PAGTO DIA
  atualizar: Transaction[];  // reduzidos agora e/ou restaurados ao valor original
}

const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const normHeader = (h: unknown) => semAcento(String(h ?? '')).toUpperCase().replace(/[^A-Z0-9/ ]/g, ' ').replace(/\s+/g, ' ').trim();
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Serial do Excel, Date ou texto dd/mm/aaaa → dd/mm/aaaa ('' se não for data). */
function paraDataBR(v: unknown): string {
  const fmt = (d: number, m: number, y: number) => `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
  if (typeof v === 'number' && v > 10000 && v < 73000) {
    const base = new Date(Date.UTC(1899, 11, 30));
    base.setUTCDate(base.getUTCDate() + Math.floor(v));
    return fmt(base.getUTCDate(), base.getUTCMonth() + 1, base.getUTCFullYear());
  }
  if (v instanceof Date && !isNaN(v.getTime())) return fmt(v.getDate(), v.getMonth() + 1, v.getFullYear());
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) { let y = Number(m[3]); if (y < 100) y += 2000; return fmt(Number(m[1]), Number(m[2]), y); }
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return fmt(Number(iso[3]), Number(iso[2]), Number(iso[1]));
  return '';
}

function paraNumero(v: unknown): number {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').trim();
  if (!s) return 0;
  // "1.234,56" (BR) ou "1234.56"
  const n = s.includes(',') ? Number(s.replace(/\./g, '').replace(',', '.')) : Number(s);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Lê a planilha "Pagamento do dia seguinte". Procura a aba DADOS (ou, na falta,
 * a aba cujo cabeçalho tenha EMP + PREV PAGTO + SALDO APRES/VALOR SALDO).
 * A aba de resumo (1ª aba, com fórmulas por banco) é ignorada.
 */
export function lerPlanilhaPagamentoDoDia(wb: XLSX.WorkBook): LeituraPagtoDia {
  type Cand = { aba: string; rows: unknown[][]; hdr: number; col: Record<string, number>; prioridade: number };
  const candidatos: Cand[] = [];

  for (const nome of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[nome], { header: 1, raw: true, defval: '' });
    for (let i = 0; i < Math.min(rows.length, 15); i++) {
      const hdr = (rows[i] || []).map(normHeader);
      const idx = (...nomes: string[]) => { for (const n of nomes) { const k = hdr.indexOf(n); if (k >= 0) return k; } return -1; };
      const emp   = idx('EMP');
      const empLg = idx('EMPRESA');
      const prev  = idx('PREV PAGTO', 'PREV PAGT', 'DT PREV PAGT', 'DT PREV PAGTO');
      const valor = idx('SALDO APRES', 'VALOR SALDO', 'VL SALDO', 'VL ORIGINAL');
      if ((emp < 0 && empLg < 0) || prev < 0 || valor < 0) continue;
      candidatos.push({
        aba: nome, rows, hdr: i,
        col: {
          emp: emp >= 0 ? emp : empLg, prev, valor,
          banco: idx('BANCO'),
          fornec: idx('NOME ABREVIADO', 'NOME FORNECEDOR'),
          fornecCod: idx('FORNEC', 'FORNECEDOR', 'COD FORNECEDOR', 'COD FORNEC'),
          titulo: idx('TITULO'),
          parcela: idx('/P', 'P', 'PARC', 'PARCELA'),
        },
        // DADOS pelo nome > cabeçalho "Emp" (base de títulos) > "EMPRESA"
        prioridade: (normHeader(nome) === 'DADOS' ? 0 : emp >= 0 ? 1 : 2),
      });
      break;
    }
  }
  if (candidatos.length === 0) {
    return { linhas: [], aba: '', erro: 'Não encontrei a aba com os títulos do dia (colunas Emp, Prev Pagto e Saldo Apres). Confira se é a planilha "Pagamento do dia seguinte".' };
  }
  const c = candidatos.sort((a, b) => a.prioridade - b.prioridade)[0];

  const linhas: LinhaPagtoDia[] = [];
  for (let i = c.hdr + 1; i < c.rows.length; i++) {
    const r = c.rows[i] || [];
    const empresa = normCompanyCode(r[c.col.emp]);
    if (!/^\d+$/.test(empresa)) continue;            // linha vazia / TOTAL / observação
    const data = paraDataBR(r[c.col.prev]);
    const valor = paraNumero(r[c.col.valor]);
    if (!data || !valor) continue;
    linhas.push({
      data, empresa, valor,
      banco: c.col.banco >= 0 ? String(r[c.col.banco] ?? '').trim().toUpperCase() : '',
      fornecedor: c.col.fornec >= 0 ? String(r[c.col.fornec] ?? '').trim() : '',
      fornecCodigo: c.col.fornecCod >= 0 ? String(r[c.col.fornecCod] ?? '').trim() : '',
      titulo: c.col.titulo >= 0 ? String(r[c.col.titulo] ?? '').trim() : '',
      parcela: c.col.parcela >= 0 ? String(r[c.col.parcela] ?? '').trim() : '',
    });
  }
  if (linhas.length === 0) {
    return { linhas, aba: c.aba, erro: `A aba "${c.aba}" não tem títulos com empresa, data e valor.` };
  }
  return { linhas, aba: c.aba };
}

/** Títulos da planilha que estão em outra data (não entram no confronto). */
export interface OutraDataPagtoDia { data: string; titulos: number; valor: number; }

/** Chave de uma linha da planilha (para marcar/desmarcar "pago hoje" na tela). */
export const chaveLinhaPagtoDia = (l: LinhaPagtoDia) => `${l.data}|${l.empresa}|${l.fornecCodigo}|${l.titulo}|${l.parcela}|${l.valor}`;

/**
 * Dia do pagamento da planilha — o ÚNICO dia que entra no confronto (Fábio,
 * 18/12/2026). Ex.: previsto de 18/12 × linhas de 18/12 da planilha; um título
 * que venha com Prev Pagto 21/12 fica de fora (o confronto do dia 21 é feito
 * com a planilha do dia 21), senão o previsto inteiro do dia 21 aparecia
 * contra R$ 0 e o "Igualar" o zerava.
 * Regra: a data do nome do arquivo (ex.: "18.12.2026.xlsx"), se ela estiver
 * na planilha; senão, a data com mais títulos.
 * Os títulos de outras datas aparecem na tela e o usuário marca os que foram
 * PAGOS NO DIA (antecipados) — ver `antecipados` em confrontarPagamentoDoDia.
 */
export function separarDiaDoPagamento(linhas: LinhaPagtoDia[], nomeArquivo = ''): { dia: string; linhas: LinhaPagtoDia[]; outrasDatas: OutraDataPagtoDia[]; linhasOutrasDatas: LinhaPagtoDia[] } {
  const porDia = new Map<string, OutraDataPagtoDia>();
  linhas.forEach(l => {
    const d = diaUtil(l.data);
    const x = porDia.get(d) || { data: d, titulos: 0, valor: 0 };
    x.titulos++; x.valor += l.valor;
    porDia.set(d, x);
  });
  const m = nomeArquivo.match(/(\d{1,2})[.\-_/ ](\d{1,2})[.\-_/ ](\d{4})/);
  const doNome = m ? diaUtil(`${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}`) : '';
  const dia = doNome && porDia.has(doNome)
    ? doNome
    : (Array.from(porDia.values()).sort((a, b) => b.titulos - a.titulos || parseDate(a.data) - parseDate(b.data))[0]?.data || '');
  const outrasDatas = Array.from(porDia.values())
    .filter(x => x.data !== dia)
    .map(x => ({ ...x, valor: r2(x.valor) }))
    .sort((a, b) => parseDate(a.data) - parseDate(b.data));
  return { dia, linhas: linhas.filter(l => diaUtil(l.data) === dia), outrasDatas,
           linhasOutrasDatas: linhas.filter(l => diaUtil(l.data) !== dia).sort((a, b) => parseDate(a.data) - parseDate(b.data) || Number(a.empresa) - Number(b.empresa)) };
}

const isAjuste = (t: Transaction) => !!t.ajustePagtoDia;

/** Lançamentos do previsto (na data original da linha) do mesmo título que foi
 *  pago antecipado no dia `diaPagto` — são os que saem de lá. */
export function previstoDaLinhaAntecipada(transactions: Transaction[], l: LinhaPagtoDia, diaPagto: string): ReducaoTitulo[] {
  const dOrig = diaUtil(l.data);
  const k = chaveTitulo(l.fornecCodigo, l.titulo);
  const out: ReducaoTitulo[] = [];
  transactions.forEach(p => {
    if (p.type !== TransactionType.PAYABLE || p.status !== 'PREVISTO' || isAjuste(p)) return;
    if (p.antecipadoPagtoDia && p.antecipadoPagtoDia !== diaPagto) return;   // já antecipado em outro dia
    if (diaUtil(p.date) !== dOrig || normCompanyCode(p.companyCode) !== l.empresa) return;
    if (!String(p.documentNumber ?? '').trim() || chaveTitulo(p.supplierCode, p.documentNumber) !== k) return;
    const de = Number(p.valorAntesPagtoDia ?? p.value) || 0;
    if (de > 0) out.push({ id: p.id, de, para: 0 });
  });
  return out;
}
/** "000125" → "125"; "125.0" → "125". */
const normCod = (v: unknown) => {
  const s = String(v ?? '').trim().replace(/\.0+$/, '');
  return /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, '') : s.toUpperCase();
};
/** Chave do título: Fornecedor + Título (a empresa/dia já separam o grupo).
 *  A parcela fica de fora: no TOTVS ela vem em formatos diferentes (1, 01, vazio)
 *  e títulos da mesma empresa/fornecedor/dia com parcelas diferentes somam juntos. */
const chaveTitulo = (fornec: unknown, titulo: unknown) => `${normCod(fornec)}|${normCod(titulo)}`;
const diaUtil = (d: string) => moveToNextBusinessDay(String(d || '').trim());

/** Confronta por empresa/dia o Pagamento do Dia com o Previsto da DFC. */
/**
 * `antecipados`: títulos da planilha com Prev Pagto em OUTRA data que o usuário
 * marcou como pagos no dia (ex.: título de 21/12 pago em 18/12). Entram no
 * pagamento do dia como "Antecipado" (o que vier a mais vira AJ PAGTO DIA) e, se
 * estiverem no previsto da data original, esse previsto é zerado lá no "Igualar"
 * (guarda `valorAntesPagtoDia` e `antecipadoPagtoDia`) — não conta duas vezes.
 */
export function confrontarPagamentoDoDia(transactions: Transaction[], linhas: LinhaPagtoDia[], antecipados: LinhaPagtoDia[] = []): ResultadoConfronto {
  const datas = Array.from(new Set(linhas.map(l => diaUtil(l.data)))).sort((a, b) => parseDate(a) - parseDate(b));
  const diaPagto = datas[0] || '';
  const datasSet = new Set(datas);

  const chave = (d: string, e: string) => `${d}|${e}`;
  const mapa = new Map<string, ConfrontoEmpresa>();
  const pega = (data: string, empresa: string) => {
    const k = chave(data, empresa);
    let x = mapa.get(k);
    if (!x) {
      x = { data, empresa, nome: COMPANIES.find(c => c.id === empresa)?.name || `Empresa ${empresa}`,
            previsto: 0, pagtoDia: 0, diferenca: 0, ajuste: 0, acrescimo: 0, reducoes: [], titulos: 0, porBanco: {}, diferencas: [], titulosTodos: [] };
      mapa.set(k, x);
    }
    return x;
  };

  // Título a título, por empresa/dia: valor previsto × valor do Pagamento do Dia.
  type Tit = { fornecedor: string; fornecCodigo: string; titulo: string; previsto: number; pagtoDia: number; noPrevisto: boolean; naPlanilha: boolean; calendario: boolean; dataOriginal?: string; lancs: { id: string; valor: number }[] };
  const titulos = new Map<string, Map<string, Tit>>();
  const tit = (grupo: string, k: string, base: Omit<Tit, 'previsto' | 'pagtoDia' | 'noPrevisto' | 'naPlanilha' | 'lancs'>) => {
    let g = titulos.get(grupo); if (!g) { g = new Map(); titulos.set(grupo, g); }
    let x = g.get(k); if (!x) { x = { ...base, previsto: 0, pagtoDia: 0, noPrevisto: false, naPlanilha: false, lancs: [] }; g.set(k, x); }
    return x;
  };

  linhas.forEach(l => {
    const t = tit(chave(diaUtil(l.data), l.empresa), chaveTitulo(l.fornecCodigo, l.titulo),
      { fornecedor: nome12(l.fornecedor), fornecCodigo: normCod(l.fornecCodigo), titulo: normCod(l.titulo), calendario: false });
    t.pagtoDia += l.valor; t.naPlanilha = true;
    const x = pega(diaUtil(l.data), l.empresa);
    x.pagtoDia += l.valor;
    x.titulos++;
    const b = l.banco || 'BANESTES';
    x.porBanco[b] = (x.porBanco[b] || 0) + l.valor;
  });

  // Antecipados: pagos no dia do pagamento, previstos em outra data.
  const antecipacoes: ReducaoTitulo[] = [];
  if (diaPagto) antecipados.forEach(l => {
    const dOrig = diaUtil(l.data);
    const k = chaveTitulo(l.fornecCodigo, l.titulo);
    const t = tit(chave(diaPagto, l.empresa), `ANT|${dOrig}|${k}`,
      { fornecedor: nome12(l.fornecedor), fornecCodigo: normCod(l.fornecCodigo), titulo: normCod(l.titulo), calendario: false, dataOriginal: dOrig });
    t.pagtoDia += l.valor; t.naPlanilha = true;
    const x = pega(diaPagto, l.empresa);
    x.pagtoDia += l.valor;
    x.titulos++;
    const b = l.banco || 'BANESTES';
    x.porBanco[b] = (x.porBanco[b] || 0) + l.valor;
    // Previsto do mesmo título na data original → sai de lá (vem para o dia).
    previstoDaLinhaAntecipada(transactions, l, diaPagto)
      .forEach(r => { if (!antecipacoes.some(a => a.id === r.id)) antecipacoes.push(r); });
  });

  const ajustesAnteriores: Transaction[] = [];
  const reduzidosAnteriores: string[] = [];
  transactions.forEach(t => {
    if (t.type !== TransactionType.PAYABLE || t.status !== 'PREVISTO') return;
    // Previsto zerado por antecipação: se foi antecipado NESTE dia de pagamento,
    // volta ao original no "Igualar" (e é zerado de novo se continuar marcado);
    // se foi pago antecipado em outro dia, já saiu — não entra no previsto daqui.
    if (t.antecipadoPagtoDia) {
      if (datasSet.has(t.antecipadoPagtoDia)) reduzidosAnteriores.push(t.id);
      return;
    }
    const d = diaUtil(t.date);
    if (!datasSet.has(d)) return;
    if (isAjuste(t)) { ajustesAnteriores.push(t); return; }   // confronto é contra o previsto ORIGINAL
    if (t.valorAntesPagtoDia != null) reduzidosAnteriores.push(t.id);
    const emp = normCompanyCode(t.companyCode);
    if (!emp) return;
    const v = Number(t.valorAntesPagtoDia ?? t.value) || 0;   // valor ORIGINAL, mesmo se já reduzido
    pega(d, emp).previsto += v;
    // Sem título (gerado pelo Calendário / lançamento manual): não tem como casar
    // com a planilha — fica numa linha própria, identificada pelo nome.
    const semTitulo = !String(t.documentNumber ?? '').trim();
    const k = semTitulo ? `SEM|${t.id}` : chaveTitulo(t.supplierCode, t.documentNumber);
    const x = tit(chave(d, emp), k, {
      fornecedor: nome12(t.supplier || t.description), fornecCodigo: normCod(t.supplierCode),
      titulo: semTitulo ? '' : normCod(t.documentNumber), calendario: !!t.generatedFromCalendarId,
    });
    x.previsto += v; x.noPrevisto = true; x.lancs.push({ id: t.id, valor: v });
  });

  const empresas = Array.from(mapa.values()).map(x => {
    const previsto = r2(x.previsto), pagtoDia = r2(x.pagtoDia);
    const diferenca = r2(pagtoDia - previsto);
    const titsGrupo = Array.from(titulos.get(chave(x.data, x.empresa))?.values() || []);
    const igualar = Math.abs(diferenca) > TOLERANCIA_AJUSTE;
    // Igualar título a título: reduz o que veio menor/saiu; o que entrou/subiu vira AJ.
    let acrescimo = 0;
    const reducoes: ReducaoTitulo[] = [];
    if (igualar) {
      titsGrupo.forEach(t => {
        const P = r2(t.previsto), Q = r2(t.pagtoDia);
        if (Q > P) { acrescimo += Q - P; return; }
        if (Q >= P || P <= 0) return;
        // Reduz os lançamentos do título proporcionalmente até somar Q.
        let resto = Q;
        t.lancs.forEach((l, i) => {
          const para = i === t.lancs.length - 1 ? r2(Math.max(0, resto)) : r2(l.valor * (Q / P));
          resto = r2(resto - para);
          if (Math.abs(para - l.valor) > 0.005) reducoes.push({ id: l.id, de: l.valor, para });
        });
      });
    }
    const titulosTodos: DiferencaTitulo[] = titsGrupo
      .map(t => {
        const dif = r2(t.pagtoDia - t.previsto);
        const tipo: TipoDiferenca = t.dataOriginal ? 'ANTECIPADO' : !t.noPrevisto ? 'ENTROU' : !t.naPlanilha ? 'SAIU' : 'VALOR';
        return { tipo, fornecedor: t.fornecedor, fornecCodigo: t.fornecCodigo, titulo: t.titulo,
                 previsto: r2(t.previsto), pagtoDia: r2(t.pagtoDia), diferenca: dif, calendario: t.calendario || undefined,
                 dataOriginal: t.dataOriginal };
      });
    const diferencas = titulosTodos
      .filter(d => Math.abs(d.diferenca) > TOLERANCIA_AJUSTE)
      .sort((a, b) => Math.abs(b.diferenca) - Math.abs(a.diferenca));
    return { ...x, previsto, pagtoDia, diferenca, ajuste: igualar ? diferenca : 0, acrescimo: r2(acrescimo), reducoes, diferencas, titulosTodos };
  }).sort((a, b) => parseDate(a.data) - parseDate(b.data) || Number(a.empresa) - Number(b.empresa));

  return {
    datas,
    empresas,
    ajustesAnterioresIds: ajustesAnteriores.map(t => t.id),
    ajustesAnterioresValor: r2(ajustesAnteriores.reduce((a, t) => a + (Number(t.value) || 0), 0)),
    reduzidosAnterioresIds: reduzidosAnteriores,
    antecipacoes,
  };
}

/**
 * Monta o "Igualar": remove os AJ anteriores, desfaz reduções anteriores dos
 * mesmos dias, reduz/zera os títulos que vieram menores ou saíram e lança um
 * AJ PAGTO DIA por empresa/dia com o que entrou ou subiu.
 */
export function montarAjustesPagamentoDoDia(res: ResultadoConfronto, transactions: Transaction[]): AplicacaoPagtoDia {
  const empresas = res.empresas.filter(e => e.ajuste !== 0);
  const adicionar: Transaction[] = [];

  // ── Modelo de classificação de cada título que entrou/subiu ────────────────
  // O AJ deixa de ser um valor único por empresa/dia: sai UM lançamento por
  // título, com o fornecedor da planilha e o Tipo de Fluxo herdado de:
  //   1) o próprio lançamento previsto do título (quando veio com valor maior);
  //   2) a obrigação do Calendário da empresa/dia com o mesmo fornecedor;
  //   3) o último lançamento do mesmo fornecedor no sistema (mesma empresa primeiro);
  //   4) a obrigação do Calendário da empresa/dia com nome parecido ou, por fim,
  //      a de valor mais próximo (o Calendário não tem nº de título, então o
  //      Igualar zera a obrigação e o título real entra aqui no lugar dela).
  // Sem modelo nenhum, fica sem Tipo de Fluxo (cai em Fornecedores, como antes).
  const ehPrevistoReal = (t: Transaction) => t.type === TransactionType.PAYABLE && !isAjuste(t);
  const ultimoDoFornecedor = new Map<string, Transaction>();   // "emp|forn" e "*|forn"
  transactions.forEach(t => {
    if (!ehPrevistoReal(t) || t.generatedFromCalendarId || !(t.flowTypeCode || '').trim()) return;
    const f = normCod(t.supplierCode); if (!f) return;
    const emp = normCompanyCode(t.companyCode);
    [`${emp}|${f}`, `*|${f}`].forEach(k => {
      const a = ultimoDoFornecedor.get(k);
      if (!a || parseDate(t.date) >= parseDate(a.date)) ultimoDoFornecedor.set(k, t);
    });
  });
  const primeiraPalavra = (s: unknown) => semAcento(String(s ?? '')).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').trim().split(/\s+/).filter(w => w.length >= 3)[0] || '';
  const CLASSIF: (keyof Transaction)[] = ['category', 'businessUnit', 'businessUnitCode', 'flowTypeCode', 'flowTypeLevel2', 'costCenter', 'accountCode', 'accountName', 'investmentDescription', 'species'];

  empresas.forEach(e => {
    const dataId = e.data.split('/').reverse().join('');
    const previstosGrupo = transactions.filter(t => ehPrevistoReal(t) && t.status === 'PREVISTO' && !t.antecipadoPagtoDia
      && diaUtil(t.date) === e.data && normCompanyCode(t.companyCode) === e.empresa);
    const calLivres = previstosGrupo.filter(t => t.generatedFromCalendarId && (Number(t.valorAntesPagtoDia ?? t.value) || 0) > 0);
    const usaCal = (c?: Transaction) => { if (c) calLivres.splice(calLivres.indexOf(c), 1); return c; };

    const subiram = e.titulosTodos.filter(t => t.pagtoDia - t.previsto > 0.005);
    const modelo = new Map<DiferencaTitulo, Transaction | undefined>();
    // passos 1–3
    subiram.forEach(t => {
      const k = chaveTitulo(t.fornecCodigo, t.titulo);
      let m: Transaction | undefined = t.tipo === 'VALOR'
        ? previstosGrupo.find(p => !p.generatedFromCalendarId && String(p.documentNumber ?? '').trim() && chaveTitulo(p.supplierCode, p.documentNumber) === k)
        : undefined;
      if (!m && t.fornecCodigo) m = usaCal(calLivres.find(c => normCod(c.supplierCode) === t.fornecCodigo));
      if (!m && t.fornecCodigo) m = ultimoDoFornecedor.get(`${e.empresa}|${t.fornecCodigo}`) || ultimoDoFornecedor.get(`*|${t.fornecCodigo}`);
      modelo.set(t, m);
    });
    // passo 4 (só para quem ficou sem modelo): nome parecido, depois valor mais próximo
    subiram.filter(t => !modelo.get(t)).forEach(t => {
      const w = primeiraPalavra(t.fornecedor);
      const c = w ? calLivres.find(x => primeiraPalavra(x.supplier || x.description) === w) : undefined;
      if (c) modelo.set(t, usaCal(c));
    });
    subiram.filter(t => !modelo.get(t)).sort((a, b) => (b.pagtoDia - b.previsto) - (a.pagtoDia - a.previsto)).forEach(t => {
      const v = t.pagtoDia - t.previsto;
      const c = calLivres
        .map(x => ({ x, r: v / (Number(x.valorAntesPagtoDia ?? x.value) || 1) }))
        .filter(o => o.r >= 0.5 && o.r <= 2)
        .sort((a, b) => Math.abs(Math.log(a.r)) - Math.abs(Math.log(b.r)))[0]?.x;
      if (c) modelo.set(t, usaCal(c));
    });

    subiram.forEach((t, i) => {
      const m = modelo.get(t);
      const classif: Partial<Transaction> = {};
      if (m) CLASSIF.forEach(f => { if (m[f] != null && m[f] !== '') (classif as Record<string, unknown>)[f] = m[f]; });
      adicionar.push({
        id: `ajpd-${e.empresa}-${dataId}-${i}-${Math.random().toString(36).slice(2, 8)}`,
        date: e.data,
        description: `${AJUSTE_DESCRICAO}${t.titulo ? ' — TÍT. ' + t.titulo : ''}`,
        supplier: t.fornecedor || nome12(m?.supplier) || AJUSTE_FORNECEDOR,
        supplierCode: t.fornecCodigo || '',
        documentNumber: t.titulo || undefined,
        companyCode: e.empresa,
        value: r2(t.pagtoDia - t.previsto),
        type: TransactionType.PAYABLE,
        status: 'PREVISTO' as const,
        category: AJUSTE_CATEGORIA,
        businessUnit: 'Corporativo',
        species: 'AJ',
        ...classif,
        ajustePagtoDia: true,
      });
    });
    // Arredondamento: se a soma por título não fechar com o acréscimo da empresa, acerta no maior.
    const doGrupo = adicionar.filter(a => a.companyCode === e.empresa && a.date === e.data);
    const dif = r2(e.acrescimo - doGrupo.reduce((a, x) => a + x.value, 0));
    if (Math.abs(dif) >= 0.01 && doGrupo.length) { const maior = doGrupo.reduce((a, b) => (b.value > a.value ? b : a)); maior.value = r2(maior.value + dif); }
  });

  const novas = new Map<string, ReducaoTitulo>();
  empresas.forEach(e => e.reducoes.forEach(r => novas.set(r.id, r)));
  const antecip = new Map<string, ReducaoTitulo>((res.antecipacoes || []).map(a => [a.id, a]));
  const diaPagto = res.datas[0] || '';
  const mexer = new Set<string>([...res.reduzidosAnterioresIds, ...novas.keys(), ...antecip.keys()]);
  const atualizar: Transaction[] = [];
  transactions.forEach(t => {
    if (!mexer.has(t.id)) return;
    // Volta ao original e, se houver redução nova, aplica sobre o original.
    const { valorAntesPagtoDia, antecipadoPagtoDia, ...base } = t;
    const original: Transaction = { ...base, value: valorAntesPagtoDia ?? t.value };
    const a = antecip.get(t.id);
    if (a) { atualizar.push({ ...original, value: 0, valorAntesPagtoDia: a.de, antecipadoPagtoDia: diaPagto }); return; }
    const r = novas.get(t.id);
    atualizar.push(r ? { ...original, value: r.para, valorAntesPagtoDia: r.de } : original);
  });

  return { remover: res.ajustesAnterioresIds, adicionar, atualizar };
}
