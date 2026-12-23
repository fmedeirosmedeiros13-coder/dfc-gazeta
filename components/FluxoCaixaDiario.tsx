import React, { useMemo, useEffect, useState, useRef } from 'react';
import { isSimulacaoAtiva, getSimulacaoPct } from '../utils/simulacao';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { parseBanestesExtrato, type BanestesExtratoParseResult } from '../engines/banestesExtratoParser';
import { parseBBExtrato, type BBAccountBalance } from '../engines/bbExtratoParser';
import { parseCEFExtrato } from '../engines/cefExtratoParser';
import { parseItauExtrato } from '../engines/itauExtratoParser';
import { parseSicoobExtrato } from '../engines/sicoobExtratoParser';
import { detectBank } from '../engines/bankExtratoDetector';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;
import { Transaction, TransactionType, ManualValues } from '../types';
import { parseDate, BANKS_MAPPING, byDate, moveToNextBusinessDay, COMPANIES, calcResgAplicTotal, checkResgateSaldo, ResgCheck, calcAplicSaldoImportado, calcResgAplicByFund } from '../utils/finance';
import { Calculator, AlertTriangle, Trash2, ArrowLeftRight, Upload, CalendarDays, EyeOff, RotateCcw } from 'lucide-react';
import { MovimentosModal, useMovimentosTransf, deltasDe, siglaCia as siglaMov, type MovimentoTransf } from './MovimentosTransf';

// Data canônica em ISO (yyyy-mm-dd), independente do formato de exibição.
// Usada como chave do fechamento persistido, para o seed funcionar mesmo
// quando os lançamentos do dia anterior já não estão mais carregados.
const toISO = (dateStr: string): string => {
  const t = parseDate(dateStr);
  if (!t) return dateStr;
  const dt = new Date(t);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
};

interface FluxoCaixaDiarioProps {
  transactions: Transaction[];
  dfcManualValues?: ManualValues;
  onManualValueChange?: (key: string, value: number) => void;
  /** Posição mais recente das Aplicações — usada pra sugerir resgate quando há saldo negativo. */
  applicationSnapshots?: import('../hooks/useApplicationSnapshots').ApplicationSnapshot[];
  onClearBankExtracts?: () => void;
  onTestWipeAll?: () => void;
  // parseDateGlobal e banksMapping removidos — importados de utils/finance.ts
}

// Campo de valor monetário editável: mostra formatado (1.234,56) quando não
// está em foco — corrige o problema de <input type="number"> nunca conseguir
// exibir separador de milhar (limitação do próprio HTML, não é bug de conta).
// Ao focar, mostra um texto simples (vírgula decimal) fácil de editar; ao
// sair do campo, reformata e envia o valor numérico pra cima.
/**
 * Lê o número digitado no padrão brasileiro: "1.500", "1500", "-800",
 * "2.000,50", "(800)" ou "800-" (negativo). Retorna null se não houver número.
 */
export function parseTypedNumber(raw: string): number | null {
  let t = raw.trim();
  const negative = /^\(.*\)$/.test(t) || /-/.test(t);
  t = t.replace(/[^\d.,]/g, '');
  if (!t) return null;
  t = t.replace(/\./g, '').replace(',', '.');
  const n = parseFloat(t);
  if (Number.isNaN(n)) return null;
  return negative ? -Math.abs(n) : n;
}

const fmtBRL0 = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 0, maximumFractionDigits: 0 });
/** Texto da consulta prévia de saldo do resgate (tooltip e resumo). */
export function resgCheckText(c: ResgCheck): string {
  if (c.status === 'ok') return `✓ Resgate possível — ${c.fundo} importado: ${fmtBRL0(c.saldo)} · resgates lançados: ${fmtBRL0(c.lancado)} · sobra: ${fmtBRL0(c.sobra)}`;
  if (c.status === 'insuficiente') return `⚠ Sem saldo suficiente — ${c.fundo} importado: ${fmtBRL0(c.saldo)} · resgates lançados: ${fmtBRL0(c.lancado)} · falta: ${fmtBRL0(c.falta)}`;
  return `⚠ Sem aplicação importada — não há ${c.fundo} na base de Aplicações desta empresa (resgates lançados: ${fmtBRL0(c.lancado)})`;
}

export const CurrencyInput: React.FC<{
  value: number | undefined;
  onCommit: (v: number) => void;
  /** Campo apagado (vazio) → volta ao cálculo automático. */
  onClear?: () => void;
  className?: string;
  placeholder?: string;
  title?: string;
}> = ({ value, onCommit, onClear, className, placeholder, title }) => {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const textoInicial = useRef('');   // o que estava no campo ao clicar
  const justFocused = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Seleciona o valor DEPOIS que o campo troca para o texto de edição
  // ("600.000" → "600000"): selecionar antes disso se perdia na troca e o que
  // se digitava grudava no valor antigo (ex.: "600" + "900000").
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const hasValue = value !== undefined && value !== null && !Number.isNaN(value);
  const display = hasValue
    ? value!.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
    : '';

  return (
    <input
      ref={inputRef}
      type="text"
      inputMode="decimal"
      className={className}
      placeholder={placeholder}
      title={title}
      value={editing ? text : display}
      onFocus={(e) => {
        setEditing(true);
        // Campo zerado começa VAZIO: antes o "0" ficava no campo e o que se
        // digitava ia para depois dele ("0-800" → virava 0, e o negativo de
        // mútuo/aplicação não entrava).
        const ini = hasValue && value !== 0 ? String(value).replace('.', ',') : '';
        setText(ini);
        textoInicial.current = ini;
        e.target.select();
        justFocused.current = true;
      }}
      // O "soltar" do clique desfazia a seleção feita no foco: bloqueia só esse 1º.
      onMouseUp={(e) => { if (justFocused.current) { e.preventDefault(); justFocused.current = false; } }}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        setEditing(false);
        const raw = text.trim();
        // Só clicou e saiu, sem mudar nada → NÃO grava. Antes gravava o valor
        // calculado como "digitado" e ele ficava congelado (ex.: SD Inicial que
        // não acompanhava mais o mútuo/resgate do dia anterior).
        if (raw === textoInicial.current.trim()) return;
        if (raw === '') { if (onClear) onClear(); return; }   // apagou → volta ao automático (quando permitido)
        const parsed = parseTypedNumber(raw);
        if (parsed !== null) onCommit(parsed);
      }}
    />
  );
};

export const FluxoCaixaDiario: React.FC<FluxoCaixaDiarioProps> = ({
  transactions,
  dfcManualValues,
  onManualValueChange,
  applicationSnapshots = [],
  onClearBankExtracts,
  onTestWipeAll,
}) => {
      // Período exibido: por padrão vai de SEGUNDA a SEGUNDA (dias úteis). O
      // usuário pode ampliar escolhendo início/fim nos campos de data. '' = auto.
      // Persistido em localStorage para NÃO voltar ao início ao trocar de tela
      // (o componente desmonta/remonta e perderia o estado local).
      const [periodStart, setPeriodStart] = useState<string>(() => {
          try { return localStorage.getItem('fc_period_start') || ''; } catch { return ''; }
      });
      const [periodEnd, setPeriodEnd] = useState<string>(() => {
          try { return localStorage.getItem('fc_period_end') || ''; } catch { return ''; }
      });
      useEffect(() => {
          try {
              localStorage.setItem('fc_period_start', periodStart);
              localStorage.setItem('fc_period_end', periodEnd);
          } catch { /* ignora se localStorage indisponível */ }
      }, [periodStart, periodEnd]);

      // Mover transações de sábado/domingo para a segunda-feira seguinte.
      // Considera apenas fluxo de caixa REAL (Pagamentos/Recebimentos) com data
      // completa (dd/mm/aaaa). Itens do Calendário (data só com o dia), Tipos de
      // Fluxo e qualquer data incompleta não entram — senão poluem as colunas.
      const isFullDate = (d?: string) => /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(String(d || '').trim());
      const adjustedTransactions = transactions
          .filter(t => (t.type === TransactionType.PAYABLE || t.type === TransactionType.RECEIVABLE) && isFullDate(t.date))
          .map(t => ({
              ...t,
              date: moveToNextBusinessDay(t.date),
          }));

      // As colunas vêm SÓ das datas de Pagamento/Recebimento (previsto
      // importado) — o saldo do extrato NÃO cria uma coluna própria pro seu
      // dia; ele alimenta o SD Inicial do dia útil seguinte (D+1). Ex.: extrato
      // de 24/07 → SD Inicial de 27/07. Banco sem extrato no 1º dia começa zerado.
      const allDates = (Array.from(new Set(adjustedTransactions.map(t => t.date))) as string[]).sort(byDate);

      // Chegou previsto de uma semana nova (última data mudou)? Período escolhido
      // à mão volta para o automático (segunda da geração → segunda seguinte).
      const lastPrevistoDate = allDates.length ? allDates[allDates.length - 1] : '';
      useEffect(() => {
          if (!lastPrevistoDate) return;
          try {
              const seen = localStorage.getItem('fc_period_last_previsto');
              if (seen && seen !== lastPrevistoDate) { setPeriodStart(''); setPeriodEnd(''); setHideBeforeDate(''); }
              localStorage.setItem('fc_period_last_previsto', lastPrevistoDate);
          } catch { /* ignora */ }
      }, [lastPrevistoDate]);

      // ── PERÍODO EXIBIDO ──────────────────────────────────────────────────
      // Padrão: da SEGUNDA da semana do 1º dia com previsto até a SEGUNDA
      // SEGUINTE (Mon→Mon), mostrando só dias úteis (ex.: 03, 04, 05, 06, 07 e
      // 10/08). O usuário pode ampliar o período pelos campos de data.
      const isoToDate = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
      const dateToISO = (dt: Date) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      const dateToBR = (dt: Date) => `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}/${dt.getFullYear()}`;
      const mondayOnOrBefore = (iso: string) => { const dt = isoToDate(iso); const back = (dt.getDay() === 0 ? 6 : dt.getDay() - 1); dt.setDate(dt.getDate() - back); return dateToISO(dt); };

      const firstISO = allDates.length > 0 ? toISO(allDates[0]) : dateToISO(new Date());
      const defaultStartISO = mondayOnOrBefore(firstISO);
      const defaultEndISO = (() => { const dt = isoToDate(defaultStartISO); dt.setDate(dt.getDate() + 7); return dateToISO(dt); })(); // segunda seguinte
      const startISO = periodStart || defaultStartISO;
      // Fim: usa o escolhido (se válido); senão, uma segunda após o início escolhido; senão o padrão.
      const weekAfter = (iso: string) => { const dt = isoToDate(iso); dt.setDate(dt.getDate() + 7); return dateToISO(dt); };
      const endISO = (periodEnd && periodEnd >= startISO)
          ? periodEnd
          : (periodStart ? weekAfter(startISO) : defaultEndISO);

      const displayDates = (() => {
          const out: string[] = [];
          const dt = isoToDate(startISO);
          const end = isoToDate(endISO);
          let guard = 0;
          while (dt.getTime() <= end.getTime() && guard < 400) {
              const dow = dt.getDay();
              if (dow !== 0 && dow !== 6) out.push(dateToBR(dt));
              dt.setDate(dt.getDate() + 1);
              guard++;
          }
          return out;
      })();

      // Botão "ocultar dia anterior": quando ligado, mostra só o dia corrente
      // (hoje) em diante. O cálculo do saldo continua passando por todos os dias;
      // só a EXIBIÇÃO das colunas anteriores é escondida.
      // Ocultar dias anteriores a uma data escolhida (dentre as do período
      // importado/exibido) — não fica preso a "hoje", o usuário escolhe.
      // Publica o período exibido (o Demonstrativo usa o mesmo início/fim e o
      // mesmo SD Inicial do 1º dia).
      useEffect(() => {
          try { if (displayDates.length) localStorage.setItem('fc_periodo_exibido', JSON.stringify({ inicio: displayDates[0], fim: displayDates[displayDates.length - 1] })); } catch { /* ignora */ }
      }, [displayDates.join('|')]);

      // "Ocultar antes de" fica SALVO (trocar de aba/recarregar não volta para
      // "Mostrar tudo"). Só volta quando o período muda: semana nova importada
      // ou datas do período alteradas.
      const [hideBeforeDate, setHideBeforeDateState] = useState<string>(() => {
          try { return localStorage.getItem('fc_hide_before') || ''; } catch { return ''; }
      });
      const setHideBeforeDate = (v: string) => {
          setHideBeforeDateState(v);
          try { if (v) localStorage.setItem('fc_hide_before', v); else localStorage.removeItem('fc_hide_before'); } catch { /* ignora */ }
      };
      // Dia salvo que não está mais na semana exibida → volta para "Mostrar tudo".
      useEffect(() => {
          if (hideBeforeDate && displayDates.length && !displayDates.includes(hideBeforeDate)) setHideBeforeDate('');
      }, [displayDates.join('|')]);
      const isVisibleIdx = (i: number) => !hideBeforeDate || parseDate(displayDates[i]) >= parseDate(hideBeforeDate);

      // Importação unificada de extratos bancários: aceita vários arquivos de
      // QUALQUER banco de uma vez (misturados). Cada PDF é lido, identificado
      // por assinatura de texto (engines/bankExtratoDetector.ts) e roteado pro
      // parser certo. Pra adicionar um banco novo: só plugar o parser aqui —
      // o botão e a tela não mudam.
      type UnifiedBalance = { bankId: string; companyId: string; saldo: number; dateISO: string; saldoAnterior?: number };
      type UnifiedResult = {
          balances: UnifiedBalance[];
          skippedAccounts: string[];   // contas-caixa auxiliares (Banestes) ou fora do De-Para
          unrecognizedFiles: string[]; // PDFs cujo banco não foi identificado
          precisaExemplo: string[];    // contas com formato ainda não suportado (ex.: CEF com movimento)
      };
      const [extratoResult, setExtratoResult] = useState<UnifiedResult | null>(null);
      const [isImportingExtratos, setIsImportingExtratos] = useState(false);

      const handleImportExtratos = async (e: React.ChangeEvent<HTMLInputElement>) => {
          const files = Array.from(e.target.files || []);
          if (files.length === 0) return;

          setIsImportingExtratos(true);
          try {
              const result: UnifiedResult = { balances: [], skippedAccounts: [], unrecognizedFiles: [], precisaExemplo: [] };

              for (const file of files) {
                  const buf = await file.arrayBuffer();
                  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
                  let fullText = '';
                  for (let i = 1; i <= doc.numPages; i++) {
                      const page = await doc.getPage(i);
                      const content = await page.getTextContent();
                      fullText += content.items.map((it: any) => it.str).join('\n') + '\n';
                  }

                  const bank = detectBank(fullText);
                  if (bank === 'BANESTES') {
                      const r = parseBanestesExtrato(fullText);
                      // Cada saldo herda a data DAQUELE extrato — bancos diferentes no
                      // mesmo lote podem ter fechado em dias diferentes.
                      if (r.dateISO) {
                          r.balances.forEach(b => result.balances.push({ bankId: 'BANESTES', companyId: b.companyId, saldo: b.saldo, dateISO: r.dateISO! }));
                      }
                      result.skippedAccounts.push(...r.skippedAccounts);
                  } else if (bank === 'BB') {
                      const r = parseBBExtrato(fullText);
                      if (r.dateISO && r.balance) {
                          result.balances.push({ bankId: 'BB', companyId: r.balance.companyId, saldo: r.balance.saldo, dateISO: r.dateISO });
                      }
                      if (r.contaNaoMapeada) result.skippedAccounts.push(r.contaNaoMapeada);
                  } else if (bank === 'CEF') {
                      const r = parseCEFExtrato(fullText);
                      if (r.dateISO && r.balance) {
                          result.balances.push({ bankId: 'CEF', companyId: r.balance.companyId, saldo: r.balance.saldo, dateISO: r.dateISO });
                      }
                      if (r.cnpjNaoMapeado) result.skippedAccounts.push(r.cnpjNaoMapeado);
                      if (r.precisaExemploComMovimento) result.precisaExemplo.push(`${file.name} (CEF — saldo não encontrado no formato esperado)`);
                  } else if (bank === 'ITAU') {
                      const r = parseItauExtrato(fullText);
                      if (r.dateISO && r.balance) {
                          result.balances.push({ bankId: 'ITAU', companyId: r.balance.companyId, saldo: r.balance.saldo, dateISO: r.dateISO });
                      }
                      if (r.cnpjNaoMapeado) result.skippedAccounts.push(r.cnpjNaoMapeado);
                  } else if (bank === 'SICOOB') {
                      const r = parseSicoobExtrato(fullText);
                      if (r.dateISO && r.balance) {
                          result.balances.push({ bankId: 'SICOOB', companyId: r.balance.companyId, saldo: r.balance.saldo, dateISO: r.dateISO });
                      }
                      if (r.contaNaoMapeada) result.skippedAccounts.push(r.contaNaoMapeada);
                  } else {
                      result.unrecognizedFiles.push(file.name);
                  }
              }

              // REGRA: o saldo do extrato de um dia D entra como SD INICIAL do
              // DIA ÚTIL SEGUINTE (D+1). Ex.: extrato de 05/08 → SD Inicial de
              // 06/08 = saldo do extrato. Gravamos direto no dia seguinte
              // (sim_sd_ini) e também o fechamento do dia (sim_close), que serve
              // de semente pra cadeia dos dias posteriores.
              const nextBusinessDayBR = (iso: string): string => {
                  const [y, m, d] = iso.split('-').map(Number);
                  const dt = new Date(y, m - 1, d);
                  do { dt.setDate(dt.getDate() + 1); } while (dt.getDay() === 0 || dt.getDay() === 6);
                  return `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}/${dt.getFullYear()}`;
              };
              result.balances.forEach(b => {
                  const alvo = nextBusinessDayBR(b.dateISO);
                  (b as any).targetBR = alvo;   // para o aviso mostrar a coluna certa de cada extrato
                  onManualValueChange(`sim_close_${b.companyId}_${b.bankId}_${b.dateISO}`, b.saldo);
                  onManualValueChange(`sim_sd_ini_${b.companyId}_${b.bankId}_${alvo}`, b.saldo);
                  onManualValueChange(`sim_sd_src_${b.companyId}_${b.bankId}_${alvo}`, 1);   // origem: EXTRATO
                  // O extrato é o saldo real mais recente: SD Iniciais fixos de dias
                  // POSTERIORES deste banco (digitados ou congelados) saem, e a corrente
                  // volta a ser automática a partir do extrato.
                  const alvoTs = parseDate(alvo);
                  const prefixo = `sim_sd_ini_${b.companyId}_${b.bankId}_`;
                  Object.keys(dfcManualValues || {}).forEach(k => {
                      if (!k.startsWith(prefixo)) return;
                      const dia = k.slice(prefixo.length);
                      if (/^\d{2}\/\d{2}\/\d{4}$/.test(dia) && parseDate(dia) > alvoTs) {
                          (onManualValueChange as any)(k, undefined);
                          (onManualValueChange as any)(`sim_sd_src_${b.companyId}_${b.bankId}_${dia}`, undefined);
                      }
                  });
              });
              setExtratoResult(result);
          } catch (err) {
              alert('Não foi possível ler um dos PDFs. Confira se são extratos bancários válidos.');
              console.error(err);
          } finally {
              setIsImportingExtratos(false);
              e.target.value = '';
          }
      };

      const COMPANIES = [
          { id: '1', name: 'S.A. A GAZETA' },
          { id: '2', name: 'TV GAZETA' },
          { id: '3', name: 'TV CACHOEIRO' },
          { id: '4', name: 'TV NORTE' },
          { id: '5', name: 'RD MIX' },
          { id: '6', name: 'FM 102' },
          { id: '14', name: 'VÍDEO' },
          { id: '17', name: 'DIFUSORA' },
          { id: '18', name: 'CIDADÃ' },
          { id: '22', name: 'FM LINHARES' },
          { id: '23', name: 'RD N. GERAÇÃO' }
      ];

      // BANKS_MAPPING importado de utils/finance.ts

      const getDailyTotal = (compId: string, type: TransactionType, date: string) => {
          const companyDef = COMPANIES.find(c => c.id === compId);
          const fCompId = String(compId).replace(/^0+/, '').trim();
          const fCompName = companyDef ? companyDef.name.toUpperCase() : '';

          return adjustedTransactions
            .filter(t => {
                if (t.type !== type || t.date !== date) return false;

                const tComp = String(t.companyCode || '').trim().toUpperCase();
                const tCompAsId = tComp.replace(/^0+/, '');

                // Match by ID (Normalizado)
                if (tCompAsId === fCompId) return true;

                // Match by Name (Ex: "TV GAZETA" === "TV GAZETA")
                if (fCompName && tComp === fCompName) return true;
                
                return false;
            })
            .reduce((acc, t) => acc + t.value, 0);
      };

      const OTHER_BANKS_KEYWORDS = ['BB', 'BRASIL', 'ITAU', 'CEF', 'CAIXA', 'SICOOB', 'SANTANDER', 'BRADESCO', 'SAFRA', 'BTG', 'VOTORANTIM', 'DAYCOVAL', 'BANCO DO BRASIL'];

      const getBankTotal = (compId: string, bankId: string, type: TransactionType, date: string) => {
          const companyDef = COMPANIES.find(c => c.id === compId);
          const fCompId = String(compId).replace(/^0+/, '').trim();
          const fCompName = companyDef ? companyDef.name.toUpperCase() : '';

          return adjustedTransactions
            .filter(t => {
                if (t.type !== type || t.date !== date) return false;

                // Filtro de Empresa (Igual ao getDailyTotal)
                const tComp = String(t.companyCode || '').trim().toUpperCase();
                const tCompAsId = tComp.replace(/^0+/, '');
                const isSameCompany = (tCompAsId === fCompId) || (fCompName && tComp === fCompName);
                
                if (!isSameCompany) return false;
                
                // Lógica de Banco
                const bankName = bankId.toUpperCase();
                const supplier = (t.supplier || '').toUpperCase();
                const desc = (t.description || '').toUpperCase();
                const accName = (t.accountName || '').toUpperCase();
                const text = `${supplier} ${desc} ${accName}`;

                // Se for BANESTES, assume como padrão se não houver menção a outros bancos
                if (bankName.includes('BANESTES')) {
                    // Se tiver explicitamente BANESTES, pega
                    if (text.includes('BANESTES')) return true;
                    
                    // Se NÃO tiver menção a nenhum outro banco conhecido, assume Banestes (Default)
                    const hasOtherBank = OTHER_BANKS_KEYWORDS.some(other => text.includes(other));
                    if (!hasOtherBank) return true;

                    return false;
                }

                // Para outros bancos, exige match explícito
                return text.includes(bankName);
            })
            .reduce((acc, t) => acc + t.value, 0);
      };

      // Helper to calculate Row Data on the fly
      const calculateRowData = (storageId: string, compId: string, bankId: string | null) => {
          // Saldo de abertura do PRIMEIRO dia exibido: SÓ o extrato importado
          // (ou o valor digitado) daquele dia — sim_sd_ini, tratado abaixo.
          // Sem extrato, o banco começa ZERADO: não herda fechamento de dias
          // anteriores (extratos velhos/saldos simulados de outra semana).
          // Do 2º dia em diante segue encadeando o SD Final do dia anterior.
          let currentBalance = 0;

          // Data do dia exibido ANTERIOR (para buscar o fechamento real dele).
          let prevDisplayISO: string | null = null;

          return displayDates.map((date: string) => {
              const pagtos = bankId 
                ? getBankTotal(compId, bankId, TransactionType.PAYABLE, date) 
                : getDailyTotal(compId, TransactionType.PAYABLE, date);
                
              const receb = bankId 
                ? getBankTotal(compId, bankId, TransactionType.RECEIVABLE, date) 
                : getDailyTotal(compId, TransactionType.RECEIVABLE, date);
              
              const keySdInicial = `sim_sd_ini_${storageId}_${date}`;
              const keyResg = `sim_resg_${storageId}_${date}`;
              const keyTransf = `sim_transf_${storageId}_${date}`;
              
              const manualSdIni = dfcManualValues?.[keySdInicial];

              // FECHAMENTO REAL do dia ANTERIOR (extrato importado): quando existe,
              // ele MANDA no SD Inicial deste dia, sobrepondo o saldo simulado
              // encadeado. É isso que faz "extrato do dia D → SD Inicial de D+1"
              // valer para TODOS os dias (não só o primeiro): ex.: extrato de
              // 04/08 (fechamento 70.512,72) vira o SD Inicial de 05/08; extrato
              // de 05/08 (fechamento 21.922,91) vira o SD Inicial de 06/08.
              // Simulação de recebimento ligada: NÃO usa o fechamento gravado do dia
              // anterior (ele é o saldo real calculado, gravado sem a simulação) —
              // senão a redução do recebimento não passaria para o dia seguinte.
              // Fechamento de EXTRATO continua valendo: a importação já grava o
              // SD Inicial do dia seguinte (sim_sd_ini_, prioridade 1 abaixo).
              const realPrevClose = prevDisplayISO && !isSimulacaoAtiva()
                ? dfcManualValues?.[`sim_close_${storageId}_${prevDisplayISO}`]
                : undefined;

              // Prioridade: (1) valor digitado à mão; (2) fechamento real do dia
              // anterior; (3) saldo simulado encadeado.
              const sdInicial = (manualSdIni !== undefined && !Number.isNaN(manualSdIni))
                ? manualSdIni
                : (realPrevClose !== undefined && !Number.isNaN(realPrevClose))
                  ? realPrevClose
                  : currentBalance;
              
              const resg = dfcManualValues?.[keyResg] || 0;
              const transf = dfcManualValues?.[keyTransf] || 0;
              
              const sdParcial = sdInicial - pagtos + resg + transf;
              const sdFinal = sdParcial + receb;
              
              currentBalance = sdFinal;
              prevDisplayISO = toISO(date);
              
              return { 
                  date, 
                  sdInicial, 
                  pagtos, 
                  resg, 
                  transf, 
                  sdParcial, 
                  receb, 
                  sdFinal, 
                  keySdInicial,
                  keyResg, 
                  keyTransf 
              };
          });
      };
      
      const structuredData = useMemo(() => COMPANIES.map(c => {
          const specificBanks = BANKS_MAPPING[c.id] || [];
          const bankRows = specificBanks.map(b => ({
              bank: b,
              days: calculateRowData(`${c.id}_${b.id}`, c.id, b.id)
          }));

          // CORREÇÃO: A linha da empresa agora é a somatória exata das linhas dos seus bancos
          const companyRow = displayDates.map((date, i) => {
              let sumSdInicial = 0;
              let sumPagtos = 0;
              let sumResg = 0;
              let sumTransf = 0;
              let sumSdParcial = 0;
              let sumReceb = 0;
              let sumSdFinal = 0;

              bankRows.forEach(br => {
                  const d = br.days[i];
                  sumSdInicial += d.sdInicial;
                  sumPagtos += d.pagtos;
                  sumResg += d.resg;
                  sumTransf += d.transf;
                  sumSdParcial += d.sdParcial;
                  sumReceb += d.receb;
                  sumSdFinal += d.sdFinal;
              });

              return {
                  date,
                  sdInicial: sumSdInicial,
                  pagtos: sumPagtos,
                  resg: sumResg,
                  transf: sumTransf,
                  sdParcial: sumSdParcial,
                  receb: sumReceb,
                  sdFinal: sumSdFinal,
                  keySdInicial: `sim_sd_ini_${c.id}_${date}`,
                  keyResg: `sim_resg_${c.id}_${date}`,
                  keyTransf: `sim_transf_${c.id}_${date}`
              };
          });

          return { entity: c, days: companyRow, banks: bankRows };
      }), [COMPANIES, BANKS_MAPPING, calculateRowData, displayDates]);

      // Persiste o fechamento (sdFinal) de cada dia por data e banco. É o que
      // permite a próxima janela (ex.: semana seguinte) herdar o saldo do último
      // dia útil mesmo quando os lançamentos daquele dia já saíram da tela.
      // Guarda contra regravação: só escreve quando o valor realmente muda.
      useEffect(() => {
          if (!onManualValueChange) return;
          // Simulação de recebimento ligada: NÃO grava fechamentos simulados
          // (senão a semana seguinte herdaria um saldo que não é real).
          if (isSimulacaoAtiva()) return;
          structuredData.forEach(comp => {
              comp.banks.forEach(br => {
                  const storageId = `${comp.entity.id}_${br.bank.id}`;
                  br.days.forEach((d: any) => {
                      if (!Number.isFinite(d.sdFinal)) return;
                      const key = `sim_close_${storageId}_${toISO(d.date)}`;
                      const stored = dfcManualValues?.[key];
                      if (stored === undefined || Math.abs(stored - d.sdFinal) > 0.005) {
                          onManualValueChange(key, d.sdFinal);
                      }
                  });
              });
          });
      }, [structuredData, dfcManualValues, onManualValueChange]);

      // Totals
      const companyTotals = useMemo(() => {
          const calculateTotals = (rows: { days: any[] }[]) => {
              return displayDates.map((date: string, i) => {
                  let t = { sumInicial: 0, sumPagtos: 0, sumResg: 0, sumTransf: 0, sumParcial: 0, sumReceb: 0, sumFinal: 0 };
                  rows.forEach(r => {
                      const d = r.days[i];
                      t.sumInicial += d.sdInicial;
                      t.sumPagtos += d.pagtos;
                      t.sumResg += d.resg;
                      t.sumTransf += d.transf;
                      t.sumParcial += d.sdParcial;
                      t.sumReceb += d.receb;
                      t.sumFinal += d.sdFinal;
                  });
                  return t;
              });
          };

          const allCompanyRows = structuredData.map(s => ({ days: s.days }));
          return calculateTotals(allCompanyRows);
      }, [displayDates, structuredData]);

      // Avisos de saldo negativo: para cada empresa/dia visível com SD Final < 0,
      // sugere resgate de aplicação (se a empresa tem saldo disponível) ou aporte
      // (se não tem, ou o saldo em aplicações não cobre o déficit).
      const latestApplicationSnapshot = applicationSnapshots[applicationSnapshots.length - 1] ?? null;
      // Posição ATUAL das aplicações por empresa (aba Aplicações, inclui as
      // lançadas à mão). A foto da importação fica só como reserva.
      const aplicAtualPorEmpresa = useMemo(() => {
          const m: Record<string, number> = {};
          transactions.forEach(t => {
              if (t.type !== TransactionType.APPLICATION) return;
              const c = String(t.companyCode ?? '').trim().replace(/^0+(?=\d)/, '');
              m[c] = (m[c] || 0) + (Number(t.value) || 0);
          });
          return m;
      }, [transactions]);

      // Data do extrato importado mais recente (maior data entre todas as chaves
      // sim_close_ gravadas por qualquer banco/empresa). Dias ANTERIORES a essa
      // data são dado velho de teste/simulação manual — não fazem sentido pra
      // alertar de saldo negativo, já que não vieram de extrato real nenhum.
      // Último dia com SD Inicial REAL (extrato importado/digitado). Antes usava os
      // fechamentos "sim_close", que o próprio FC grava para TODOS os dias — a data
      // virava o último dia do período e só ele era avisado.
      const latestImportedDateISO = useMemo(() => {
          let max: string | null = null;
          Object.keys(dfcManualValues || {}).forEach(key => {
              if (!key.startsWith('sim_sd_ini_')) return;
              const br = key.split('_').pop() || '';
              const m = br.match(/^(\d{2})\/(\d{2})\/(\d{4})$/); if (!m) return;
              const iso = `${m[3]}-${m[2]}-${m[1]}`;
              if (!max || iso > max) max = iso;
          });
          return max;
      }, [dfcManualValues]);

      // Consulta prévia + BLOQUEIO do resgate: simula a mudança e, se o fundo de
      // origem não tiver saldo importado para cobrir os resgates, recusa e avisa.
      // Só barra quando o resgate AUMENTA (diminuir/zerar sempre é permitido,
      // para conseguir corrigir um valor já lançado).
      const resgateAllowed = (
          companyId: string, companyName: string, fund: 'btg' | 'banestes',
          change: Record<string, number>, oldValue: number, newValue: number,
          silent = false,
      ): boolean => {
          if (!(newValue > 0) || newValue <= oldValue) return true;
          const chk = checkResgateSaldo(transactions, { ...(dfcManualValues || {}), ...change }, companyId, fund);
          if (chk.status === 'ok') return true;
          if (silent) return false;
          const motivo = chk.status === 'insuficiente'
              ? `${chk.fundo} importado: ${fmtBRL0(chk.saldo)}\nResgates com este lançamento: ${fmtBRL0(chk.lancado)}\nFalta: ${fmtBRL0(chk.falta)}`
              : `Não há ${chk.fundo} desta empresa na base de Aplicações importada.`;
          alert(`RESGATE NÃO PERMITIDO — ${companyName}\n\n${motivo}\n\nAjuste o valor, troque a aplicação (BTG/BAN) ou importe a base de Aplicações atualizada em Cadastro e Lançamento.`);
          return false;
      };

      // ── Indicação de MÚTUO na coluna Transf ──────────────────────────────────
      // Por dia: empresa com Transf líquido NEGATIVO cede (empresta/paga) e com
      // POSITIVO recebe. Transferência entre bancos da mesma empresa soma zero
      // e aparece como "INTERNA".
      const SIGLA_CIA: Record<string, string> = { '1': 'S/A', '2': 'TVG', '3': 'TVC', '4': 'TVN', '5': 'MIX', '6': 'FM 102', '14': 'VÍDEO', '17': 'DIFUSORA', '18': 'CIDADÃ', '22': 'FM LINH.', '23': 'N. GERAÇÃO' };
      const siglaCia = (id: string) => SIGLA_CIA[String(id).replace(/^0+(?=\d)/, '')] || `Emp ${id}`;
      const [movs, setMovs] = useMovimentosTransf();
      // Contrapartes REAIS de cada empresa/dia, a partir dos mútuos lançados no
      // procedimento "Lançar transferência / mútuo" (quem paga e quem recebe).
      const partesMov = useMemo(() => {
          const norm = (c: string) => String(c).replace(/^0+(?=\d)/, '');
          const out: Record<string, { de: string[]; para: string[] }> = {};
          const add = (lista: string[], s: string) => { if (!lista.includes(s)) lista.push(s); };
          movs.forEach(x => {
              if (x.tipo !== 'MUTUO' || !x.valor) return;
              const o = (out[`${norm(x.origemCia)}|${x.date}`] ||= { de: [], para: [] });
              const d = (out[`${norm(x.destinoCia)}|${x.date}`] ||= { de: [], para: [] });
              add(o.para, siglaCia(x.destinoCia));
              add(d.de, siglaCia(x.origemCia));
          });
          return out;
      }, [movs]);
      const mutuoInfo = useMemo(() => {
          const porDia: Record<string, Record<string, number>> = {};
          Object.entries(dfcManualValues || {}).forEach(([k, v]) => {
              const n = Number(v) || 0; if (!n || !k.startsWith('sim_transf_')) return;
              const rest = k.slice('sim_transf_'.length);
              const i1 = rest.indexOf('_'), i2 = rest.indexOf('_', i1 + 1);
              if (i1 < 0 || i2 < 0) return;
              const cid = rest.slice(0, i1).replace(/^0+(?=\d)/, ''), date = rest.slice(i2 + 1);
              (porDia[date] ||= {})[cid] = ((porDia[date] || {})[cid] || 0) + n;
          });
          const fmt = (v: number) => Math.abs(v).toLocaleString('pt-BR', { maximumFractionDigits: 0 });
          const out: Record<string, { tag: string; title: string; tipo: 'cede' | 'recebe' | 'interna' }> = {};
          Object.entries(porDia).forEach(([date, cias]) => {
              const cedem = Object.entries(cias).filter(([, v]) => Math.round(v) < 0);
              const recebem = Object.entries(cias).filter(([, v]) => Math.round(v) > 0);
              Object.entries(cias).forEach(([cid, v]) => {
                  const key = `${cid}|${date}`;
                  const pm = partesMov[key];
                  if (pm && Math.round(v) !== 0) {
                      // Há mútuo lançado: mostra as contrapartes reais (não deduz pelo saldo líquido do dia)
                      const partes = [pm.de.length ? `← ${pm.de.join(', ')}` : '', pm.para.length ? `→ ${pm.para.join(', ')}` : ''].filter(Boolean);
                      const tt = [pm.de.length ? `recebe de ${pm.de.join(', ')}` : '', pm.para.length ? `paga para ${pm.para.join(', ')}` : ''].filter(Boolean).join(' e ');
                      out[key] = { tipo: Math.round(v) < 0 ? 'cede' : 'recebe', tag: `MÚTUO ${partes.join(' · ')}`, title: `${siglaCia(cid)} ${tt} por mútuo — líquido do dia R$ ${fmt(v)}${Math.round(v) < 0 ? ' (saída)' : ' (entrada)'}` };
                      return;
                  }
                  if (Math.round(v) < 0) {
                      const p = recebem.map(([c]) => siglaCia(c));
                      out[key] = { tipo: 'cede', tag: `MÚTUO → ${p.join(', ') || '?'}`, title: `${siglaCia(cid)} empresta/paga R$ ${fmt(v)} por mútuo${p.length ? ' para ' + p.join(', ') : ' (falta lançar quem recebe)'}` };
                  } else if (Math.round(v) > 0) {
                      const p = cedem.map(([c]) => siglaCia(c));
                      out[key] = { tipo: 'recebe', tag: `MÚTUO ← ${p.join(', ') || '?'}`, title: `${siglaCia(cid)} recebe R$ ${fmt(v)} por mútuo${p.length ? ' de ' + p.join(', ') : ' (falta lançar quem cede)'}` };
                  } else {
                      out[key] = { tipo: 'interna', tag: 'INTERNA', title: 'Transferência entre bancos da própria empresa (soma zero)' };
                  }
              });
          });
          return out;
      }, [dfcManualValues, partesMov]);
      // ── Movimentos lançados (transferência/mútuo) ─────────────────────────────
      const [movModal, setMovModal] = useState<{ aberto: boolean; data?: string; filtro?: { cia: string; banco: string } | null }>({ aberto: false });
      const aplicarDeltas = (deltas: Record<string, number>) => {
          Object.entries(deltas).forEach(([k, d]) => {
              if (!d || !onManualValueChange) return;
              onManualValueChange(k, Math.round(((Number((dfcManualValues || {})[k]) || 0) + d) * 100) / 100);
          });
      };
      const somarDeltas = (...ds: Record<string, number>[]) => ds.reduce((acc, d) => { Object.entries(d).forEach(([k, v]) => { acc[k] = (acc[k] || 0) + v; }); return acc; }, {} as Record<string, number>);
      const salvarMov = (novo: MovimentoTransf, antigo: MovimentoTransf | null) => {
          aplicarDeltas(somarDeltas(antigo ? deltasDe(antigo, -1) : {}, deltasDe(novo, 1)));
          setMovs(prev => antigo ? prev.map(m => m.id === antigo.id ? novo : m) : [...prev, novo]);
      };
      const excluirMov = (m: MovimentoTransf) => { aplicarDeltas(deltasDe(m, -1)); setMovs(prev => prev.filter(x => x.id !== m.id)); };
      const somaTransfDoDia = (date: string) => Object.entries(dfcManualValues || {}).reduce((a, [k, v]) => a + (k.startsWith('sim_transf_') && k.endsWith(`_${date}`) ? (Number(v) || 0) : 0), 0);
      // etiquetas por banco/dia a partir dos movimentos
      const movsPorCelula = useMemo(() => {
          const m: Record<string, { txt: string; tipo: 'cede' | 'recebe' | 'interna'; valor: number }[]> = {};
          const fmtV = (v: number) => Math.round(v).toLocaleString('pt-BR');
          movs.forEach(x => {
              const o = `${x.origemCia}|${x.origemBanco}|${x.date}`, d = `${x.destinoCia}|${x.destinoBanco}|${x.date}`;
              if (x.tipo === 'MUTUO') {
                  (m[o] ||= []).push({ tipo: 'cede', valor: -x.valor, txt: `MÚTUO → ${siglaMov(x.destinoCia)} ${fmtV(x.valor)}` });
                  (m[d] ||= []).push({ tipo: 'recebe', valor: x.valor, txt: `MÚTUO ← ${siglaMov(x.origemCia)} ${fmtV(x.valor)}` });
              } else {
                  (m[o] ||= []).push({ tipo: 'interna', valor: -x.valor, txt: `INTERNA → ${x.destinoBanco} ${fmtV(x.valor)}` });
                  (m[d] ||= []).push({ tipo: 'interna', valor: x.valor, txt: `INTERNA ← ${x.origemBanco} ${fmtV(x.valor)}` });
              }
          });
          return m;
      }, [movs]);

      const tagMutuo = (info?: { tag: string; title: string; tipo: string }) => !info ? null : (
          <span title={info.title} className={`block mx-auto mt-0.5 w-fit px-1 rounded text-[7px] font-extrabold leading-[11px] whitespace-nowrap ${info.tipo === 'cede' ? 'bg-rose-600/80 text-white' : info.tipo === 'recebe' ? 'bg-emerald-600/80 text-white' : 'bg-slate-600/80 text-slate-100'}`}>{info.tag}</span>
      );

      // Resgates lançados que o fundo de origem NÃO cobre (por empresa e fundo).
      const resgAlerts = useMemo(() => {
          const out: { companyName: string; chk: ResgCheck }[] = [];
          COMPANIES.forEach(co => {
              (['btg', 'banestes'] as const).forEach(f => {
                  const chk = checkResgateSaldo(transactions, dfcManualValues || {}, co.id, f);
                  if (chk.lancado > 0 && chk.status !== 'ok') out.push({ companyName: co.name, chk });
              });
          });
          return out;
      }, [transactions, dfcManualValues]);

      // Aviso DIA A DIA POR CONTA BANCÁRIA: em cada dia em que o SD Final de um
      // banco fica negativo, diz quanto resgatar NAQUELE dia para essa conta.
      // Não compensa com saldo de outro banco da mesma empresa (regra da
      // tesouraria: cobre sempre com resgate do CDB Banestes ou do Fundo BTG,
      // não com transferência entre bancos). Um resgate num dia também cobre os
      // dias seguintes da mesma conta, então cada aviso pede só o que falta.
      // O disponível de cada fundo é o mesmo da consulta prévia/bloqueio do
      // resgate (saldo importado − resgates já lançados no FC Diário).
      const negativeWarnings = useMemo(() => {
          const warnings: { companyId: string; companyName: string; bankId: string; date: string; deficit: number; aplicacaoDisponivel: number; necessidade: number; acumulado: number; fundo: 'btg' | 'banestes' | null; dispFundo: number; }[] = [];
          const minTime = latestImportedDateISO
              ? (() => { const [y, m, d] = latestImportedDateISO.split('-').map(Number); return new Date(y, m - 1, d).getTime(); })()
              : null;
          structuredData.forEach(s => {
              const imp = calcAplicSaldoImportado(transactions, s.entity.id);
              const lanc = calcResgAplicByFund(s.entity.id, dfcManualValues || {});
              // Disponível por fundo, consumido à medida que os avisos sugerem resgates.
              const disp = { btg: imp.btg - lanc.btg, banestes: imp.banestes - lanc.banestes };
              const coberto: Record<string, number> = {};   // por banco: déficit já coberto antes
              displayDates.forEach((date, i) => {
                  if (!isVisibleIdx(i)) return;
                  if (minTime !== null && parseDate(date) < minTime) return; // dia anterior ao último extrato importado — ignora
                  (s.banks || []).forEach(b => {
                      const bankId = b.bank.id;
                      const sdFinal = b.days[i]?.sdFinal;
                      if (typeof sdFinal !== 'number' || sdFinal >= -0.5) return;
                      const deficit = Math.abs(sdFinal);
                      const jaCoberto = coberto[bankId] || 0;
                      if (deficit <= jaCoberto + 0.5) return;           // já coberto pelo resgate sugerido antes
                      const necessidade = deficit - jaCoberto;
                      // Fundo sugerido: o "próprio" da conta primeiro (Banestes → CDB
                      // Banestes; demais → Fundo BTG); se não cobre, o que cobrir; se
                      // nenhum cobre sozinho, o de maior saldo.
                      const ordem: ('btg' | 'banestes')[] = bankId === 'BANESTES' ? ['banestes', 'btg'] : ['btg', 'banestes'];
                      const livre = (f: 'btg' | 'banestes') => Math.max(0, disp[f]);
                      let fundo: 'btg' | 'banestes' | null = ordem.find(f => livre(f) >= necessidade - 0.5) ?? null;
                      if (!fundo) {
                          const maior = ordem.reduce((x, y) => (livre(y) > livre(x) ? y : x));
                          fundo = livre(maior) > 0.5 ? maior : null;
                      }
                      const dispFundo = fundo ? livre(fundo) : 0;
                      warnings.push({
                          companyId: s.entity.id, companyName: s.entity.name, bankId, date,
                          deficit, necessidade, acumulado: deficit,
                          aplicacaoDisponivel: livre('btg') + livre('banestes'),
                          fundo, dispFundo,
                      });
                      if (fundo) disp[fundo] -= Math.min(necessidade, dispFundo);
                      coberto[bankId] = deficit;
                  });
              });
          });
          warnings.sort((a, b) => parseDate(a.date) - parseDate(b.date) || a.companyName.localeCompare(b.companyName));
          return warnings;
          // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [structuredData, displayDates, hideBeforeDate, transactions, latestImportedDateISO, dfcManualValues]);

      // Publica a NECESSIDADE TOTAL de resgate do período (soma dos avisos), para o
      // Demonstrativo mostrar no 1º dia da DFC.
      useEffect(() => {
          try {
              const porEmp: Record<string, number> = {}; let falta = 0;
              const dispPorEmp: Record<string, number> = {};
              negativeWarnings.forEach(w => {
                  porEmp[w.companyName] = (porEmp[w.companyName] || 0) + w.necessidade;
                  if (dispPorEmp[w.companyName] === undefined) dispPorEmp[w.companyName] = Math.max(0, w.aplicacaoDisponivel);
              });
              Object.entries(porEmp).forEach(([n, v]) => { falta += Math.max(0, v - (dispPorEmp[n] || 0)); });
              const total = Object.values(porEmp).reduce((a, b) => a + b, 0);
              // Com simulação ligada grava em chave separada (com o %), para o
              // Demonstrativo usar a necessidade simulada só enquanto ela estiver ligada.
              const simPct = getSimulacaoPct();
              localStorage.setItem(simPct !== null ? 'fc_necessidades_sim' : 'fc_necessidades', JSON.stringify({
                  simPct,
                  inicio: displayDates[0] || '', total: Math.round(total), falta: Math.round(falta),
                  disponivelTotal: Math.round(Object.values(dispPorEmp).reduce((a, b) => a + b, 0)),
                  porEmpresa: Object.entries(porEmp).sort((a, b) => b[1] - a[1]).map(([n, v]) => [n, Math.round(v)]),
              }));
          } catch { /* ignora */ }
      }, [negativeWarnings, displayDates.join('|')]);

      return (
         <div className="bg-slate-900 rounded-xl shadow-lg border border-slate-800 overflow-hidden flex flex-col h-full animate-fadeIn">
             {/* Header Toolbar — padronizado: linha 1 = título + filtros; linha 2 = ações.
                 Todos os controles com a mesma altura (h-7), mesma fonte e mesmo raio.
                 Ação principal sólida (Importar), secundárias contornadas, e as de
                 limpeza agrupadas à direita, separadas das demais. */}
             {(() => {
                 const BTN = 'inline-flex items-center gap-1.5 h-7 px-3 rounded-md text-[10px] font-bold uppercase tracking-wide border transition-colors whitespace-nowrap';
                 const BTN_SEC = `${BTN} bg-slate-900 text-slate-200 border-slate-600 hover:border-indigo-400 hover:text-white`;
                 const CAMPO = 'h-7 px-2 rounded-md text-[10px] font-bold bg-slate-900 text-slate-200 border border-slate-600 focus:outline-none focus:border-indigo-400';
                 const ROTULO = 'inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-slate-400';
                 return (
             <div className="px-3 py-2 bg-slate-800 border-b border-slate-700 flex flex-col gap-2">
                 {/* Linha 1 — título e filtros do período */}
                 <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                     <h2 className="text-xs font-bold uppercase tracking-wide text-slate-200 flex items-center gap-2 shrink-0">
                         <Calculator className="w-4 h-4 text-indigo-400" />
                         Fluxo de Caixa - Simulação Diária
                     </h2>
                     <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                         <div className="flex items-center gap-1.5">
                             <span className={ROTULO}><CalendarDays className="w-3 h-3" />Período</span>
                             <input
                                 type="date"
                                 value={startISO}
                                 onChange={e => { setPeriodStart(e.target.value); setHideBeforeDate(''); }}
                                 className={CAMPO}
                                 title="Data inicial do período exibido (padrão: segunda-feira)"
                             />
                             <span className="text-[10px] font-bold uppercase text-slate-500">até</span>
                             <input
                                 type="date"
                                 value={endISO}
                                 onChange={e => { setPeriodEnd(e.target.value); setHideBeforeDate(''); }}
                                 className={CAMPO}
                                 title="Data final do período exibido (padrão: segunda seguinte). Amplie para ver um período maior."
                             />
                             {(periodStart || periodEnd) && (
                                 <button
                                     onClick={() => { setPeriodStart(''); setPeriodEnd(''); setHideBeforeDate(''); }}
                                     className={BTN_SEC}
                                     title="Voltar para a semana padrão (segunda a segunda)"
                                 >
                                     <RotateCcw className="w-3 h-3" />
                                     Semana
                                 </button>
                             )}
                         </div>
                         <div className="flex items-center gap-1.5">
                             <span className={ROTULO}><EyeOff className="w-3 h-3" />Ocultar antes de</span>
                             <select
                                 value={hideBeforeDate}
                                 onChange={e => setHideBeforeDate(e.target.value)}
                                 className={`${CAMPO} ${hideBeforeDate ? '!bg-indigo-600 !text-white !border-indigo-500' : ''}`}
                                 title="Oculta as colunas de dias anteriores à data escolhida (dentre as do período importado)"
                             >
                                 <option value="">Mostrar tudo</option>
                                 {displayDates.map(d => (
                                     <option key={d} value={d}>{d}</option>
                                 ))}
                             </select>
                         </div>
                     </div>
                 </div>

                 {/* Linha 2 — ações */}
                 <div className="flex flex-wrap items-center gap-2">
                     <label
                         className={`${BTN} ${
                             isImportingExtratos ? 'bg-slate-700 text-slate-500 border-slate-600 cursor-wait'
                             : 'bg-emerald-600 text-white border-emerald-500 hover:bg-emerald-500 cursor-pointer'
                         }`}
                     >
                         <Upload className="w-3 h-3" />
                         {isImportingExtratos ? 'Lendo extratos...' : 'Importar Extratos Bancários'}
                         <input
                             type="file"
                             accept="application/pdf"
                             multiple
                             className="hidden"
                             disabled={isImportingExtratos}
                             onChange={handleImportExtratos}
                             title="Selecione os PDFs de qualquer banco (Banestes, BB...) — o sistema identifica sozinho de qual banco é cada um e a data de dentro do próprio PDF"
                         />
                     </label>
                     <button
                         onClick={() => setMovModal({ aberto: true, data: displayDates.find(d => !hideBeforeDate || parseDate(d) >= parseDate(hideBeforeDate)) || displayDates[0], filtro: null })}
                         className={BTN_SEC}
                         title="Lança mútuo entre empresas ou transferência entre bancos — preenche as duas pontas da coluna Transf"
                     >
                         <ArrowLeftRight className="w-3 h-3 text-violet-400" />
                         Lançar transferência / mútuo
                     </button>

                     {/* Limpezas — à direita, separadas das ações do dia a dia */}
                     <div className="flex flex-wrap items-center gap-2 ml-auto">
                         {onClearBankExtracts && Object.keys(dfcManualValues || {}).some(k => k.startsWith('sim_close_') || k.startsWith('sim_sd_ini_')) && (
                             <button
                                 onClick={onClearBankExtracts}
                                 className={`${BTN} bg-slate-900 text-slate-400 border-slate-600 hover:text-rose-400 hover:border-rose-700`}
                                 title="Limpa os saldos de extratos já importados (não afeta o Resg Aplic digitado manualmente)"
                             >
                                 <Trash2 className="w-3 h-3" />
                                 Limpar Extratos
                             </button>
                         )}
                         {/* TESTE — remover antes de produção (pedido do usuário). */}
                         {onTestWipeAll && (
                             <button
                                 onClick={onTestWipeAll}
                                 className={`${BTN} bg-slate-900 text-amber-400 border-amber-700/70 hover:bg-amber-950/60 hover:border-amber-500`}
                                 title="[TESTE] Apaga tudo direto no banco local (IndexedDB), sem esperar o salvamento automático"
                             >
                                 <Trash2 className="w-3 h-3" />
                                 Teste: Limpar Tudo
                             </button>
                         )}
                     </div>
                 </div>
             </div>
                 );
             })()}

             {/* Confirmação da importação de extratos — sem repetir os saldos, que já
                 aparecem direto na tabela (SD Inicial de cada banco). Mantém só os
                 avisos que não têm outro lugar pra aparecer. */}
             {extratoResult && (
                 <div className="mx-2 mt-2 bg-slate-800/60 border border-slate-700 rounded-lg p-3 text-[11px]">
                     <div className="flex justify-between items-start">
                         <p className="text-slate-300">
                             ✓ {extratoResult.balances.length} conta(s) bancária(s) atualizada(s) — já aplicado no SD Inicial {(() => { const ds = Array.from(new Set(extratoResult.balances.map((b: any) => b.targetBR).filter(Boolean))) as string[]; return ds.length === 0 ? `da coluna ${displayDates[0] || 'atual'}` : ds.length === 1 ? `da coluna ${ds[0]}` : `das colunas ${ds.join(', ')}`; })()} (dia útil seguinte ao fechamento de cada extrato).
                         </p>
                         <button onClick={() => setExtratoResult(null)} className="text-slate-500 hover:text-slate-300 shrink-0 ml-2">✕</button>
                     </div>

                     {extratoResult.skippedAccounts.length > 0 && (
                         <p className="text-slate-600 mt-2">
                             Contas ignoradas (auxiliares ou fora do De-Para): {extratoResult.skippedAccounts.join(', ')}
                         </p>
                     )}
                     {extratoResult.unrecognizedFiles.length > 0 && (
                         <p className="text-amber-500 mt-2">
                             Arquivo(s) não reconhecido(s) — nenhum banco identificado: {extratoResult.unrecognizedFiles.join(', ')}. Avise pra eu adicionar o layout desse banco.
                         </p>
                     )}
                     {extratoResult.precisaExemplo.length > 0 && (
                         <p className="text-orange-400 mt-2">
                             Formato ainda não suportado (não gravado — evita chutar): {extratoResult.precisaExemplo.join(', ')}. Me manda um exemplo assim que eu completo o parser.
                         </p>
                     )}
                 </div>
             )}

             {/* Avisos de saldo negativo: sugere resgate (se tem aplicação) ou aporte */}
             <MovimentosModal
                 aberto={movModal.aberto}
                 onFechar={() => setMovModal({ aberto: false })}
                 datas={displayDates}
                 dataInicial={movModal.data}
                 filtroBanco={movModal.filtro || null}
                 movs={movs}
                 onSalvar={salvarMov}
                 onExcluir={excluirMov}
                 somaTransfDoDia={somaTransfDoDia}
             />
             {resgAlerts.length > 0 && (
                 <div className="mx-2 mt-2 bg-red-950/40 border border-red-800/60 rounded-lg p-3 text-[11px]">
                     <p className="text-red-300 font-bold flex items-center gap-1.5 mb-2">
                         <AlertTriangle className="w-3.5 h-3.5" />
                         {resgAlerts.length} resgate(s) sem saldo na aplicação
                     </p>
                     <div className="space-y-1">
                         {resgAlerts.map((a, i) => (
                             <div key={i} className="bg-slate-900/50 rounded px-2 py-1 text-slate-300">
                                 <span className="font-medium text-slate-100">{a.companyName}</span> — {a.chk.fundo}: resgate {fmtBRL0(a.chk.lancado)}
                                 {a.chk.status === 'insuficiente'
                                     ? <>, saldo importado {fmtBRL0(a.chk.saldo)} <span className="text-red-400 font-medium">→ falta {fmtBRL0(a.chk.falta)}</span></>
                                     : <span className="text-orange-400">, nenhuma aplicação importada</span>}
                             </div>
                         ))}
                     </div>
                 </div>
             )}
             {negativeWarnings.length > 0 && (
                 <div className="mx-2 mt-2 bg-red-950/40 border border-red-800/60 rounded-lg p-3 text-[11px]">
                     <p className="text-red-300 font-bold flex items-center gap-1.5 mb-2">
                         <AlertTriangle className="w-3.5 h-3.5" />
                         {negativeWarnings.length} situação(ões) de saldo negativo no período exibido
                     </p>
                     <div className="space-y-1.5">
                         {negativeWarnings.map((w, i) => {
                             const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 0, maximumFractionDigits: 0 });
                             const mais = w.necessidade < w.deficit - 0.5;   // já houve aviso antes para esta empresa
                             return (
                                 <div key={`${w.companyId}_${w.date}_${i}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 bg-slate-900/50 rounded px-2 py-1.5">
                                     <span className="text-slate-300">
                                         <span className="font-medium text-slate-100">{w.companyName} › {w.bankId}</span> em {w.date}:
                                         {' '}saldo da conta negativo de <span className="text-red-400 font-medium">{brl(w.deficit)}</span>
                                     </span>
                                     {w.fundo ? (() => {
                                         const nomeFundo = w.fundo === 'banestes' ? 'CDB Banestes' : 'Fundo BTG';
                                         const cobreFundo = w.dispFundo >= w.necessidade - 0.5;
                                         return (
                                             <span className={cobreFundo ? 'text-emerald-400' : 'text-amber-400'}>
                                                 {cobreFundo
                                                     ? `→ Resgatar ${mais ? 'mais ' : ''}${brl(w.necessidade)} do ${nomeFundo} neste dia (disponível ${brl(w.dispFundo)})`
                                                     : `→ Resgatar ${brl(w.dispFundo)} do ${nomeFundo} neste dia (todo o disponível) — falta aporte/mútuo de ${brl(w.necessidade - w.dispFundo)}`}
                                             </span>
                                         );
                                     })() : (
                                         <span className="text-orange-400">→ Sem saldo no CDB Banestes nem no Fundo BTG — aporte/mútuo de {brl(w.necessidade)} neste dia</span>
                                     )}
                                 </div>
                             );
                         })}
                     </div>
                     {/* Total do período por empresa: quanto resgatar (por fundo) e quanto
                         falta de aporte/mútuo — soma dos valores de cada aviso acima, já
                         arredondados como aparecem na tela. */}
                     {(() => {
                         const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 0, maximumFractionDigits: 0 });
                         const tot = new Map<string, { nome: string; primeiraData: string; banestes: number; btg: number; aporte: number }>();
                         negativeWarnings.forEach(w => {
                             const t = tot.get(w.companyId) || { nome: w.companyName, primeiraData: w.date, banestes: 0, btg: 0, aporte: 0 };
                             const resg = w.fundo ? Math.round(Math.min(w.necessidade, w.dispFundo)) : 0;
                             if (w.fundo) t[w.fundo] += resg;
                             t.aporte += Math.max(0, Math.round(w.necessidade) - resg);
                             tot.set(w.companyId, t);
                         });
                         const linhas = Array.from(tot.values()).sort((a, b) => (b.banestes + b.btg + b.aporte) - (a.banestes + a.btg + a.aporte));
                         if (linhas.length === 0) return null;
                         return (
                             <div className="mt-3 border-t border-red-800/60 pt-2">
                                 <p className="text-amber-300 font-bold mb-1.5">Total do período por empresa — lançar no campo Resg Aplic até o 1º dia negativo</p>
                                 <div className="space-y-1">
                                     {linhas.map(t => (
                                         <div key={t.nome} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 bg-slate-950/70 border border-amber-700/40 rounded px-2 py-1.5">
                                             <span className="font-bold text-slate-100">{t.nome} <span className="font-normal text-slate-400">· 1º dia negativo {t.primeiraData}</span></span>
                                             <span className="flex flex-wrap gap-x-4 font-bold">
                                                 {t.banestes > 0 && <span className="text-emerald-400">Resgatar {brl(t.banestes)} do CDB Banestes</span>}
                                                 {t.btg > 0 && <span className="text-emerald-400">Resgatar {brl(t.btg)} do Fundo BTG</span>}
                                                 {t.aporte > 0 && <span className="text-orange-400">Aporte/mútuo de {brl(t.aporte)}</span>}
                                             </span>
                                         </div>
                                     ))}
                                 </div>
                             </div>
                         );
                     })()}
                 </div>
             )}

             <div className="flex-1 min-w-0 overflow-auto custom-scrollbar bg-slate-900 relative">
                 {/* Clique em QUALQUER ponto da célula entra no campo. O campo ocupava
                     só a faixa do meio (11px de 24px): clicar acima/abaixo do número
                     não abria o cursor. */}
                 <table
                     className="border-collapse text-[10px] table-fixed"
                     onMouseDown={(e) => {
                         const target = e.target as HTMLElement;
                         if (target.tagName === 'INPUT' || target.closest('button')) return;
                         const cell = target.closest('td');
                         const field = cell?.querySelector('input') as HTMLInputElement | null;
                         if (field) { e.preventDefault(); field.focus(); }
                     }}
                 >
                     <thead className="sticky top-0 z-20 shadow-lg">
                         <tr className="bg-slate-800">
                             <th className="sticky left-0 z-30 bg-slate-800 border border-slate-700 p-2 w-[200px] min-w-[200px] text-left align-top h-[50px]">
                                 <div className="flex flex-col font-bold text-slate-300 leading-tight">
                                     <span>FLUXO DE CAIXA</span>
                                     <span>SIMULAÇÃO</span>
                                     <span className="mt-1 font-black text-slate-100">REDE GAZETA</span>
                                 </div>
                             </th>
                             {displayDates.map((date, idx) => {
                                 if (!isVisibleIdx(idx)) return null;
                                 const [d, m, y] = date.split('/').map(Number);
                                 const dateObj = new Date(y, m - 1, d);
                                 const days = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
                                 const dayName = isNaN(dateObj.getTime()) ? '' : days[dateObj.getDay()];
                                 
                                 return (
                                     <th key={date} colSpan={7} className="border border-slate-700 p-0 min-w-[600px] h-[50px] border-l-4 border-l-slate-600">
                                         <div className="flex flex-col h-full">
                                            <div className="bg-[#1e3a8a] text-white font-bold text-center border-b border-slate-700 py-0.5 text-[10px]">
                                                {dayName}
                                            </div>
                                            <div className="bg-slate-800 flex justify-between items-center px-2 py-1 flex-1">
                                                 <span className="bg-amber-900/50 text-amber-400 px-1 rounded-[2px] text-[8px] font-bold border border-amber-700/50">DIGITADO</span>
                                                 <span className="font-bold text-indigo-300 text-[11px]">{date}</span>
                                                 <span className="w-8"></span>
                                            </div>
                                         </div>
                                     </th>
                                 );
                             })}
                         </tr>
                         <tr>
                             <th className="sticky left-0 z-30 bg-slate-800 border border-slate-700 p-1 w-[200px] min-w-[200px] text-left pl-2 font-bold text-slate-300 uppercase align-bottom">
                                 EMPRESAS
                             </th>
                             {displayDates.map((date, idx) => isVisibleIdx(idx) && (
                                 <React.Fragment key={date}>
                                     <th className="bg-slate-800 border border-slate-700 p-1 w-[80px] font-bold text-slate-400 text-center border-l-4 border-l-slate-600">SD Inicial</th>
                                     <th className="bg-slate-800 border border-slate-700 p-1 w-[80px] font-bold text-slate-400 text-center">Pagamentos</th>
                                     <th className="bg-slate-800 border border-slate-700 p-1 w-[80px] font-bold text-slate-400 text-center">Resg Aplic</th>
                                     <th className="bg-slate-800 border border-slate-700 p-1 w-[80px] font-bold text-slate-400 text-center">Transf</th>
                                     <th className="bg-slate-700 border border-slate-600 p-1 w-[80px] font-bold text-slate-200 text-center">SD Parcial</th>
                                     <th className="bg-slate-800 border border-slate-700 p-1 w-[90px] font-bold text-slate-400 text-center">Recebimento Simulado</th>
                                     <th className="bg-slate-700 border border-slate-600 p-1 w-[80px] font-bold text-slate-200 text-center">SD Final</th>
                                 </React.Fragment>
                             ))}
                         </tr>
                     </thead>
                     <tbody className="bg-slate-900">
                         
                         {/* NESTED STRUCTURE: COMPANY -> BANKS */}
                         {structuredData.map((group) => (
                             <React.Fragment key={group.entity.id}>
                                 {/* Company Row */}
                                 <tr className="bg-slate-800/50 hover:bg-slate-800 border-b border-slate-700">
                                     <td className="sticky left-0 z-10 bg-slate-800/90 border-r border-slate-700 p-1 pl-2 font-bold text-slate-200 border-l-4 border-l-indigo-500 truncate">
                                         {group.entity.name}
                                     </td>
                                     {group.days.map((day, i) => isVisibleIdx(i) && (
                                         <React.Fragment key={i}>
                                             <td className="border border-slate-700 p-1 bg-slate-900/50 border-l-4 border-l-slate-700 text-center font-medium text-slate-300">
                                                 {day.sdInicial.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                             </td>
                                             <td className="border border-slate-700 p-1 text-center text-red-400 font-medium">
                                                 {day.pagtos.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                             </td>
                                             <td className="border border-slate-700 p-1 text-center text-blue-400 font-medium bg-amber-900/10">
                                                 {day.resg.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                             </td>
                                             <td className="border border-slate-700 p-1 text-center text-purple-400 font-medium bg-amber-900/10">
                                                 {day.transf.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                                 {Number(day.transf) !== 0 && tagMutuo(mutuoInfo[`${String(group.entity.id).replace(/^0+(?=\d)/, '')}|${day.date}`])}
                                             </td>
                                             <td className="border border-slate-600 p-1 text-center font-bold text-slate-200 bg-slate-800">
                                                 {day.sdParcial.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                             </td>
                                             <td className="border border-slate-700 p-1 text-center text-emerald-400 font-medium">
                                                 {day.receb.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                             </td>
                                             <td className={`border border-slate-600 p-1 text-center font-bold bg-slate-800 ${day.sdFinal < 0 ? 'text-red-400' : 'text-blue-400'}`}>
                                                 {day.sdFinal.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                             </td>
                                         </React.Fragment>
                                     ))}
                                 </tr>

                                 {/* Bank Rows */}
                                 {group.banks.map((bRow) => (
                                     <tr key={`${group.entity.id}-${bRow.bank.id}`} className="hover:bg-slate-800/30 border-b border-slate-800/50">
                                         <td className="sticky left-0 z-10 bg-slate-900 border-r border-slate-700 p-1 pl-6 text-[9px] font-medium text-slate-400 italic flex items-center gap-1">
                                             <span className="text-slate-600">↳</span> {bRow.bank.id}
                                         </td>
                                         {bRow.days.map((day, i) => isVisibleIdx(i) && (
                                             <React.Fragment key={i}>
                                                 <td className="border border-slate-800 p-0 bg-slate-900 border-l-4 border-l-slate-800">
                                                      <CurrencyInput
                                                         // SD Inicial FIXO (digitado ou de extrato) em âmbar; automático em cinza
                                                         className={`w-full h-full bg-transparent text-center px-1 text-[10px] outline-none ${dfcManualValues?.[day.keySdInicial] !== undefined ? 'text-amber-400 font-semibold' : 'text-slate-500'}`}
                                                         value={day.sdInicial}
                                                         onCommit={(v) => { if (!onManualValueChange) return; onManualValueChange(day.keySdInicial, v); onManualValueChange(day.keySdInicial.replace('sim_sd_ini_', 'sim_sd_src_'), 2); }}
                                                         onClear={() => { if (!onManualValueChange) return; (onManualValueChange as any)(day.keySdInicial, undefined); (onManualValueChange as any)(day.keySdInicial.replace('sim_sd_ini_', 'sim_sd_src_'), undefined); }}
                                                         title={dfcManualValues?.[day.keySdInicial] === undefined
                                                             ? 'Saldo automático (SD Final do dia anterior). Digite para corrigir.'
                                                             : dfcManualValues?.[day.keySdInicial.replace('sim_sd_ini_', 'sim_sd_src_')] === 1
                                                                 ? 'SD Inicial do EXTRATO. Pode corrigir digitando; um novo extrato substitui.'
                                                                 : 'SD Inicial CORRIGIDO à mão. Um novo extrato substitui; apague o valor para voltar ao automático.'}
                                                         placeholder="-"
                                                     />
                                                 </td>
                                                 <td className="border border-slate-800 p-1 text-center text-slate-500 text-[10px]">
                                                     {day.pagtos !== 0 ? day.pagtos.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 }) : '-'}
                                                 </td>
                                                 <td className="border border-slate-800 p-0 bg-amber-900/5">
                                                     {(() => {
                                                         // Linha do Banestes: escolhe de qual aplicação sai (resgate) ou
                                                         // para qual vai (aplicação). Padrão: Fundo BTG.
                                                         // Seletor só aparece depois que há valor (resgate ou aplicação).
                                                         const showFund = bRow.bank.id === 'BANESTES' && Number(day.resg) !== 0;
                                                         const keyFund = day.keyResg.replace(/^sim_resg_/, 'sim_fund_');
                                                         const isBanestesFund = Number(dfcManualValues?.[keyFund]) === 1;
                                                         return (
                                                             <div className="flex items-center h-full">
                                                                 <CurrencyInput
                                                                     className="flex-1 min-w-0 h-full bg-transparent text-center px-1 text-blue-500/70 text-[10px] outline-none"
                                                                     value={day.resg}
                                                                     onCommit={(v) => {
                                                                         // BLOQUEIO: resgate maior do que o saldo importado do fundo
                                                                         // não é aceito (o campo volta ao valor anterior).
                                                                         const fund = bRow.bank.id === 'BANESTES' && isBanestesFund ? 'banestes' : 'btg';
                                                                         const oldV = Number(day.resg) || 0;
                                                                         // APLICAÇÃO (negativo) precisa de CAIXA no banco do dia:
                                                                         // SD Inicial − Pagamentos + Transf (sem contar a própria aplicação).
                                                                         if (v < 0 && v < oldV) {
                                                                             const caixa = (Number(day.sdInicial) || 0) - (Number(day.pagtos) || 0) + (Number(day.transf) || 0);
                                                                             if (-v > caixa) {
                                                                                 alert(`APLICAÇÃO NÃO PERMITIDA — ${group.entity.name} › ${bRow.bank.id}\n\nCaixa disponível no dia: ${fmtBRL0(caixa)}\nAplicação: ${fmtBRL0(-v)}\nFalta: ${fmtBRL0(-v - caixa)}\n\nLembrete: POSITIVO = resgate (aplicação → caixa) · NEGATIVO = aplicação (caixa → aplicação).`);
                                                                                 return;
                                                                             }
                                                                         }
                                                                         // Linha do Banestes, fundo atual sem saldo mas o OUTRO tem:
                                                                         // oferece lançar pelo outro (o seletor só aparece depois do valor).
                                                                         if (bRow.bank.id === 'BANESTES' && !resgateAllowed(group.entity.id, group.entity.name, fund, { [day.keyResg]: v }, oldV, v, true)) {
                                                                             const other = fund === 'btg' ? 'banestes' : 'btg';
                                                                             const otherChange = { [day.keyResg]: v, [keyFund]: other === 'banestes' ? 1 : 0 };
                                                                             if (resgateAllowed(group.entity.id, group.entity.name, other, otherChange, oldV, v, true)) {
                                                                                 const nome = other === 'banestes' ? 'CDB Banestes' : 'Fundo BTG';
                                                                                 const atual = fund === 'banestes' ? 'CDB Banestes' : 'Fundo BTG';
                                                                                 if (confirm(`${group.entity.name}: o ${atual} não tem saldo para este resgate.\n\nO ${nome} tem saldo. Lançar o resgate do ${nome}?`)) {
                                                                                     onManualValueChange && onManualValueChange(keyFund, other === 'banestes' ? 1 : 0);
                                                                                     onManualValueChange && onManualValueChange(day.keyResg, v);
                                                                                 }
                                                                                 return;
                                                                             }
                                                                         }
                                                                         if (!resgateAllowed(group.entity.id, group.entity.name, fund, { [day.keyResg]: v }, oldV, v)) return;
                                                                         onManualValueChange && onManualValueChange(day.keyResg, v);
                                                                     }}
                                                                 />
                                                                 {Number(day.resg) !== 0 && (
                                                                     <span
                                                                         title={Number(day.resg) > 0 ? 'Resgate: sai da aplicação e entra no caixa' : 'Aplicação: sai do caixa e vai para a aplicação'}
                                                                         className={`shrink-0 mr-0.5 px-0.5 rounded text-[7px] font-extrabold leading-[12px] ${Number(day.resg) > 0 ? 'bg-emerald-700/80 text-emerald-50' : 'bg-purple-700/80 text-purple-50'}`}
                                                                     >
                                                                         {Number(day.resg) > 0 ? 'RESG' : 'APLIC'}
                                                                     </span>
                                                                 )}
                                                                 {Number(day.resg) > 0 && (() => {
                                                                     // Consulta prévia: o fundo de origem tem saldo importado?
                                                                     const fund = bRow.bank.id === 'BANESTES' && isBanestesFund ? 'banestes' : 'btg';
                                                                     const chk = checkResgateSaldo(transactions, dfcManualValues || {}, group.entity.id, fund);
                                                                     const ok = chk.status === 'ok';
                                                                     return (
                                                                         <span
                                                                             title={resgCheckText(chk)}
                                                                             className={`shrink-0 mr-0.5 text-[10px] font-extrabold cursor-help ${ok ? 'text-emerald-400' : 'text-red-400'}`}
                                                                         >
                                                                             {ok ? '✓' : '⚠'}
                                                                         </span>
                                                                     );
                                                                 })()}
                                                                 {showFund && (
                                                                     <button
                                                                         type="button"
                                                                         title={`${Number(day.resg) > 0 ? 'Resgate do' : 'Aplicação no'} ${isBanestesFund ? 'CDB Banestes' : 'Fundo BTG'} — clique para trocar`}
                                                                         onClick={() => {
                                                                             // Trocar o fundo de um RESGATE também passa pela consulta de saldo.
                                                                             const newFund = isBanestesFund ? 'btg' : 'banestes';
                                                                             if (Number(day.resg) > 0 && !resgateAllowed(group.entity.id, group.entity.name, newFund, { [keyFund]: isBanestesFund ? 0 : 1 }, 0, Number(day.resg))) return;
                                                                             onManualValueChange && onManualValueChange(keyFund, isBanestesFund ? 0 : 1);
                                                                         }}
                                                                         className={`shrink-0 mr-0.5 px-1 rounded text-[8px] font-bold leading-[14px] border ${isBanestesFund ? 'bg-amber-600 text-white border-amber-500' : 'bg-indigo-700 text-white border-indigo-500'}`}
                                                                     >
                                                                         {isBanestesFund ? 'BAN' : 'BTG'}
                                                                     </button>
                                                                 )}
                                                             </div>
                                                         );
                                                     })()}
                                                 </td>
                                                 <td className="border border-slate-800 p-0 bg-amber-900/5">
                                                      <CurrencyInput
                                                         className="w-full h-full bg-transparent text-center px-1 text-purple-500/70 text-[10px] outline-none"
                                                         value={day.transf}
                                                         onCommit={(v) => onManualValueChange && onManualValueChange(day.keyTransf, v)}
                                                     />
                                                     {(() => {
                                                         const lista = movsPorCelula[`${group.entity.id}|${bRow.bank.id}|${day.date}`] || [];
                                                         const abrir = () => setMovModal({ aberto: true, data: day.date, filtro: { cia: String(group.entity.id), banco: bRow.bank.id } });
                                                         if (lista.length > 0) {
                                                             const ajuste = (Number(day.transf) || 0) - lista.reduce((a, x) => a + x.valor, 0);
                                                             return (
                                                                 <div className="flex flex-wrap justify-center gap-0.5 pb-0.5 cursor-pointer" onClick={abrir} title="Clique para ver/editar os movimentos deste banco no dia">
                                                                     {lista.map((x, i) => (
                                                                         <span key={i} className={`px-1 rounded text-[7px] font-extrabold leading-[11px] whitespace-nowrap ${x.tipo === 'cede' ? 'bg-rose-600/80 text-white' : x.tipo === 'recebe' ? 'bg-emerald-600/80 text-white' : 'bg-slate-600/80 text-slate-100'}`}>{x.txt}</span>
                                                                     ))}
                                                                     {Math.round(ajuste) !== 0 && <span className="px-1 rounded text-[7px] font-extrabold leading-[11px] whitespace-nowrap bg-amber-700/80 text-white" title="Valor digitado direto na célula">AJUSTE {Math.round(ajuste).toLocaleString('pt-BR')}</span>}
                                                                 </div>
                                                             );
                                                         }
                                                         // sem movimentos: banco cuja empresa fecha em zero no dia = transferência interna
                                                         if (Number(day.transf) === 0) return null;
                                                         const info = mutuoInfo[`${String(group.entity.id).replace(/^0+(?=\d)/, '')}|${day.date}`];
                                                         return info?.tipo === 'interna' ? tagMutuo(info) : null;
                                                     })()}
                                                 </td>
                                                 <td className="border border-slate-700 p-1 text-center font-medium text-slate-400 bg-slate-800/50 text-[10px]">
                                                     {day.sdParcial.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                                 </td>
                                                 <td className="border border-slate-800 p-1 text-center text-slate-500 text-[10px]">
                                                     {day.receb !== 0 ? day.receb.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 }) : '-'}
                                                 </td>
                                                 <td className={`border border-slate-700 p-1 text-center font-medium bg-slate-800/50 text-[10px] ${day.sdFinal < 0 ? 'text-red-500/70' : 'text-blue-500/70'}`}>
                                                     {day.sdFinal.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                                 </td>
                                             </React.Fragment>
                                         ))}
                                     </tr>
                                 ))}
                             </React.Fragment>
                         ))}

                         {/* TOTAL EMPRESAS */}
                         <tr className="bg-[#0f172a] text-white font-bold border-t-4 border-slate-900">
                             <td className="sticky left-0 z-30 bg-[#0f172a] border border-slate-700 p-2 text-center uppercase text-[11px]">TOTAL</td>
                             {companyTotals.map((t, i) => isVisibleIdx(i) && (
                                 <React.Fragment key={i}>
                                     <td className="border border-slate-700 p-1 text-center bg-[#1e293b] border-l-4 border-l-slate-600">{t.sumInicial.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</td>
                                     <td className="border border-slate-700 p-1 text-center bg-[#1e293b] text-red-400">{t.sumPagtos.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</td>
                                     <td className="border border-slate-700 p-1 text-center bg-[#1e293b] text-blue-400">{t.sumResg.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</td>
                                     <td className="border border-slate-700 p-1 text-center bg-[#1e293b] text-purple-400">{t.sumTransf.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</td>
                                     <td className="border border-slate-700 p-1 text-center bg-[#0f172a]">{t.sumParcial.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</td>
                                     <td className="border border-slate-700 p-1 text-center bg-[#1e293b] text-emerald-400">{t.sumReceb.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</td>
                                     <td className={`border border-slate-700 p-1 text-center bg-[#0f172a] ${t.sumFinal < 0 ? 'text-red-400' : 'text-blue-400'}`}>{t.sumFinal.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</td>
                                 </React.Fragment>
                             ))}
                         </tr>
                     </tbody>
                 </table>
             </div>
         </div>
      );
}
