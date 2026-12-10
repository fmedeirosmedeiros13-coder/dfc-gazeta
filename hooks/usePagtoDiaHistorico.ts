/**
 * hooks/usePagtoDiaHistorico.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Histórico DIA A DIA da conferência "Pagamento do Dia × Previsto".
 *
 * Cada vez que a planilha do Pagamento do Dia é importada, o confronto daquele
 * dia (por empresa: previsto original × realizado da planilha, e os títulos
 * diferentes) fica guardado aqui — um registro por dia. Reimportar o mesmo dia
 * SUBSTITUI o registro. É a base do Relatório Mensal "Real × Previsto".
 *
 * Fica numa tabela própria do IndexedDB ('pagto-dia-historico'): "Limpar"
 * pagamentos, trocar o previsto da semana etc. NÃO apagam o histórico. Entra
 * no Salvar/Restaurar backup.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { useCallback, useEffect, useState } from 'react';
import { DB_NAME, DB_VERSION, ensureAllStores, warnDbBlocked, releaseOnUpgrade } from '../utils/idb';
import { parseDate } from '../utils/finance';
import type { ResultadoConfronto, DiferencaTitulo } from '../utils/pagamentoDoDia';

const STORE = 'pagto-dia-historico';

export interface PagtoDiaEmpresa {
  empresa: string;
  nome: string;
  previsto: number;   // previsto original do DFC (sem o ajuste AJ PAGTO DIA)
  realizado: number;  // Pagamento do Dia (planilha)
  diferencas: DiferencaTitulo[];
  /** Todos os títulos do dia (pagos e/ou previstos) — abre o dia por fornecedor no relatório.
   *  Registros gravados antes desta versão não têm (reimportar o dia preenche). */
  titulos?: { fornecedor: string; fornecCodigo: string; titulo: string; previsto: number; realizado: number }[];
}

export interface PagtoDiaRegistro {
  id: string;          // yyyy-mm-dd
  data: string;        // dd/mm/aaaa
  salvoEm: number;     // Unix ms
  arquivo: string;
  empresas: PagtoDiaEmpresa[];
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => ensureAllStores(req.result);
    req.onblocked = () => warnDbBlocked();
    req.onsuccess = () => resolve(releaseOnUpgrade(req.result));
    req.onerror   = () => reject(req.error);
  });
}

async function run(mode: IDBTransactionMode, fn: (st: IDBObjectStore) => IDBRequest | void): Promise<any> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req ? (req as IDBRequest).result : undefined);
    tx.onerror    = () => reject(tx.error);
  });
}

const brToISO = (br: string) => { const [d, m, y] = br.split('/'); return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`; };

/** Converte o confronto (pode ter mais de um dia) em registros, um por dia. */
export function registrosDoConfronto(res: ResultadoConfronto, arquivo: string): PagtoDiaRegistro[] {
  const agora = Date.now();
  return res.datas.map(data => ({
    id: brToISO(data),
    data,
    salvoEm: agora,
    arquivo,
    empresas: res.empresas.filter(e => e.data === data).map(e => ({
      empresa: e.empresa, nome: e.nome, previsto: e.previsto, realizado: e.pagtoDia, diferencas: e.diferencas,
      titulos: e.titulosTodos.map(t => ({ fornecedor: t.fornecedor, fornecCodigo: t.fornecCodigo, titulo: t.titulo, previsto: t.previsto, realizado: t.pagtoDia })),
    })),
  }));
}

export function usePagtoDiaHistorico() {
  const [registros, setRegistros] = useState<PagtoDiaRegistro[]>([]);

  const recarregar = useCallback(async () => {
    try {
      const list = (await run('readonly', st => st.getAll())) as PagtoDiaRegistro[];
      setRegistros((list || []).sort((a, b) => parseDate(a.data) - parseDate(b.data)));
    } catch { /* IndexedDB indisponível — segue sem histórico */ }
  }, []);

  useEffect(() => { recarregar(); }, [recarregar]);

  /** Grava (ou substitui) o(s) dia(s) do confronto. */
  const salvar = useCallback(async (res: ResultadoConfronto, arquivo: string) => {
    try {
      const regs = registrosDoConfronto(res, arquivo);
      await run('readwrite', st => { regs.forEach(r => st.put(r)); });
      await recarregar();
    } catch (err) { console.error('[pagto-dia] não foi possível salvar o histórico', err); }
  }, [recarregar]);

  const excluir = useCallback(async (id: string) => {
    try { await run('readwrite', st => st.delete(id)); await recarregar(); } catch { /* ignora */ }
  }, [recarregar]);

  return { registros, salvar, excluir };
}
