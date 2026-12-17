/**
 * engines/cefExtratoParser.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Extrai o saldo de fechamento de um extrato CEF ("Gerenciador CAIXA").
 *
 * Layout (texto do pdfjs-dist, já achatado):
 *   CNPJ: 27.063.726/0001-20 Agência: … Conta: … 17/12/2026 08:47:00
 *   Saldo anterior ao período solicitado R$ 2.787,23 C
 *   Extrato no período de 01/12/2026 à 17/12/2026
 *   15/12/2026 15/12 14:25 004256 DEBITO AUTORIZADO - R$ 47,91 R$ 2.739,32 C
 *   15/12/2026 SALDO DIA R$ 2.739,32 C
 *   (sem movimento: "NÃO CONSTA LANÇAMENTO NESTE PERIODO")
 *
 * Saldo de fechamento = último "SALDO DIA" até a data de referência; sem
 * nenhum (sem movimento até lá) = "Saldo anterior ao período solicitado".
 *
 * Data de referência (dez/2026):
 *   • Período terminando ANTES do dia em que o extrato foi emitido → a data
 *     final do período (dia já fechado).
 *   • Período terminando NO PRÓPRIO dia da emissão (ex.: emitido 17/12 08:47,
 *     período até 17/12) → o dia ainda está aberto, então vale o fechamento do
 *     DIA ÚTIL ANTERIOR (16/12); movimentos do próprio dia ficam de fora. Assim
 *     o saldo cai como SD Inicial do dia da emissão no FC Diário.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { resolveCompanyFromCNPJ } from '../utils/cnpjDePara';
import { isNationalHoliday } from '../utils/finance';

export interface CEFAccountBalance {
  cnpj:       string;
  companyId:  string;
  saldo:      number;
  origem:     'Saldo anterior (sem movimento no período)' | 'Saldo do dia (último SALDO DIA)';
}

export interface CEFExtratoParseResult {
  dateISO:  string | null;
  balance:  CEFAccountBalance | null;
  cnpjNaoMapeado: string | null;
  precisaExemploComMovimento: boolean; // true = não achou o saldo no formato esperado (não grava nada)
}

const parseNum = (s: string, sign: string): number => {
  const v = parseFloat(s.replace(/\./g, '').replace(',', '.'));
  return sign === 'D' ? -v : v;
};

const toISO = (d: string, m: string, y: string) => `${y}-${m}-${d}`;

/** Dia útil anterior (fim de semana e feriado nacional), em ISO. */
function diaUtilAnteriorISO(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  do { dt.setDate(dt.getDate() - 1); } while (dt.getDay() === 0 || dt.getDay() === 6 || isNationalHoliday(dt));
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export function parseCEFExtrato(rawText: string): CEFExtratoParseResult {
  const flat = rawText.replace(/\s+/g, ' ');

  const cnpjMatch = flat.match(/CNPJ:\s*([\d.\/\-]+)/);
  const cnpj = cnpjMatch?.[1] ?? null;

  // Período: "Extrato no período de DD/MM/AAAA à DD/MM/AAAA".
  const periodoMatch = flat.match(
    /Extrato no per.odo de\s*\d{2}\/\d{2}\/\d{4}\s*.\s*(\d{2})\/(\d{2})\/(\d{4})/i
  );
  const fimISO = periodoMatch ? toISO(periodoMatch[1], periodoMatch[2], periodoMatch[3]) : null;
  // Emissão: "DD/MM/AAAA HH:MM:SS" no cabeçalho (ao lado da conta).
  const emissaoMatch = flat.match(/(\d{2})\/(\d{2})\/(\d{4})\s+\d{2}:\d{2}(?::\d{2})?/);
  const emissaoISO = emissaoMatch ? toISO(emissaoMatch[1], emissaoMatch[2], emissaoMatch[3]) : null;

  // Data de referência: período até o dia da emissão = dia aberto → dia útil anterior.
  let dateISO: string | null = fimISO;
  if (fimISO && emissaoISO && fimISO >= emissaoISO) dateISO = diaUtilAnteriorISO(emissaoISO);

  if (!cnpj) return { dateISO, balance: null, cnpjNaoMapeado: null, precisaExemploComMovimento: false };

  const companyId = resolveCompanyFromCNPJ(cnpj);
  if (!companyId) return { dateISO, balance: null, cnpjNaoMapeado: cnpj, precisaExemploComMovimento: false };

  const anterior = flat.match(/Saldo anterior ao per.odo solicitado\s*R\$\s*([\d.,]+)\s*([CD])/i);
  const semMovimento = /N.O CONSTA LAN.AMENTO/i.test(flat);

  // "DD/MM/AAAA SALDO DIA R$ 9.999,99 C|D" — fica o último até a data de referência.
  const saldosDia = Array.from(flat.matchAll(/(\d{2})\/(\d{2})\/(\d{4})\s*SALDO DIA\s*R\$\s*([\d.,]+)\s*([CD])/gi))
    .map(m => ({ iso: toISO(m[1], m[2], m[3]), saldo: parseNum(m[4], m[5]) }))
    .filter(x => !dateISO || x.iso <= dateISO)
    .sort((a, b) => a.iso.localeCompare(b.iso));

  if (saldosDia.length) {
    const ult = saldosDia[saldosDia.length - 1];
    return { dateISO, balance: { cnpj, companyId, saldo: ult.saldo, origem: 'Saldo do dia (último SALDO DIA)' }, cnpjNaoMapeado: null, precisaExemploComMovimento: false };
  }

  // Sem SALDO DIA até a data de referência: sem movimento no período, ou só
  // movimento no próprio dia da emissão (ainda aberto) → vale o saldo anterior.
  const temMovimento = /SALDO DIA/i.test(flat);
  if (anterior && (semMovimento || temMovimento)) {
    return { dateISO, balance: { cnpj, companyId, saldo: parseNum(anterior[1], anterior[2]), origem: 'Saldo anterior (sem movimento no período)' }, cnpjNaoMapeado: null, precisaExemploComMovimento: false };
  }

  // Formato inesperado: não chuta valor — sinaliza para pedir o arquivo.
  return { dateISO, balance: null, cnpjNaoMapeado: null, precisaExemploComMovimento: true };
}
