/**
 * utils/simulacao.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Simulação de recebimento: considera só um PERCENTUAL do Contas a Receber
 * previsto (ex.: 80% = "e se só entrar 80% do que está previsto?").
 *
 * - Não altera nada gravado: os lançamentos salvos continuam com o valor
 *   cheio; a simulação só muda o que as telas mostram.
 * - Não fica salva: ao recarregar a página o sistema volta ao normal.
 * - Vale para todas as telas, EXCETO Cadastro e Lançamento e Previsto vs
 *   Realizado (que precisam do valor real).
 *
 * O estado fica num módulo (além do useState do App) para que o FC Diário e o
 * finance.ts saibam se a simulação está ligada sem passar prop por tudo.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { Transaction, TransactionType } from '../types';

let pctAtual: number | null = null;

/** Percentual ativo (ex.: 80) ou null se a simulação estiver desligada. */
export function getSimulacaoPct(): number | null {
  return pctAtual;
}

export function setSimulacaoPct(pct: number | null): void {
  pctAtual = pct === null || !Number.isFinite(pct) || pct === 100 ? null : pct;
}

export function isSimulacaoAtiva(): boolean {
  return pctAtual !== null;
}

/** Só o Contas a Receber PREVISTO entra na simulação. */
export function isRecebimentoPrevisto(t: Transaction): boolean {
  return t.type === TransactionType.RECEIVABLE && t.status === 'PREVISTO';
}

/** Devolve a lista com os recebimentos previstos multiplicados por pct/100. */
export function aplicarSimulacaoRecebimento(ts: Transaction[], pct: number | null): Transaction[] {
  if (pct === null || pct === 100) return ts;
  const f = pct / 100;
  return ts.map(t => isRecebimentoPrevisto(t)
    ? { ...t, value: Math.round((Number(t.value) || 0) * f * 100) / 100 }
    : t);
}
