/**
 * RelatorioPagtoDiaMensal.tsx
 * Relatório "Real × Previsto — Consolidado Mensal" a partir do histórico diário
 * da conferência do Pagamento do Dia (hooks/usePagtoDiaHistorico.ts).
 * Colunas: Data | VL Previsto | VL Realizado | Var. (R$) | Var. % — e o TOTAL do mês.
 * Consolidado (todas as empresas) ou por empresa; clicando no dia abre por
 * empresa e, dentro dela, por FORNECEDOR (soma dos títulos do fornecedor no dia).
 */
import React, { useMemo, useState } from 'react';
import { X, ChevronRight, ChevronDown, Download, FileText, Trash2, CalendarRange } from 'lucide-react';
import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import { formatCurrency, COMPANIES } from '../utils/finance';
import type { PagtoDiaRegistro } from '../hooks/usePagtoDiaHistorico';

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const mesDe = (data: string) => data.slice(3);                       // "10/12/2026" → "12/2026"
const rotuloMes = (mm: string) => { const [m, y] = mm.split('/'); return `${MESES[Number(m) - 1]}/${y}`; };
const pct = (prev: number, real: number) => prev ? ((real - prev) / prev) * 100 : null;
const fmtPct = (p: number | null) => p === null ? '–' : `${p > 0 ? '+' : ''}${p.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
const fmtVar = (v: number) => `${v > 0 ? '+' : ''}${formatCurrency(v)}`;
const cor = (v: number) => v > 1 ? 'text-amber-400' : v < -1 ? 'text-sky-400' : 'text-slate-500';

interface Fornec { chave: string; codigo: string; nome: string; titulos: string[]; previsto: number; realizado: number }
interface EmpresaDia { empresa: string; nome: string; previsto: number; realizado: number; fornecedores: Fornec[] | null }
interface Linha { data: string; id: string; previsto: number; realizado: number; empresas: EmpresaDia[] }

/** Soma os títulos do dia por fornecedor (código; sem código, pelo nome). Maior pagamento primeiro. */
const porFornecedor = (titulos?: PagtoDiaRegistro['empresas'][number]['titulos']): Fornec[] | null => {
  if (!titulos) return null;   // registro antigo, gravado antes de guardar os títulos
  const m = new Map<string, Fornec>();
  titulos.forEach(t => {
    const chave = t.fornecCodigo || `N|${t.fornecedor}`;
    let f = m.get(chave);
    if (!f) { f = { chave, codigo: t.fornecCodigo, nome: t.fornecedor, titulos: [], previsto: 0, realizado: 0 }; m.set(chave, f); }
    f.previsto += t.previsto; f.realizado += t.realizado;
    if (t.titulo) f.titulos.push(t.titulo);
  });
  return Array.from(m.values()).sort((a, b) => b.realizado - a.realizado || b.previsto - a.previsto);
};

interface Props {
  registros: PagtoDiaRegistro[];
  onExcluirDia: (id: string) => void;
  onFechar: () => void;
}

export const RelatorioPagtoDiaMensal: React.FC<Props> = ({ registros, onExcluirDia, onFechar }) => {
  const meses = useMemo(() => Array.from(new Set(registros.map(r => mesDe(r.data))))
    .sort((a, b) => { const [ma, ya] = a.split('/').map(Number); const [mb, yb] = b.split('/').map(Number); return yb - ya || mb - ma; }), [registros]);
  const [mes, setMes] = useState<string>(meses[0] || '');
  const [empresa, setEmpresa] = useState<string>('all');
  const [abertos, setAbertos] = useState<Set<string>>(new Set());

  const doMes = registros.filter(r => mesDe(r.data) === mes);
  const empresasDoMes = useMemo(() => {
    const m = new Map<string, string>();
    doMes.forEach(r => r.empresas.forEach(e => m.set(e.empresa, e.nome)));
    return Array.from(m.entries()).sort((a, b) => Number(a[0]) - Number(b[0]));
  }, [doMes]);
  const nomeEmpresa = empresa === 'all' ? 'Consolidado (todas as empresas)'
    : `${empresa} · ${empresasDoMes.find(e => e[0] === empresa)?.[1] || COMPANIES.find(c => c.id === empresa)?.name || ''}`;

  const linhas: Linha[] = doMes.map(r => {
    const emps = r.empresas.filter(e => empresa === 'all' || e.empresa === empresa)
      .map(e => ({ empresa: e.empresa, nome: e.nome, previsto: e.previsto, realizado: e.realizado, fornecedores: porFornecedor(e.titulos) }));
    return { data: r.data, id: r.id, empresas: emps,
      previsto: emps.reduce((a, e) => a + e.previsto, 0), realizado: emps.reduce((a, e) => a + e.realizado, 0) };
  }).filter(l => l.empresas.length > 0);
  const tot = linhas.reduce((a, l) => ({ previsto: a.previsto + l.previsto, realizado: a.realizado + l.realizado }), { previsto: 0, realizado: 0 });
  const titulo = `Real x Previsto — Consolidado Mensal`;

  const exportarExcel = () => {
    const rows = linhas.map(l => ({ 'Data': l.data, 'VL Previsto': Math.round(l.previsto), 'VL Realizado': Math.round(l.realizado),
      'Var. (R$)': Math.round(l.realizado - l.previsto), 'Var. %': pct(l.previsto, l.realizado) === null ? '' : Math.round(pct(l.previsto, l.realizado)! * 10) / 10 }));
    rows.push({ 'Data': 'TOTAL', 'VL Previsto': Math.round(tot.previsto), 'VL Realizado': Math.round(tot.realizado),
      'Var. (R$)': Math.round(tot.realizado - tot.previsto), 'Var. %': pct(tot.previsto, tot.realizado) === null ? '' : Math.round(pct(tot.previsto, tot.realizado)! * 10) / 10 });
    const porEmpresa = linhas.flatMap(l => l.empresas.map(e => ({ 'Data': l.data, 'Empresa': e.empresa, 'Nome Empresa': e.nome,
      'VL Previsto': Math.round(e.previsto), 'VL Realizado': Math.round(e.realizado), 'Var. (R$)': Math.round(e.realizado - e.previsto),
      'Var. %': pct(e.previsto, e.realizado) === null ? '' : Math.round(pct(e.previsto, e.realizado)! * 10) / 10 })));
    const porFornec = linhas.flatMap(l => l.empresas.flatMap(e => (e.fornecedores || []).map(f => ({ 'Data': l.data, 'Empresa': e.empresa,
      'Nome Empresa': e.nome, 'Cód Fornecedor': f.codigo, 'Fornecedor': f.nome, 'Títulos': f.titulos.join(', '),
      'VL Previsto': Math.round(f.previsto), 'VL Realizado': Math.round(f.realizado), 'Var. (R$)': Math.round(f.realizado - f.previsto),
      'Var. %': pct(f.previsto, f.realizado) === null ? '' : Math.round(pct(f.previsto, f.realizado)! * 10) / 10 }))));
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([[titulo], [`${rotuloMes(mes)} · ${nomeEmpresa}`], []]);
    XLSX.utils.sheet_add_json(ws, rows, { origin: 'A4' });
    XLSX.utils.book_append_sheet(wb, ws, 'Consolidado');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(porEmpresa), 'Por empresa');
    if (porFornec.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(porFornec), 'Por fornecedor');
    XLSX.writeFile(wb, `Real x Previsto ${rotuloMes(mes).replace('/', ' ')}.xlsx`);
  };

  const exportarPDF = () => {
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
    const W = 210, M = 15;
    const navy: [number, number, number] = [15, 33, 71], gold: [number, number, number] = [201, 162, 39];
    const cab = () => {
      pdf.setFillColor(...navy); pdf.rect(0, 0, W, 26, 'F');
      pdf.setFillColor(...gold); pdf.rect(0, 26, W, 1.2, 'F');
      pdf.setTextColor(255, 255, 255); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(15);
      pdf.text(titulo, M, 12);
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10);
      pdf.text(`${rotuloMes(mes)}  ·  ${nomeEmpresa.replace('·', '-')}`, M, 19.5);
    };
    const cols = [{ t: 'DATA', x: M, a: 'left' }, { t: 'VL PREVISTO', x: 85, a: 'right' }, { t: 'VL REALIZADO', x: 125, a: 'right' },
                  { t: 'VAR. (R$)', x: 162, a: 'right' }, { t: 'VAR. %', x: W - M, a: 'right' }] as const;
    const linhaCab = (y: number) => {
      pdf.setFillColor(235, 238, 245); pdf.rect(M - 2, y - 5, W - 2 * M + 4, 8, 'F');
      pdf.setTextColor(...navy); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(9);
      cols.forEach(c => pdf.text(c.t, c.x, y, { align: c.a }));
    };
    cab(); let y = 40; linhaCab(y); y += 8;
    pdf.setFontSize(10);
    linhas.forEach((l, i) => {
      if (y > 275) { pdf.addPage(); cab(); y = 40; linhaCab(y); y += 8; pdf.setFontSize(10); }
      if (i % 2 === 1) { pdf.setFillColor(248, 249, 252); pdf.rect(M - 2, y - 5, W - 2 * M + 4, 7.5, 'F'); }
      const v = l.realizado - l.previsto;
      pdf.setFont('helvetica', 'normal'); pdf.setTextColor(40, 40, 40);
      pdf.text(l.data, cols[0].x, y);
      pdf.text(formatCurrency(l.previsto), cols[1].x, y, { align: 'right' });
      pdf.text(formatCurrency(l.realizado), cols[2].x, y, { align: 'right' });
      if (v > 1) pdf.setTextColor(180, 110, 0); else if (v < -1) pdf.setTextColor(20, 110, 170);
      pdf.text(fmtVar(v), cols[3].x, y, { align: 'right' });
      pdf.text(fmtPct(pct(l.previsto, l.realizado)), cols[4].x, y, { align: 'right' });
      y += 7.5;
    });
    if (y > 270) { pdf.addPage(); cab(); y = 40; }
    pdf.setFillColor(...navy); pdf.rect(M - 2, y - 5, W - 2 * M + 4, 8.5, 'F');
    pdf.setTextColor(255, 255, 255); pdf.setFont('helvetica', 'bold');
    pdf.text('TOTAL', cols[0].x, y + 0.5);
    pdf.text(formatCurrency(tot.previsto), cols[1].x, y + 0.5, { align: 'right' });
    pdf.text(formatCurrency(tot.realizado), cols[2].x, y + 0.5, { align: 'right' });
    pdf.text(fmtVar(tot.realizado - tot.previsto), cols[3].x, y + 0.5, { align: 'right' });
    pdf.text(fmtPct(pct(tot.previsto, tot.realizado)), cols[4].x, y + 0.5, { align: 'right' });
    const n = pdf.getNumberOfPages();
    for (let p = 1; p <= n; p++) {
      pdf.setPage(p); pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(130, 130, 130);
      pdf.text(`DFC Gestão · Previsto = previsto do DFC no dia; Realizado = planilha Pagamento do Dia · ${linhas.length} dia(s) conferido(s)`, M, 290);
      pdf.text(`${p}/${n}`, W - M, 290, { align: 'right' });
    }
    pdf.save(`Real x Previsto ${rotuloMes(mes).replace('/', ' ')}.pdf`);
  };

  const alterna = (id: string) => setAbertos(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col">
        <div className="flex items-start justify-between p-5 border-b border-slate-800">
          <div>
            <h3 className="text-lg font-bold text-slate-100 flex items-center gap-2">
              <CalendarRange className="w-5 h-5 text-amber-400" /> {titulo}
            </h3>
            <p className="text-xs text-slate-400 mt-1">Previsto do DFC × Pagamento do Dia, guardado a cada conferência</p>
          </div>
          <button onClick={onFechar} className="text-slate-500 hover:text-slate-200"><X className="w-5 h-5" /></button>
        </div>

        {registros.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-400">
            Ainda não há conferências guardadas. Cada vez que você importar a planilha pelo botão <b>Pagamento do Dia</b>, o dia fica salvo aqui.
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3 px-5 py-3 border-b border-slate-800">
              <label className="text-[10px] text-slate-400 uppercase font-bold">Mês</label>
              <select value={mes} onChange={e => { setMes(e.target.value); setAbertos(new Set()); }}
                className="bg-slate-800 border border-slate-700 text-slate-200 text-xs rounded px-2 py-1.5">
                {meses.map(m => <option key={m} value={m}>{rotuloMes(m)}</option>)}
              </select>
              <label className="text-[10px] text-slate-400 uppercase font-bold ml-2">Empresa</label>
              <select value={empresa} onChange={e => setEmpresa(e.target.value)}
                className="bg-slate-800 border border-slate-700 text-slate-200 text-xs rounded px-2 py-1.5">
                <option value="all">Consolidado</option>
                {empresasDoMes.map(([id, nome]) => <option key={id} value={id}>{id} · {nome}</option>)}
              </select>
              <div className="ml-auto flex gap-2">
                <button onClick={exportarExcel} className="px-2 py-1 rounded bg-emerald-700 hover:bg-emerald-600 border border-emerald-600 text-white text-[11px] font-bold flex items-center gap-1">
                  <Download className="w-3 h-3" /> Excel
                </button>
                <button onClick={exportarPDF} className="px-2 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-900 text-[11px] font-bold flex items-center gap-1">
                  <FileText className="w-3 h-3" /> PDF
                </button>
              </div>
            </div>

            <div className="overflow-auto flex-1">
              <table className="w-full text-xs whitespace-nowrap">
                <thead className="bg-slate-800 text-slate-300 uppercase text-[10px] sticky top-0">
                  <tr>
                    <th className="px-3 py-2 text-left">Data</th>
                    <th className="px-3 py-2 text-right">VL Previsto</th>
                    <th className="px-3 py-2 text-right">VL Realizado</th>
                    <th className="px-3 py-2 text-right">Var. (R$)</th>
                    <th className="px-3 py-2 text-right">Var. %</th>
                    <th className="px-2 py-2 w-8" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {linhas.map(l => {
                    const v = l.realizado - l.previsto;
                    const aberto = abertos.has(l.id);
                    const podeAbrir = l.empresas.length > 0;
                    return (
                      <React.Fragment key={l.id}>
                        <tr className={podeAbrir ? 'cursor-pointer hover:bg-slate-800/60' : ''} onClick={podeAbrir ? () => alterna(l.id) : undefined}>
                          <td className="px-3 py-2 text-slate-200">
                            <span className="inline-flex items-center gap-1">
                              {podeAbrir ? (aberto ? <ChevronDown className="w-3 h-3 text-slate-400" /> : <ChevronRight className="w-3 h-3 text-slate-400" />) : <span className="w-3" />}
                              {l.data}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right text-slate-300">{formatCurrency(l.previsto)}</td>
                          <td className="px-3 py-2 text-right text-slate-200">{formatCurrency(l.realizado)}</td>
                          <td className={`px-3 py-2 text-right font-semibold ${cor(v)}`}>{fmtVar(v)}</td>
                          <td className={`px-3 py-2 text-right font-semibold ${cor(v)}`}>{fmtPct(pct(l.previsto, l.realizado))}</td>
                          <td className="px-2 py-2 text-center">
                            <button title="Excluir a conferência deste dia do histórico"
                              onClick={ev => { ev.stopPropagation(); if (window.confirm(`Excluir a conferência de ${l.data} do histórico?`)) onExcluirDia(l.id); }}
                              className="text-slate-600 hover:text-red-400"><Trash2 className="w-3.5 h-3.5" /></button>
                          </td>
                        </tr>
                        {aberto && l.empresas.map(e => {
                          const ve = e.realizado - e.previsto;
                          return (
                            <React.Fragment key={`${l.id}-${e.empresa}`}>
                              <tr className="bg-slate-800/40 text-[11px] font-semibold">
                                <td className="pl-8 pr-3 py-1.5 text-slate-200">{e.empresa} · {e.nome}</td>
                                <td className="px-3 py-1.5 text-right text-slate-300">{formatCurrency(e.previsto)}</td>
                                <td className="px-3 py-1.5 text-right text-slate-200">{formatCurrency(e.realizado)}</td>
                                <td className={`px-3 py-1.5 text-right ${cor(ve)}`}>{fmtVar(ve)}</td>
                                <td className={`px-3 py-1.5 text-right ${cor(ve)}`}>{fmtPct(pct(e.previsto, e.realizado))}</td>
                                <td />
                              </tr>
                              {e.fornecedores === null ? (
                                <tr className="bg-slate-950/60 text-[11px]">
                                  <td colSpan={6} className="pl-12 pr-3 py-1 text-slate-500 italic whitespace-normal">Sem detalhe por fornecedor neste dia (gravado antes desta versão). Reimporte a planilha do dia para preencher.</td>
                                </tr>
                              ) : e.fornecedores.map(f => {
                                const vf = f.realizado - f.previsto;
                                return (
                                  <tr key={`${l.id}-${e.empresa}-${f.chave}`} className="bg-slate-950/60 text-[11px]">
                                    <td className="pl-12 pr-3 py-1 text-slate-400" title={f.titulos.length ? `Título(s): ${f.titulos.join(', ')}` : undefined}>
                                      {f.codigo ? `${f.codigo} · ` : ''}{f.nome || '–'}
                                      {f.titulos.length > 1 && <span className="ml-1.5 text-slate-600">({f.titulos.length} títulos)</span>}
                                    </td>
                                    <td className="px-3 py-1 text-right text-slate-500">{f.previsto ? formatCurrency(f.previsto) : '–'}</td>
                                    <td className="px-3 py-1 text-right text-slate-300">{f.realizado ? formatCurrency(f.realizado) : '–'}</td>
                                    <td className={`px-3 py-1 text-right ${cor(vf)}`}>{Math.abs(vf) > 1 ? fmtVar(vf) : '–'}</td>
                                    <td className={`px-3 py-1 text-right ${cor(vf)}`}>{Math.abs(vf) > 1 ? fmtPct(pct(f.previsto, f.realizado)) : '–'}</td>
                                    <td />
                                  </tr>
                                );
                              })}
                            </React.Fragment>
                          );
                        })}
                      </React.Fragment>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-800/80 text-slate-100 font-bold">
                  <tr>
                    <td className="px-3 py-2">TOTAL</td>
                    <td className="px-3 py-2 text-right">{formatCurrency(tot.previsto)}</td>
                    <td className="px-3 py-2 text-right">{formatCurrency(tot.realizado)}</td>
                    <td className={`px-3 py-2 text-right ${cor(tot.realizado - tot.previsto)}`}>{fmtVar(tot.realizado - tot.previsto)}</td>
                    <td className={`px-3 py-2 text-right ${cor(tot.realizado - tot.previsto)}`}>{fmtPct(pct(tot.previsto, tot.realizado))}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
            <div className="px-5 py-3 border-t border-slate-800 text-[11px] text-slate-400">
              {linhas.length} dia(s) conferido(s) em {rotuloMes(mes)}. Previsto = previsto original do DFC no dia (sem o ajuste AJ PAGTO DIA); Realizado = planilha Pagamento do Dia. Var. positiva = pagou mais que o previsto.
            </div>
          </>
        )}
      </div>
    </div>
  );
};
