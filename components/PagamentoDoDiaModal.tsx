/**
 * PagamentoDoDiaModal.tsx
 * Conferência "Pagamento do dia seguinte" × Previsto da DFC, por empresa.
 * Mostra o confronto e, num clique, iguala o previsto ao da planilha nas empresas
 * em que ficou menor OU maior.
 * Clicando na empresa abre o detalhe título a título (entrou / saiu / mudou de valor).
 * Regras em utils/pagamentoDoDia.ts.
 */
import React, { useState } from 'react';
import { X, Check, Scale, ChevronRight, ChevronDown, Download } from 'lucide-react';
import * as XLSX from 'xlsx';
import { formatCurrency } from '../utils/finance';
import type { ResultadoConfronto, DiferencaTitulo } from '../utils/pagamentoDoDia';

const ROTULO: Record<DiferencaTitulo['tipo'], { txt: string; cls: string }> = {
  ENTROU: { txt: 'Entrou',      cls: 'bg-amber-400/20 text-amber-300' },
  SAIU:   { txt: 'Saiu',        cls: 'bg-sky-400/20 text-sky-300' },
  VALOR:  { txt: 'Valor mudou', cls: 'bg-violet-400/20 text-violet-300' },
  ANTECIPADO: { txt: 'Antecipado', cls: 'bg-emerald-400/20 text-emerald-300' },
};

/** Título da planilha com Prev Pagto em outra data (pode ter sido pago no dia). */
export interface OutraDataItem {
  chave: string;
  data: string;
  empresa: string;
  nomeEmpresa: string;
  fornecedor: string;
  titulo: string;
  valor: number;
  noPrevisto: boolean;  // está no previsto da data dele (sai de lá se marcar)
  marcado: boolean;     // "pago hoje (antecipado)"
}

interface Props {
  arquivo: string;
  resultado: ResultadoConfronto;
  onAplicar: () => void;
  onFechar: () => void;
  outrasDatas?: OutraDataItem[];
  onToggleAntecipado?: (chave: string) => void;
}

export const PagamentoDoDiaModal: React.FC<Props> = ({ arquivo, resultado, onAplicar, onFechar, outrasDatas = [], onToggleAntecipado }) => {
  const { empresas, datas, ajustesAnterioresIds, ajustesAnterioresValor, reduzidosAnterioresIds } = resultado;
  const aIgualar = empresas.filter(e => e.ajuste !== 0);
  const tot = empresas.reduce((a, e) => ({
    previsto: a.previsto + e.previsto, pagtoDia: a.pagtoDia + e.pagtoDia, ajuste: a.ajuste + e.ajuste,
  }), { previsto: 0, pagtoDia: 0, ajuste: 0 });
  const variosDias = datas.length > 1;
  const temAnterior = ajustesAnterioresIds.length > 0 || reduzidosAnterioresIds.length > 0;
  const podeAplicar = aIgualar.length > 0 || temAnterior || (resultado.antecipacoes?.length ?? 0) > 0;
  const [abertas, setAbertas] = useState<Set<string>>(new Set());
  const k = (e: { data: string; empresa: string }) => `${e.data}-${e.empresa}`;
  const comDif = empresas.filter(e => e.diferencas.length > 0);
  const todasAbertas = comDif.length > 0 && comDif.every(e => abertas.has(k(e)));
  const alterna = (id: string) => setAbertas(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const colunas = variosDias ? 8 : 7;

  const exportar = () => {
    const linhas = empresas.flatMap(e => e.diferencas.map(d => ({
      'Dia': e.data, 'Empresa': e.empresa, 'Nome Empresa': e.nome, 'Situação': ROTULO[d.tipo].txt,
      'Prev Pagto Original': d.dataOriginal || '',
      'Cód Fornecedor': d.fornecCodigo, 'Fornecedor': d.fornecedor, 'Título': d.titulo || (d.calendario ? 'Calendário' : ''),
      'Previsto': d.previsto, 'Pagamento do Dia': d.pagtoDia, 'Diferença': d.diferenca,
    })));
    if (!linhas.length) { alert('Nenhum título diferente para exportar.'); return; }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(linhas), 'Diferenças');
    XLSX.writeFile(wb, `Pagamento do Dia x Previsto ${datas.join(' ').replace(/\//g, '-')}.xlsx`);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col">
        <div className="flex items-start justify-between p-5 border-b border-slate-800">
          <div>
            <h3 className="text-lg font-bold text-slate-100 flex items-center gap-2">
              <Scale className="w-5 h-5 text-amber-400" /> Pagamento do Dia × Previsto
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              {datas.length === 1 ? `Dia ${datas[0]}` : `Dias ${datas.join(', ')}`} · {arquivo}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {comDif.length > 0 && (
              <button onClick={() => setAbertas(todasAbertas ? new Set() : new Set(comDif.map(k)))}
                className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-[11px] font-bold">
                {todasAbertas ? 'Fechar detalhes' : 'Abrir todos os detalhes'}
              </button>
            )}
            <button onClick={exportar} title="Exporta os títulos diferentes (entrou / saiu / valor mudou) para Excel"
              className="px-2 py-1 rounded bg-emerald-700 hover:bg-emerald-600 border border-emerald-600 text-white text-[11px] font-bold flex items-center gap-1">
              <Download className="w-3 h-3" /> Exportar diferenças
            </button>
            <button onClick={onFechar} className="text-slate-500 hover:text-slate-200 ml-1"><X className="w-5 h-5" /></button>
          </div>
        </div>

        <div className="overflow-auto flex-1">
          <table className="w-full text-xs whitespace-nowrap">
            <thead className="bg-slate-800 text-slate-300 uppercase text-[10px] sticky top-0">
              <tr>
                {variosDias && <th className="px-3 py-2 text-left">Dia</th>}
                <th className="px-3 py-2 text-left">Empresa</th>
                <th className="px-3 py-2 text-right">Títulos</th>
                <th className="px-3 py-2 text-right" title="Títulos que entraram, saíram ou mudaram de valor">Diferentes</th>
                <th className="px-3 py-2 text-right">Previsto DFC</th>
                <th className="px-3 py-2 text-right">Pagamento do Dia</th>
                <th className="px-3 py-2 text-right">Diferença</th>
                <th className="px-3 py-2 text-left">Situação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {empresas.map(e => {
                const igualar = e.ajuste !== 0;
                const bancos = Object.entries(e.porBanco).filter(([, v]) => v).map(([b, v]) => `${b}: ${formatCurrency(v)}`).join(' · ');
                const aberta = abertas.has(k(e));
                const temDif = e.diferencas.length > 0;
                return (
                  <React.Fragment key={k(e)}>
                  <tr className={`${igualar ? 'bg-amber-400/10' : ''} ${temDif ? 'cursor-pointer hover:bg-slate-800/60' : ''}`}
                      onClick={temDif ? () => alterna(k(e)) : undefined}>
                    {variosDias && <td className="px-3 py-2 text-slate-300">{e.data}</td>}
                    <td className="px-3 py-2 text-slate-200 font-medium">
                      <span className="inline-flex items-center gap-1">
                        {temDif ? (aberta ? <ChevronDown className="w-3 h-3 text-slate-400" /> : <ChevronRight className="w-3 h-3 text-slate-400" />) : <span className="w-3" />}
                        {e.empresa} · {e.nome}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right text-slate-400">{e.titulos || '–'}</td>
                    <td className="px-3 py-2 text-right text-slate-300">{temDif ? e.diferencas.length : '–'}</td>
                    <td className="px-3 py-2 text-right text-slate-300">{formatCurrency(e.previsto)}</td>
                    <td className="px-3 py-2 text-right text-slate-200" title={bancos || undefined}>{formatCurrency(e.pagtoDia)}</td>
                    <td className={`px-3 py-2 text-right font-semibold ${e.diferenca > 1 ? 'text-amber-400' : e.diferenca < -1 ? 'text-sky-400' : 'text-slate-500'}`}>
                      {e.diferenca > 0 ? '+' : ''}{formatCurrency(e.diferenca)}
                    </td>
                    <td className="px-3 py-2">
                      {igualar
                        ? <span className={`px-2 py-0.5 rounded font-bold text-[10px] ${e.ajuste > 0 ? 'bg-amber-400 text-slate-900' : 'bg-sky-400 text-slate-900'}`}
                            title={e.ajuste > 0 ? 'Previsto menor — sobe para o valor da planilha' : 'Previsto maior — desce para o valor da planilha'}>
                            IGUALAR {e.ajuste > 0 ? '+' : ''}{formatCurrency(e.ajuste)}
                          </span>
                        : <span className="text-emerald-400 text-[11px] flex items-center gap-1"><Check className="w-3 h-3" /> Confere</span>}
                    </td>
                  </tr>
                  {aberta && (
                    <tr className="bg-slate-950/60">
                      <td colSpan={colunas} className="px-8 py-2">
                        <table className="w-full text-[11px]">
                          <thead className="text-slate-500 uppercase text-[9px]">
                            <tr>
                              <th className="py-1 text-left">Situação</th>
                              <th className="py-1 text-left">Fornecedor</th>
                              <th className="py-1 text-left">Título</th>
                              <th className="py-1 text-right">Previsto</th>
                              <th className="py-1 text-right">Pagamento do Dia</th>
                              <th className="py-1 text-right">Diferença</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/40">
                            {e.diferencas.map((d, i) => (
                              <tr key={i}>
                                <td className="py-1"><span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${ROTULO[d.tipo].cls}`}>{ROTULO[d.tipo].txt}{d.dataOriginal ? ` (${d.dataOriginal.slice(0, 5)})` : ''}</span></td>
                                <td className="py-1 text-slate-300">{d.fornecCodigo ? `${d.fornecCodigo} · ` : ''}{d.fornecedor}</td>
                                <td className="py-1 text-slate-400">{d.titulo || (d.calendario ? <span className="text-amber-400">Calendário</span> : '–')}</td>
                                <td className="py-1 text-right text-slate-400">{d.previsto ? formatCurrency(d.previsto) : '–'}</td>
                                <td className="py-1 text-right text-slate-300">{d.pagtoDia ? formatCurrency(d.pagtoDia) : '–'}</td>
                                <td className={`py-1 text-right font-semibold ${d.diferenca > 0 ? 'text-amber-400' : 'text-sky-400'}`}>{d.diferenca > 0 ? '+' : ''}{formatCurrency(d.diferenca)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
                );
              })}
            </tbody>
            <tfoot className="bg-slate-800/60 text-slate-200 font-bold">
              <tr>
                {variosDias && <td />}
                <td className="px-3 py-2">TOTAL</td>
                <td />
                <td className="px-3 py-2 text-right">{empresas.reduce((a, e) => a + e.diferencas.length, 0) || ''}</td>
                <td className="px-3 py-2 text-right">{formatCurrency(tot.previsto)}</td>
                <td className="px-3 py-2 text-right">{formatCurrency(tot.pagtoDia)}</td>
                <td className="px-3 py-2 text-right">{formatCurrency(tot.pagtoDia - tot.previsto)}</td>
                <td className={`px-3 py-2 ${tot.ajuste >= 0 ? 'text-amber-400' : 'text-sky-400'}`}>{aIgualar.length ? `Ajuste: ${tot.ajuste > 0 ? '+' : ''}${formatCurrency(tot.ajuste)}` : ''}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        {outrasDatas.length > 0 && (
          <div className="px-5 py-3 border-t border-slate-800 bg-emerald-950/20 max-h-48 overflow-auto">
            <p className="text-[11px] text-slate-300 font-bold mb-1">
              Títulos da planilha com outra data ({outrasDatas.length}) — fora do confronto do dia {datas[0]}. Marque os que foram <span className="text-emerald-300">pagos hoje (antecipados)</span>:
            </p>
            <table className="w-full text-[11px] whitespace-nowrap">
              <tbody className="divide-y divide-slate-800/40">
                {outrasDatas.map(o => (
                  <tr key={o.chave} className={o.marcado ? 'text-emerald-200' : 'text-slate-400'}>
                    <td className="py-1 pr-2 w-6">
                      <input type="checkbox" checked={o.marcado} onChange={() => onToggleAntecipado?.(o.chave)} className="accent-emerald-500 cursor-pointer" />
                    </td>
                    <td className="py-1 pr-3">Prev Pagto {o.data}</td>
                    <td className="py-1 pr-3">{o.empresa} · {o.nomeEmpresa}</td>
                    <td className="py-1 pr-3">{o.fornecedor}</td>
                    <td className="py-1 pr-3">{o.titulo || '–'}</td>
                    <td className="py-1 pr-3 text-right">{formatCurrency(o.valor)}</td>
                    <td className="py-1 text-[10px]">
                      {o.marcado
                        ? (o.noPrevisto ? `entra em ${datas[0]} e sai do previsto de ${o.data}` : `entra em ${datas[0]} (não estava no previsto de ${o.data})`)
                        : (o.noPrevisto ? `no previsto de ${o.data}` : 'não está no previsto')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="p-4 border-t border-slate-800 text-[11px] text-slate-400 space-y-1">
          <p>Conferência pelo <b>dia do pagamento</b> (Prev Pagto da planilha × data do previsto no DFC). Clique na empresa para ver título a título o que <b>entrou</b>, <b>saiu</b> ou <b>mudou de valor</b>.</p>
          <p><b>Igualar</b> deixa o previsto de cada empresa igual ao da planilha, <b>menor ou maior</b>, título a título: o que <b>saiu</b> é zerado e o que veio com valor <b>menor</b> é reduzido (o valor original fica guardado); o que <b>entrou</b> ou <b>subiu</b> entra como lançamento de ajuste (etiqueta <b>AJ</b>), <b>um por título</b>, com o fornecedor da planilha e o tipo de fluxo herdado do previsto do título, da obrigação do Calendário que ele substitui ou do histórico do fornecedor (sem nenhum deles, cai em Fornecedores). No FC Diário vai para o Banestes.</p>
          {temAnterior && (
            <p className="text-amber-300">Já existe ajuste deste dia ({ajustesAnterioresIds.length} AJ, {formatCurrency(ajustesAnterioresValor)}{reduzidosAnterioresIds.length ? `; ${reduzidosAnterioresIds.length} título(s) reduzido(s)` : ''}) — ele será desfeito e substituído por este.</p>
          )}
        </div>

        <div className="flex justify-end gap-3 p-4 border-t border-slate-800">
          <button onClick={onFechar} className="px-4 py-2 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold">
            {podeAplicar ? 'Cancelar' : 'Fechar'}
          </button>
          {podeAplicar && (
            <button onClick={onAplicar} className="px-4 py-2 rounded bg-amber-500 hover:bg-amber-400 text-slate-900 text-xs font-bold flex items-center gap-2">
              <Check className="w-4 h-4" />
              {aIgualar.length > 0
                ? `Igualar ${aIgualar.length} empresa${aIgualar.length > 1 ? 's' : ''}`
                : 'Remover ajuste anterior'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
