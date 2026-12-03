/**
 * utils/finance.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * FONTE ÚNICA DA VERDADE para toda lógica financeira compartilhada.
 *
 * Antes deste arquivo, as seguintes utilidades estavam DUPLICADAS em:
 *   • App.tsx
 *   • components/Dashboard.tsx
 *   • components/FluxoCaixaDiario.tsx  (recebia como prop)
 *   • components/VisaoEstrategicaRealizado.tsx
 *   • components/ApresentacaoExecutiva.tsx
 *   • components/ResumoFinanceiro.tsx
 *   • hooks/useTransactionFilters.ts
 *
 * Agora cada um desses arquivos deve importar daqui.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { Transaction, TransactionType } from '../types';
import { getSimulacaoPct } from './simulacao';

// ─── 1. MAPEAMENTO DE EMPRESAS ────────────────────────────────────────────────

export interface Company {
  id: string;
  name: string;
}

/**
 * Lista canônica de empresas do grupo Gazeta.
 * Usar esta lista para qualquer renderização de "todas as empresas" —
 * nunca derivar a lista dinamicamente de companyCode das transações,
 * pois dados ausentes causariam omissões silenciosas.
 */
export const COMPANIES: readonly Company[] = [
  { id: '1',  name: 'S.A. A GAZETA'  },
  { id: '2',  name: 'TV GAZETA'      },
  { id: '3',  name: 'TV CACHOEIRO'   },
  { id: '4',  name: 'TV NORTE'       },
  { id: '5',  name: 'RD MIX'         },
  { id: '6',  name: 'FM 102'         },
  { id: '14', name: 'VÍDEO'          },
  { id: '17', name: 'DIFUSORA'       },
  { id: '18', name: 'CIDADÃ'         },
  { id: '22', name: 'FM LINHARES'    },
  { id: '23', name: 'RD N. GERAÇÃO'  },
] as const;

// ─── 2. MAPEAMENTO EMPRESA → BANCOS ──────────────────────────────────────────

export interface BankEntry {
  id: string;
}

/**
 * Mapeia cada empresa para os bancos com os quais opera.
 * O BANESTES é sempre o banco padrão (primeiro da lista e fallback
 * quando nenhum outro banco é identificado na descrição da transação).
 *
 * IMPORTANTE: quando o BANESTES não é mencionado explicitamente mas nenhum
 * outro banco reconhecido aparece na descrição, a transação é atribuída ao
 * BANESTES (regra de negócio — ver FluxoCaixaDiario.tsx, getBankTotal).
 */
export const BANKS_MAPPING: Readonly<Record<string, BankEntry[]>> = {
  '1':  [{ id: 'BANESTES' }, { id: 'BB' }, { id: 'CEF'    }, { id: 'ITAU' }           ],
  '2':  [{ id: 'BANESTES' }, { id: 'BB' }, { id: 'ITAU'   }, { id: 'CEF' }, { id: 'BTG' }],
  '3':  [{ id: 'BANESTES' }, { id: 'BB' }, { id: 'BTG'    }                            ],
  '4':  [{ id: 'BANESTES' }, { id: 'BB' }, { id: 'SICOOB' }, { id: 'BTG' }            ],
  '5':  [{ id: 'BANESTES' }, { id: 'BB' }                                              ],
  '6':  [{ id: 'BANESTES' }, { id: 'BB' }                                              ],
  '14': [{ id: 'BANESTES' }                                                            ],
  '17': [{ id: 'BANESTES' }                                                            ],
  '18': [{ id: 'BANESTES' }                                                            ],
  '22': [{ id: 'BANESTES' }                                                            ],
  '23': [{ id: 'BANESTES' }                                                            ],
};

// ─── 3. PARSE DE DATAS ───────────────────────────────────────────────────────

/**
 * Converte qualquer string de data usada no sistema para timestamp Unix (ms).
 * Retorna 0 para entradas inválidas (nunca lança exceção).
 *
 * Formatos suportados:
 *   • "dd/mm/yyyy"  — formato padrão do ERP/TOTVS
 *   • "dd/mm"       — data sem ano (assume ano corrente do sistema)
 *   • "yyyy-mm-dd"  — formato ISO (importações externas)
 *
 * Por que não usar `new Date(str)` diretamente?
 *   O comportamento do construtor Date com strings ambíguas varia entre
 *   navegadores e versões. Esta função garante parsing determinístico.
 */
export function parseDate(d: unknown): number {
  if (!d || typeof d !== 'string') return 0;
  const str = d.trim();

  // dd/mm/yyyy
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(str)) {
    const [day, m, y] = str.split('/').map(Number);
    return new Date(y, m - 1, day).getTime();
  }

  // dd/mm  (sem ano — assume ano atual)
  if (/^\d{1,2}\/\d{1,2}$/.test(str)) {
    const [day, m] = str.split('/').map(Number);
    return new Date(new Date().getFullYear(), m - 1, day).getTime();
  }

  // yyyy-mm-dd  (ISO)
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const [y, m, day] = str.split('-').map(Number);
    return new Date(y, m - 1, day).getTime();
  }

  return 0;
}

/**
 * Normaliza a data de um lançamento para dd/mm/aaaa, tolerando o que vem
 * "sujo" da importação (hora junto, caractere invisível, formato ISO).
 * Usado no VL DIA para agrupar o mesmo dia e ordenar em ordem CRESCENTE.
 * Retorna o texto original quando não reconhece a data.
 */
export function normalizeDayLabel(d: unknown): string {
  const raw = String(d ?? '');
  const br = raw.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (br) return `${br[1].padStart(2, '0')}/${br[2].padStart(2, '0')}/${br[3]}`;
  const iso = raw.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  return raw.trim();
}

/** Lista do VL DIA: soma por dia e ordena por data crescente (sem data vai pro fim). */
export function buildVlDiaList(list: { date?: unknown; value?: unknown }[]): { date: string; value: number }[] {
  const byDay: Record<string, number> = {};
  list.forEach(t => {
    // Sábado, domingo e feriado vão para o DIA ÚTIL seguinte (como no FC Diário):
    // ex.: 14/11 (sáb) e 15/11 (dom) somam no 16/11 e não aparecem no VL DIA.
    const dia = normalizeDayLabel(t.date);
    const k = /^\d{2}\/\d{2}\/\d{4}$/.test(dia) ? moveToNextBusinessDay(dia) : dia;
    byDay[k] = (byDay[k] || 0) + (Number(t.value) || 0);
  });
  const key = (label: string) => parseDate(label) || Number.MAX_SAFE_INTEGER;
  return Object.entries(byDay)
    .map(([date, value]) => ({ date, value }))
    .sort((a, b) => key(a.date) - key(b.date));
}

/**
 * Código de empresa padronizado SEM zeros à esquerda ("002" → "2"). Alguns
 * relatórios do TOTVS (ex.: Contas a Receber) trazem "002"; outros, "2". Sem
 * padronizar, a mesma empresa aparecia duas vezes nos gráficos ("Empresa 002"
 * e "TV GAZETA").
 */
export function normCompanyCode(c: unknown): string {
  const s = String(c ?? '').trim();
  return /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, '') : s;
}
/** Aplica normCompanyCode num lançamento (só cria objeto novo se mudar). */
export function withNormCompany<T extends { companyCode?: string }>(t: T): T {
  if (!t || t.companyCode === undefined) return t;
  const n = normCompanyCode(t.companyCode);
  return n === t.companyCode ? t : { ...t, companyCode: n };
}

/** Nome de fornecedor/cliente/empresa padronizado: até 12 caracteres, SEM reticências. */
export function nome12(nome: unknown): string {
  return String(nome ?? '').replace(/\s+/g, ' ').trim().slice(0, 12).trimEnd();
}

// ─── 4. FORMATAÇÃO DE VALORES ─────────────────────────────────────────────────

const PT_BR = 'pt-BR';

/**
 * Formato monetário completo: "R$ 1.234.567,89"
 * Usar em células de tabela, cards de resumo, tooltips de gráficos.
 */
export function formatCurrency(val: number): string {
  // Exibição SEM casas decimais (pedido "GERAL"). Apenas formatação — a precisão
  // dos cálculos e o casamento de valores continuam usando os números originais.
  return new Intl.NumberFormat(PT_BR, {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(val);
}

/**
 * Formato compacto: "R$ 1,2M" / "R$ 450K"
 * Usar em KPI cards e eixos de gráficos onde o espaço é reduzido.
 */
export function formatCompact(val: number): string {
  return 'R$ ' + new Intl.NumberFormat(PT_BR, {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(val);
}

/**
 * Formato inteiro sem decimais: "1.234.567"
 * Usar em tabelas de DFC onde a precisão de centavos é ruído visual.
 */
export function formatInteger(val: number): string {
  return new Intl.NumberFormat(PT_BR, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(val);
}

/**
 * Formata um valor de tabela DFC, exibindo "-" para zero.
 * Padrão de apresentação em todas as views de DFC.
 */
export function formatDFCCell(val: number): string {
  return val !== 0 ? formatInteger(val) : '-';
}

// ─── 5. SEMÂNTICA DE SINAL (MÉTODO DIRETO) ───────────────────────────────────

/**
 * Retorna o valor de uma transação com o sinal correto para cálculo de saldo.
 *
 *   RECEIVABLE  → positivo  (entrada de caixa)
 *   PAYABLE     → negativo  (saída de caixa)
 *   APPLICATION → negativo  (saída para investimento)
 *   outros      → 0         (CALENDAR e FLOW_TYPE são metadados, não afetam caixa)
 *
 * POR QUE ISSO IMPORTA:
 *   Alguns ERPs exportam saídas já com sinal negativo. Se o valor vier negativo
 *   e você subtrair diretamente, o sinal é invertido e o saldo fica errado.
 *   Usar Math.abs() aqui garante que a semântica de sinal é SEMPRE controlada
 *   pelo tipo da transação, não pelo valor numérico bruto.
 */
export function toSignedValue(t: Transaction): number {
  const abs = Math.abs(Number(t.value) || 0);
  switch (t.type) {
    case TransactionType.RECEIVABLE:  return +abs;
    case TransactionType.PAYABLE:     return -abs;
    case TransactionType.APPLICATION: return -abs;
    default:                          return 0;
  }
}

// ─── 6. CHAVES DE ESTADO MANUAL (dfcManualValues) ────────────────────────────

/**
 * Funções geradoras de chave para o mapa dfcManualValues.
 *
 * POR QUE ISSO IMPORTA:
 *   A chave era construída manualmente em 4+ lugares com template strings.
 *   Um typo em qualquer um deles resulta em saldo zero silencioso —
 *   sem erro, sem aviso, apenas dado errado.
 *   Centralizar a geração aqui garante que toda chave produzida
 *   é idêntica em todos os pontos de leitura e escrita.
 */

/** Saldo inicial de uma empresa em uma data específica. */
export function keyInitialBalance(companyId: string, date: string): string {
  return `sim_sd_ini_${companyId}_${date}`;
}

/** Saldo inicial de um banco vinculado a uma empresa em uma data específica. */
export function keyBankInitialBalance(companyId: string, bankId: string, date: string): string {
  return `sim_sd_ini_${companyId}_${bankId}_${date}`;
}

/** Resgate/Aplicação de uma empresa em uma data específica. */
export function keyResgate(companyId: string, date: string): string {
  return `sim_resg_${companyId}_${date}`;
}

/** Resgate/Aplicação de um banco vinculado a uma empresa em uma data. */
export function keyBankResgate(companyId: string, bankId: string, date: string): string {
  return `sim_resg_${companyId}_${bankId}_${date}`;
}

// ─── 7. HELPERS DE SALDO INICIAL ─────────────────────────────────────────────

/**
 * Calcula o saldo inicial de uma empresa somando:
 *   1. O input manual da empresa principal  (keyInitialBalance)
 *   2. Os inputs manuais de cada banco vinculado (keyBankInitialBalance)
 *
 * Esta função replica a lógica que antes existia duplicada em:
 *   • App.tsx  (executiveInitialBalance useMemo)
 *   • Dashboard.tsx  (getSimulationInitialBalance)
 *
 * @param companyId     ID da empresa (ex: '1', '14')
 * @param startDate     Data mais antiga nas transações (string no formato original)
 * @param manualValues  O objeto dfcManualValues do estado global
 */
export function calcInitialBalance(
  companyId: string,
  startDate: string,
  manualValues: Record<string, number>,
): number {
  const safe = manualValues ?? {};
  let total = 0;

  // Input da empresa principal
  total += Number(safe[keyInitialBalance(companyId, startDate)]) || 0;

  // Inputs dos bancos vinculados
  const banks = BANKS_MAPPING[companyId] ?? [];
  for (const bank of banks) {
    total += Number(safe[keyBankInitialBalance(companyId, bank.id, startDate)]) || 0;
  }

  return total;
}

/**
 * Encontra a data do EXTRATO BANCÁRIO MAIS RECENTE já importado para uma
 * empresa (olhando todas as chaves sim_sd_ini_{empresa}_... salvas em
 * dfcManualValues, empresa e por banco).
 *
 * O Saldo Inicial da DFC/DFC Consolidada é ROLANTE: o fluxo é feito toda
 * segunda-feira usando o saldo de sexta; se importado hoje, o saldo inicial
 * de hoje é o de hoje. Ou seja, a referência certa é sempre o dia do último
 * extrato conhecido — NUNCA a data mais antiga do histórico de transações
 * (isso buscava o saldo de janeiro, quando na prática o extrato mais
 * recente já tinha sido importado para uma data bem mais próxima de hoje).
 *
 * Retorna undefined se nenhum extrato foi importado ainda para a empresa.
 */
export function getLatestExtractDate(
  companyId: string,
  manualValues: Record<string, number>,
): string | undefined {
  const prefix = `sim_sd_ini_${companyId}_`;
  let latest: string | undefined;
  let latestNum = -Infinity;
  for (const key of Object.keys(manualValues ?? {})) {
    if (!key.startsWith(prefix)) continue;
    // A data é sempre o último segmento (dd/mm/aaaa), tanto para o formato
    // da empresa (sim_sd_ini_{emp}_{data}) quanto do banco
    // (sim_sd_ini_{emp}_{banco}_{data}).
    const rest = key.slice(prefix.length);
    const parts = rest.split('_');
    const dateStr = parts[parts.length - 1];
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(dateStr)) continue;
    const n = parseDate(dateStr);
    if (n > latestNum) { latestNum = n; latest = dateStr; }
  }
  return latest;
}

/**
 * Todas as datas (dd/mm/aaaa) com extrato bancário já importado, de
 * qualquer empresa/banco — olhando as chaves sim_sd_ini_... salvas em
 * dfcManualValues. Usado para GARANTIR que o dia do extrato apareça como
 * coluna no FC Diário Banco mesmo sem nenhum Pagamento/Recebimento
 * previsto naquele dia — sem previsto, o extrato ficava salvo mas sem
 * lugar pra aparecer na tela (parecia que "não importou").
 */
export function getAllExtractDates(manualValues: Record<string, number>): string[] {
  const dates = new Set<string>();
  for (const key of Object.keys(manualValues ?? {})) {
    if (!key.startsWith('sim_sd_ini_')) continue;
    const parts = key.split('_');
    const dateStr = parts[parts.length - 1];
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(dateStr)) dates.add(dateStr);
  }
  return Array.from(dates);
}

/**
 * Encontra o FECHAMENTO (sim_close) mais recente conhecido de uma conta
 * (storageId = "{empresa}_{banco}"), estritamente ANTES de uma data de
 * referência — não importa quantos dias de distância.
 *
 * Antes, a cadeia só olhava o fechamento do dia útil EXATAMENTE anterior ao
 * primeiro dia exibido: se o previsto começasse numa terça (28/07) mas o
 * último extrato real fosse de uma sexta anterior (24/07, vários dias
 * antes), o sistema não achava nada e caía pra zero — descartando um saldo
 * real que já tinha sido importado. Agora ele acha o extrato mais recente,
 * seja de ontem ou de vários dias atrás, e usa esse.
 *
 * Se depois for importado o previsto de um dia ainda mais cedo (ex.: o
 * esquecido 27/07), o primeiro dia exibido muda pra ele, e essa mesma busca
 * recalcula sozinha a partir da nova data — sem precisar de código extra.
 */
/**
 * SD Inicial CONSOLIDADO de um dia, pela MESMA regra do 1º dia do FC Diário:
 * por empresa e banco → SD Inicial digitado/importado do dia; senão o último
 * fechamento real (extrato) anterior ao dia; senão o saldo de partida.
 */
export function calcSaldoInicialDoDia(companyIds: string[], dateBR: string, manualValues: Record<string, number>): number {
  const mv = manualValues ?? {};
  let total = 0;
  for (const c of companyIds) {
    for (const b of BANKS_MAPPING[c] ?? []) {
      const storageId = `${c}_${b.id}`;
      const manual = mv[`sim_sd_ini_${storageId}_${dateBR}`];
      if (manual !== undefined && !Number.isNaN(Number(manual))) { total += Number(manual) || 0; continue; }
      const prev = getLatestCloseBefore(storageId, dateBR, mv);
      total += prev !== undefined && !Number.isNaN(prev) ? Number(prev) : (Number(mv[`sim_start_${storageId}`]) || 0);
    }
  }
  return total;
}

/** Necessidade de resgate (avisos dia a dia do FC Diário), publicada por ele. */
export interface NecessidadeResgate { inicio: string; total: number; disponivelTotal: number; falta: number; porEmpresa: [string, number][]; }
export function getNecessidadesFC(): NecessidadeResgate | null {
  try {
    // Simulação de recebimento ligada → usa a necessidade calculada COM a
    // simulação (mesmo %); desligada → a real.
    const simPct = getSimulacaoPct();
    const v = JSON.parse(localStorage.getItem(simPct !== null ? 'fc_necessidades_sim' : 'fc_necessidades') || 'null');
    const p = getPeriodoFCDiario();
    if (simPct !== null && (!v || v.simPct !== simPct)) return null;
    return v && p && v.inicio === p.inicio && v.total > 0.5 ? v : null;
  } catch { return null; }
}

/** Período exibido no FC Diário (publicado por ele) — usado pelo Demonstrativo. */
export function getPeriodoFCDiario(): { inicio: string; fim: string } | null {
  try { const v = JSON.parse(localStorage.getItem('fc_periodo_exibido') || 'null'); return v && v.inicio ? v : null; } catch { return null; }
}

export function getLatestCloseBefore(
  storageId: string,
  cutoffDateBR: string, // dd/mm/aaaa — o dia cujo Saldo Inicial estamos calculando
  manualValues: Record<string, number>,
): number | undefined {
  const prefix = `sim_close_${storageId}_`;
  const cutoff = parseDate(cutoffDateBR);
  if (!cutoff) return undefined;

  let best: number | undefined;
  let bestTime = -Infinity;
  for (const key of Object.keys(manualValues ?? {})) {
    if (!key.startsWith(prefix)) continue;
    const dateISO = key.slice(prefix.length); // yyyy-mm-dd
    const t = parseDate(dateISO);
    if (!t || t >= cutoff) continue; // só fechamentos estritamente ANTERIORES
    if (t > bestTime) { bestTime = t; best = manualValues[key]; }
  }
  return best;
}

/**
 * Extrai a data mais antiga de um conjunto de transações.
 * Retorna undefined se o array for vazio.
 */
export function getStartDate(transactions: Transaction[]): string | undefined {
  if (!transactions.length) return undefined;
  const dates = Array.from(new Set(transactions.map(t => t.date)));
  return dates.sort((a, b) => parseDate(a) - parseDate(b))[0];
}

/**
 * O FC Diário guarda TUDO o que foi digitado (Resg Aplic / Transf de todas as
 * semanas — decisão: os dados não somem ao fechar o sistema). Mas os totais do
 * Demonstrativo, DFC Consolidada, Sugestão e avisos tratam do PERÍODO exibido
 * no FC Diário: um resgate de 25/11 não pode entrar no fluxo de 30/11–07/12.
 * A chave termina com a data (sim_resg_{empresa}_{banco}_{dd/mm/aaaa}).
 * Sem período publicado ou chave sem data: conta (comportamento antigo).
 */
export function chaveNoPeriodoFC(key: string, periodo: { inicio: string; fim: string } | null): boolean {
  if (!periodo) return true;
  const m = key.match(/(\d{2}\/\d{2}\/\d{4})$/);
  if (!m) return true;
  const t = parseDate(m[1]);
  return t >= parseDate(periodo.inicio) && t <= parseDate(periodo.fim);
}

/**
 * Calcula o total de resgates/aplicações de uma empresa
 * a partir do mapa dfcManualValues.
 *
 * Replica a lógica de getSimulationResgAplicTotal do Dashboard.tsx.
 */
export function calcResgAplicTotal(
  companyId: string,
  manualValues: Record<string, number>,
): number {
  let total = 0;
  const periodo = getPeriodoFCDiario();
  for (const [key, val] of Object.entries(manualValues ?? {})) {
    if (key.startsWith('sim_resg_') && chaveNoPeriodoFC(key, periodo)) {
      // Formato: sim_resg_{companyId}_{...}
      const parts = key.split('_');
      if (parts[2] === companyId) {
        total += Number(val) || 0;
      }
    }
  }
  return total;
}

/**
 * Separa o campo "Resg Aplic" (FC Diário Banco) em resgate e aplicação por
 * sinal — valor positivo = resgate (dinheiro voltando pro caixa), valor
 * negativo = aplicação (dinheiro saindo do caixa pra investimento).
 *
 * Usado no Demonstrativo Financeiro Consolidado pra mostrar o MOVIMENTO real
 * do período (o que foi digitado no FC Diário ou lançado manualmente), e não
 * a posição inteira já existente em Aplicações (que é importada, não é um
 * evento do período).
 */
export function calcResgAplicSplit(
  companyId: 'all' | string,
  manualValues: Record<string, number>,
): { resgates: number; aplicacoes: number } {
  let resgates = 0;
  let aplicacoes = 0;
  const periodo = getPeriodoFCDiario();
  for (const [key, val] of Object.entries(manualValues ?? {})) {
    if (!key.startsWith('sim_resg_') || !chaveNoPeriodoFC(key, periodo)) continue;
    if (companyId !== 'all') {
      const parts = key.split('_');
      if (parts[2] !== companyId) continue;
    }
    const v = Number(val) || 0;
    if (v > 0) resgates += v;
    else aplicacoes += Math.abs(v);
  }
  return { resgates, aplicacoes };
}

// ─── Calendário: coluna MÊS ("Todos" ou meses específicos) ─────────────────────
const MESES_PT = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];

/**
 * Lê a coluna MÊS do Calendário. "Todos" (ou vazio) = todos os meses → undefined.
 * Aceita nomes ("Novembro"), abreviações ("nov"), números ("11") e listas
 * ("Abril, Outubro" / "4;10" / "Abril e Outubro").
 */
export function parseCalendarMonths(raw: unknown): number[] | undefined {
  const txt = String(raw ?? '').trim().toLowerCase();
  if (!txt || txt === 'todos' || txt === 'todo' || txt === 'mensal' || txt === 'todos os meses') return undefined;
  const norm = (w: string) => w.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const out = new Set<number>();
  txt.split(/[,;/|]|\s+e\s+|\s+/).map(w => w.trim()).filter(Boolean).forEach(w => {
    const n = Number(w);
    if (Number.isInteger(n) && n >= 1 && n <= 12) { out.add(n); return; }
    const idx = MESES_PT.findIndex(m => norm(m) === norm(w) || norm(m).slice(0, 3) === norm(w).slice(0, 3) && norm(w).length >= 3);
    if (idx >= 0) out.add(idx + 1);
  });
  return out.size > 0 && out.size < 12 ? [...out].sort((a, b) => a - b) : undefined;
}

/**
 * Lê a coluna VALIDADE do Calendário → 'dd/mm/aaaa' (último dia em que a
 * obrigação ainda é gerada). Aceita dd/mm/aaaa, dd/mm/aa, mm/aaaa (vale até o
 * fim do mês), aaaa-mm-dd e data do Excel (número). Vazio/"indeterminado" = sem prazo.
 */
export function parseCalendarValidity(raw: unknown): string | undefined {
  const txt = String(raw ?? '').trim();
  if (!txt || /^(indeterminad|sem\s*prazo|-+)$/i.test(txt) || /indeterminad/i.test(txt)) return undefined;
  const p2 = (n: number) => String(n).padStart(2, '0');
  let m = txt.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    let d = Number(m[1]), mo = Number(m[2]);
    if (mo > 12 && d <= 12) [d, mo] = [mo, d];   // veio no formato americano (mês/dia) → dia/mês
    return `${p2(d)}/${p2(mo)}/${y}`;
  }
  m = txt.match(/^(\d{1,2})\/(\d{4})$/);
  if (m) { const mm = Number(m[1]), y = Number(m[2]); const last = new Date(y, mm, 0).getDate(); return `${p2(last)}/${p2(mm)}/${y}`; }
  m = txt.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const n = Number(txt.replace(',', '.'));
  if (Number.isFinite(n) && n > 20000 && n < 80000) {   // número de série do Excel
    const d = new Date(Math.round((n - 25569) * 86400000)); return `${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  }
  return undefined;
}

// ─── Aplicações: produto do formulário × categoria do relatório TOTVS ───────
// O relatório importado grava a categoria FUNDOS / CDB (é o que a DFC
// Consolidada, a consulta de saldo do resgate etc. procuram). O lançamento
// manual gravava "Geral" e ficava fora dessas somas.
export const PRODUTOS_APLICACAO = [
  { label: 'Fundo de Invest - BTG Pactual', category: 'FUNDOS', banco: '208' },
  { label: 'CDB - Banestes',                category: 'CDB',    banco: '021' },
  { label: 'Ebricks',                       category: 'Ebricks', banco: '' },
] as const;
export function categoriaDoProduto(label: string): string {
  return PRODUTOS_APLICACAO.find(p => p.label === label)?.category || label;
}
export function produtoDaCategoria(category?: string, description?: string): string {
  const txt = `${category || ''} ${description || ''}`.toLowerCase();
  if (txt.includes('fundo') || txt.includes('btg')) return PRODUTOS_APLICACAO[0].label;
  if (txt.includes('cdb')) return PRODUTOS_APLICACAO[1].label;
  if (txt.includes('ebricks')) return PRODUTOS_APLICACAO[2].label;
  return '';
}

/** Texto da coluna MÊS para exibir: "Todos" ou "Novembro", "Abril, Outubro"… */
export function formatCalendarMonths(m?: number[]): string {
  if (!m || m.length === 0) return 'Todos';
  return m.map(n => MESES_PT[n - 1].charAt(0).toUpperCase() + MESES_PT[n - 1].slice(1)).join(', ');
}

// ─── Importação SEMANAL do previsto (TOTVS) ──────────────────────────────────
// Rotina da Tesouraria: o arquivo da semana é gerado na segunda (dia da
// geração). Nesse dia os títulos do próprio dia já foram baixados, então o
// arquivo novo começa no dia seguinte e vai até a segunda seguinte. A segunda
// da geração veio no arquivo ANTERIOR e precisa ser mantida.
// Ex.: arquivo novo 10/11–16/11 → mantém 09/11 (veio no arquivo anterior) e
// remove o resto da semana anterior (03/11–06/11), para não somar 2 semanas.
const isFullBRDate = (d?: string) => /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(String(d || '').trim());
const mondayOnOrBeforeTs = (ts: number) => { const dt = new Date(ts); const back = dt.getDay() === 0 ? 6 : dt.getDay() - 1; dt.setDate(dt.getDate() - back); dt.setHours(0, 0, 0, 0); return dt.getTime(); };

// ─── Período (janela) do previsto importado ──────────────────────────────────
// O arquivo semanal do TOTVS pode trazer títulos soltos com data ANTERIOR à
// semana (vencidos/prorrogados, ex.: um título de 20/11 num arquivo de
// 01/12–07/12). Antes o menor desses dias virava o início da janela e o
// Calendário gerava recorrentes de 20/11 a 29/11, que não existem no fluxo.
// Regra: só PREVISTO conta; e datas separadas do bloco principal por mais de
// 6 dias sem nenhum título ficam fora da janela (são "soltas").
const PREVISTO_GAP_MAX_DIAS = 6;
export function previstoImportWindow(
  rows: Pick<Transaction, 'date' | 'status' | 'generatedFromCalendarId'>[],
): { start: number; end: number; ignored: string[] } | null {
  const ts = [...new Set(
    rows.filter(r => !r.generatedFromCalendarId && (r.status ?? 'PREVISTO') === 'PREVISTO' && isFullBRDate(r.date))
        .map(r => parseDate(String(r.date).trim()))
        .filter(n => n > 0),
  )].sort((a, b) => a - b);
  if (ts.length === 0) return null;
  let i = ts.length - 1;
  while (i > 0 && (ts[i] - ts[i - 1]) <= PREVISTO_GAP_MAX_DIAS * 86400000) i--;
  const fmt = (n: number) => { const d = new Date(n); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`; };
  return { start: ts[i], end: ts[ts.length - 1], ignored: ts.slice(0, i).map(fmt) };
}

export function planWeeklyPrevistoImport(
  existing: Transaction[],
  incoming: Transaction[],
): { removeIds: string[]; keptCount: number; generationDay?: string; types: TransactionType[] } {
  const removeIds: string[] = []; let keptCount = 0; let generationDay: string | undefined; const types: TransactionType[] = [];
  for (const type of [TransactionType.PAYABLE, TransactionType.RECEIVABLE]) {
    const novos = incoming.filter(t => t.type === type && !t.generatedFromCalendarId && isFullBRDate(t.date));
    if (novos.length === 0) continue;
    types.push(type);
    // Início da semana nova = início do bloco principal do arquivo (ignora
    // títulos soltos de datas antigas — senão a "segunda da geração" virava
    // a da semana do título solto e a segunda certa era apagada).
    const win = previstoImportWindow(novos);
    const newMin = win ? win.start : Math.min(...novos.map(t => parseDate(t.date)));
    const gen = mondayOnOrBeforeTs(newMin);               // segunda da geração
    if (gen < newMin) {
      const dt = new Date(gen);
      generationDay = `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}/${dt.getFullYear()}`;
    }
    existing.filter(t => t.type === type && isFullBRDate(t.date)).forEach(t => {
      // Data no DIA ÚTIL em que será paga: sábado/domingo/feriado antes da
      // segunda da geração (ex.: 14 e 15/11, quinzena) também pertencem a ela.
      // Antes só o próprio 16/11 ficava e os títulos de 14 e 15/11 eram apagados.
      const d = parseDate(moveToNextBusinessDay(t.date.trim()));
      if (d >= gen && d < newMin) keptCount++;              // dia da geração (e fim de semana antes dele): fica
      else removeIds.push(t.id);                            // semana anterior / mesmo período do arquivo novo: sai
    });
  }
  return { removeIds, keptCount, generationDay, types };
}

/** Chave da aplicação de origem/destino do Resg Aplic de uma célula do FC Diário.
 *  Valor: 1 = CDB Banestes; ausente/0 = Fundo BTG (padrão). */
export function keyResgFund(companyId: string, bankId: string, dateBR: string): string {
  return `sim_fund_${companyId}_${bankId}_${dateBR}`;
}

/**
 * Resg Aplic do FC Diário separado por APLICAÇÃO (Fundo BTG × CDB Banestes).
 * Positivo = resgate (sai da aplicação, entra no caixa); negativo = aplicação.
 * Linha do Banestes: vale o seletor da célula (padrão BTG). Demais bancos: BTG.
 */
export function calcResgAplicByFund(
  companyId: string,
  manualValues: Record<string, number>,
): { btg: number; banestes: number; total: number } {
  let btg = 0, banestes = 0;
  const mv = manualValues ?? {};
  const periodo = getPeriodoFCDiario();
  for (const [key, val] of Object.entries(mv)) {
    if (!key.startsWith('sim_resg_') || !chaveNoPeriodoFC(key, periodo)) continue;
    const rest = key.slice('sim_resg_'.length);           // {empresa}_{banco}_{data}
    const i1 = rest.indexOf('_');
    if (i1 === -1 || rest.slice(0, i1) !== companyId) continue;
    const i2 = rest.indexOf('_', i1 + 1);
    const v = Number(val) || 0;
    if (i2 === -1) { btg += v; continue; }                // chave sem banco: conta no BTG (mesmo total do calcResgAplicTotal)
    const bankId = rest.slice(i1 + 1, i2);
    const date = rest.slice(i2 + 1);
    const fromBanestes = bankId === 'BANESTES' && Number(mv[keyResgFund(companyId, bankId, date)]) === 1;
    if (fromBanestes) banestes += v; else btg += v;
  }
  return { btg, banestes, total: btg + banestes };
}

/**
 * Saldo de aplicação IMPORTADO (relatório de Aplicações do TOTVS em Cadastro e
 * Lançamento) de uma empresa, por fundo — mesmo critério das linhas da DFC
 * Consolidada: "Fundo de Invest - BTG Pactual" (FUNDOS) e "CDB - Banestes" (CDB).
 */
export function calcAplicSaldoImportado(
  transactions: Transaction[],
  companyId: string,
): { btg: number; banestes: number } {
  const norm = (c: unknown) => String(c ?? '').trim().replace(/^0+(?=\d)/, '');
  const cid = norm(companyId);
  const has = (t: Transaction, f: string) =>
    (t.category ?? '').toLowerCase().includes(f) || (t.description ?? '').toLowerCase().includes(f);
  let btg = 0, banestes = 0;
  for (const t of transactions ?? []) {
    if (t.type !== TransactionType.APPLICATION || norm(t.companyCode) !== cid) continue;
    const v = Number(t.value) || 0;
    if (has(t, 'fundos')) btg += v;
    else if (has(t, 'cdb')) banestes += v;
  }
  return { btg, banestes };
}

export type ResgCheck =
  | { status: 'ok'; fundo: string; saldo: number; lancado: number; sobra: number }
  | { status: 'insuficiente'; fundo: string; saldo: number; lancado: number; falta: number }
  | { status: 'sem-aplicacao'; fundo: string; saldo: 0; lancado: number };

/**
 * Consulta prévia do resgate: o fundo escolhido tem saldo importado para cobrir
 * TODOS os resgates lançados no FC Diário (mesma empresa e fundo, líquido das
 * aplicações)? Só avisa — não bloqueia.
 */
export function checkResgateSaldo(
  transactions: Transaction[],
  manualValues: Record<string, number>,
  companyId: string,
  fund: 'btg' | 'banestes',
): ResgCheck {
  const fundo = fund === 'btg' ? 'Fundo BTG' : 'CDB Banestes';
  const saldo = calcAplicSaldoImportado(transactions, companyId)[fund];
  const lancado = calcResgAplicByFund(companyId, manualValues)[fund];
  if (saldo <= 0) return { status: 'sem-aplicacao', fundo, saldo: 0, lancado };
  if (lancado > saldo) return { status: 'insuficiente', fundo, saldo, lancado, falta: lancado - saldo };
  return { status: 'ok', fundo, saldo, lancado, sobra: saldo - lancado };
}

/**
 * Soma a coluna "Transf" do FC Diário Banco de uma empresa (chaves
 * sim_transf_{empresa}_{banco}_{data}). Usado no bloco 4 da DFC Consolidada
 * (Empréstimos/Mútuos). Mesmo critério de calcResgAplicTotal: positivo = entrou
 * no caixa, negativo = saiu.
 */
export function calcTransfTotal(
  companyId: string,
  manualValues: Record<string, number>,
): number {
  let total = 0;
  const periodo = getPeriodoFCDiario();
  for (const [key, val] of Object.entries(manualValues ?? {})) {
    if (!key.startsWith('sim_transf_') || !chaveNoPeriodoFC(key, periodo)) continue;
    const parts = key.split('_');
    if (parts[2] === companyId) total += Number(val) || 0;
  }
  return total;
}

/**
 * Capex (Investimentos): pagamento com investmentDescription preenchido, OU
 * categoria "Investimento", OU fluxo de Investimento N2 401–405 (sem 40002, 40003, 40013).
 * Critério único — usado na DFC Consolidada e na página principal do
 * Demonstrativo, para os dois sempre baterem.
 */
/**
 * Pagamento de INVESTIMENTO para os quadros de Contas a Pagar (tela e PDF/PPTX):
 * mesmo critério de Capex da DFC (fluxos N2 401–405) + categoria
 * "Investimento"/"Obra". Antes só olhava o texto da categoria, e os lançamentos
 * do TOTVS com fluxo de investimento (categoria = nome do fluxo) não entravam.
 */
export function isInvestimentoPayable(t: Transaction): boolean {
  if (isCapexTransaction(t)) return true;
  const cat = String(t.category ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  return cat.includes('INVESTIMENTO') || cat.includes('OBRA');
}

const CAPEX_N3_EXCLUIDOS = new Set(['40002', '40003', '40013']);
const CAPEX_N3 = new Set(['40001','40004','40005','40006','40007','40008','40009','40010','40011','40012','40014','40015']);

export function isCapexTransaction(t: Transaction): boolean {
  if (t.type !== TransactionType.PAYABLE) return false;
  if (t.investmentDescription && t.investmentDescription.trim() !== '') return true;
  if (t.category === 'Investimento') return true;
  const n2 = String(t.flowTypeLevel2 ?? '').trim();
  const code = String(t.flowTypeCode ?? '').trim();
  // Fluxos de Investimento do cadastro (Tipo de Fluxo): N2 401 a 405 e seus N3.
  // FORA do Capex (grupo 400): 40002 Correção Monetária IPC/BTNF,
  // 40003 Direito de Uso Telefone e 40013 Semoventes.
  // O N3 cobre o lançamento que vier sem N2; "401" cru mantido por compatibilidade.
  if (CAPEX_N3_EXCLUIDOS.has(code)) return false;
  return /^40[1-5]$/.test(n2) || CAPEX_N3.has(code) || code === '401';
}

/**
 * Distribuição de Lucros: N2 217 do cadastro. Palavra-chave (lucro/dividendo)
 * só como fallback para lançamento SEM N2 cadastrado.
 */
export function isDistribLucrosTransaction(t: Transaction): boolean {
  if (t.type !== TransactionType.PAYABLE) return false;
  const n2 = String(t.flowTypeLevel2 ?? '').trim();
  if (n2) return n2 === '217';
  const text = ((t.category || '') + ' ' + (t.description || '')).toLowerCase();
  return text.includes('lucro') || text.includes('dividendo');
}

// ─── 8. ORDENAÇÃO ─────────────────────────────────────────────────────────────

/**
 * Comparador para ordenar strings de data cronologicamente.
 * Compatível com Array.sort().
 *
 * Uso: dates.sort(byDate)
 */
export function byDate(a: string, b: string): number {
  return parseDate(a) - parseDate(b);
}

/**
 * Ordena um array de transações cronologicamente por t.date.
 * Retorna um novo array (não muta o original).
 */
export function sortByDate<T extends Pick<Transaction, 'date'>>(transactions: T[]): T[] {
  return [...transactions].sort((a, b) => parseDate(a.date) - parseDate(b.date));
}

// ─── 9. NORMALIZAÇÃO DE EMPRESA ──────────────────────────────────────────────

/**
 * Normaliza um companyCode para comparação com os IDs canônicos.
 * Remove zeros à esquerda e espaços (ex: "01" → "1", " 14 " → "14").
 */
export function normalizeCompanyId(raw: string | undefined | null): string {
  if (!raw) return '';
  return String(raw).trim().replace(/^0+/, '') || '0';
}

/**
 * Domingo de Páscoa de um ano (algoritmo de Meeus/Jones/Butcher).
 * Base para os feriados móveis (Carnaval, Sexta-feira Santa, Corpus Christi).
 */
function getEasterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3=março, 4=abril
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

/**
 * Feriados nacionais brasileiros de um ano: fixos + móveis (calculados a
 * partir da Páscoa). Não inclui feriados estaduais/municipais (variam por
 * cidade — Vitória, Cachoeiro, etc. têm datas próprias não cobertas aqui).
 * Retorna um Set de timestamps (meia-noite local) para lookup O(1).
 */
const holidayCache = new Map<number, Set<number>>();
function getNationalHolidays(year: number): Set<number> {
  const cached = holidayCache.get(year);
  if (cached) return cached;

  const set = new Set<number>();
  const add = (m: number, d: number) => set.add(new Date(year, m - 1, d).getTime());

  // Fixos
  add(1, 1);   // Confraternização Universal
  add(4, 21);  // Tiradentes
  add(5, 1);   // Dia do Trabalho
  add(9, 7);   // Independência
  add(10, 12); // Nossa Senhora Aparecida
  add(11, 2);  // Finados
  add(11, 15); // Proclamação da República
  add(11, 20); // Dia Nacional de Zumbi e da Consciência Negra (Lei 14.759/2023)
  add(12, 25); // Natal

  // Móveis (relativos à Páscoa)
  const easter = getEasterSunday(year);
  const offset = (days: number) => {
    const dt = new Date(easter);
    dt.setDate(dt.getDate() + days);
    set.add(dt.getTime());
  };
  offset(-48); // Segunda-feira de Carnaval
  offset(-47); // Terça-feira de Carnaval
  offset(-2);  // Sexta-feira Santa
  offset(60);  // Corpus Christi

  holidayCache.set(year, set);
  return set;
}

/** Feriado nacional? Aceita Date ou dd/mm/aaaa. */
export function isNationalHoliday(dateOrStr: Date | string): boolean {
  let dt: Date;
  if (typeof dateOrStr === 'string') {
    const parts = dateOrStr.split('/');
    if (parts.length < 2) return false;
    const d = Number(parts[0]);
    const m = Number(parts[1]) - 1;
    const y = parts.length === 3 ? Number(parts[2]) : new Date().getFullYear();
    dt = new Date(y, m, d);
  } else {
    dt = dateOrStr;
  }
  if (isNaN(dt.getTime())) return false;
  return getNationalHolidays(dt.getFullYear()).has(dt.getTime());
}

/**
 * Move uma data (dd/mm/aaaa) para o próximo DIA ÚTIL, pulando sábado,
 * domingo e feriados nacionais — de forma iterativa, então uma sequência
 * (ex.: feriado emendado com fim de semana) é tratada corretamente.
 * Substitui moveWeekendToMonday (mantida abaixo como alias de compatibilidade).
 */
export function moveToNextBusinessDay(dateStr: string): string {
  if (!dateStr) return dateStr;
  const parts = dateStr.split('/');
  if (parts.length < 2) return dateStr;

  const d = Number(parts[0]);
  const m = Number(parts[1]) - 1;
  const y = parts.length === 3 ? Number(parts[2]) : new Date().getFullYear();
  const dt = new Date(y, m, d);
  if (isNaN(dt.getTime())) return dateStr;

  // Empurra dia a dia enquanto cair em fim de semana ou feriado nacional.
  // Um teto de 10 iterações evita loop infinito em qualquer cenário bizarro.
  for (let guard = 0; guard < 10; guard++) {
    const dow = dt.getDay(); // 0=DOM, 6=SAB
    const isWeekend = dow === 0 || dow === 6;
    if (!isWeekend && !getNationalHolidays(dt.getFullYear()).has(dt.getTime())) break;
    dt.setDate(dt.getDate() + 1);
  }

  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

/**
 * Move datas de sábado → próxima segunda (+2 dias), domingo → próxima segunda (+1 dia).
 * Formato esperado: dd/mm/yyyy. Retorna a data ajustada no mesmo formato.
 * @deprecated Use moveToNextBusinessDay (também trata feriados nacionais).
 */
export function moveWeekendToMonday(dateStr: string): string {
  return moveToNextBusinessDay(dateStr);
}

/**
 * Classificação tributária: Federal, Estadual ou Municipal.
 *
 * Critério PRIMÁRIO: código do fornecedor (mais preciso).
 * Critério SECUNDÁRIO: palavras-chave em descrição/categoria (fallback).
 *
 * Impostos FEDERAIS tipicamente antecipam (vencimento mais cedo no período).
 * Impostos ESTADUAIS e MUNICIPAIS tipicamente postergam (vencimento mais tarde).
 */
export type TaxLevel = 'FEDERAL' | 'ESTADUAL' | 'MUNICIPAL' | null;

// ─── Fornecedores conhecidos por esfera ───────────────────────────────────────
const FEDERAL_SUPPLIERS = ['61369', '62858'];           // 61369 = Receita Federal, 62858 = INSS
const ESTADUAL_SUPPLIERS = ['30228'];                   // 30228 = ICMS
const MUNICIPAL_SUPPLIERS: string[] = [];               // Preencher conforme necessário

// Código do Tipo de Fluxo (Conta TOTVS) já confirmado como ISS — pega o
// lançamento na hora, mesmo que o nome do fornecedor não bata com nenhuma
// palavra-chave abaixo. Acrescentar aqui outros códigos municipais conforme
// forem aparecendo (alvará, TFF etc.).
const MUNICIPAL_FLOW_CODES = ['21501'];                  // 21501 = ISS

// ─── Palavras-chave (fallback, sem acentos — o texto é normalizado antes) ─────
const FEDERAL_KEYWORDS = [
  'RECEITA FEDERAL', 'IRPJ', 'IRRF', 'PIS', 'COFINS', 'CSLL',
  'INSS', 'FGTS', 'IOF', 'DARF', 'GPS', 'GFIP', 'E-SOCIAL', 'ESOCIAL',
  'RAT', 'FUNRURAL',
];

const ESTADUAL_KEYWORDS = [
  'ICMS', 'DIFAL', 'FECP', 'GNRE', 'SEFAZ',
  'SECRETARIA DA FAZENDA', 'GOVERNO DO ESTADO', 'GOV ESTADO',
];

const MUNICIPAL_KEYWORDS = [
  'PREFEITURA', 'MUNICIPIO', 'MUNICIPAL',
  'ISS', 'IPTU', 'TFF', 'ALVARA',
  'PMV', 'PMSERRA', 'PMVV', 'PMCI', 'SEMFA',
];

/** Remove acentos de um texto (pra matching seguro). */
const stripAccents = (s: string) =>
    s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Checa se keyword existe no texto. Keywords curtas (≤4 chars) usam word boundary pra evitar falso positivo (ex: 'ISS' não casa com 'EMISSORAS'). */
const textHasKeyword = (text: string, kw: string): boolean => {
    if (kw.length <= 4) return new RegExp('\\b' + kw + '\\b').test(text);
    return text.includes(kw);
};

export function classifyTax(t: {
  category?: string;
  description?: string;
  supplierCode?: string;
  supplier?: string;
  flowTypeCode?: string;
  flowTypeLevel2?: string;
  species?: string;
}): TaxLevel {
  const code = (t.supplierCode || '').trim();

  // ── 1) Código do fornecedor (mais preciso) ──
  if (code && FEDERAL_SUPPLIERS.includes(code)) return 'FEDERAL';
  if (code && ESTADUAL_SUPPLIERS.includes(code)) return 'ESTADUAL';
  if (code && MUNICIPAL_SUPPLIERS.includes(code)) return 'MUNICIPAL';

  // ── 1b) Código do Tipo de Fluxo (Conta TOTVS) — mais preciso ainda que
  // palavra-chave, cerca o caso mesmo se o nome do fornecedor vier diferente.
  const flowCode = (t.flowTypeCode || '').trim();
  if (MUNICIPAL_FLOW_CODES.includes(flowCode)) return 'MUNICIPAL';

  // ── 2) Keywords em texto (fallback) — sem acentos pra casar "MUNICÍPIO" com "MUNICIPIO" ──
  const text = stripAccents([
    t.category || '',
    t.description || '',
    t.supplier || '',
    t.species || '',
  ].join(' ').toUpperCase());

  const n2 = (t.flowTypeLevel2 || '').trim();
  const isTaxN2 = n2 === '209' || n2 === '215';

  if (!isTaxN2) {
      const hasAnyKeyword = [...FEDERAL_KEYWORDS, ...ESTADUAL_KEYWORDS, ...MUNICIPAL_KEYWORDS]
          .some(kw => textHasKeyword(text, kw));
      if (!hasAnyKeyword) return null;
  }

  if (FEDERAL_KEYWORDS.some(kw => textHasKeyword(text, kw))) return 'FEDERAL';
  if (ESTADUAL_KEYWORDS.some(kw => textHasKeyword(text, kw))) return 'ESTADUAL';
  if (MUNICIPAL_KEYWORDS.some(kw => textHasKeyword(text, kw))) return 'MUNICIPAL';

  // Na faixa tributária (209/215) mas sem keyword específica → NÃO classifica (evita falso positivo)
  return null;
}
