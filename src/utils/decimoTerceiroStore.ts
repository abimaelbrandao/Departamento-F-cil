import { FolhaEmpregado } from '../types/dp';
import { auth } from '../firebase';

export interface Parametro13Empregado {
  avos: number;
  percentualAdiantamento: number;
  mediasVariaveis: number;
  adiantamentoPagoManual?: number;
}

export interface Estado13AnoEmpresa {
  parametrosPorEmpregado: Record<string, Parametro13Empregado>;
  folhasPrimeiraParcela: FolhaEmpregado[];
  folhasParcelaFinal: FolhaEmpregado[];
  folhasParcelaUnica?: FolhaEmpregado[];
  ultimaAtualizacao?: string;
}

export interface Situacao13EmpregadoAno {
  ano: number;
  folhaPrimeiraParcela?: FolhaEmpregado;
  folhaParcelaFinal?: FolhaEmpregado;
  folhaParcelaUnica?: FolhaEmpregado;
  temCalculo: boolean;
  primeiraParcelaCalculada: boolean;
  primeiraParcelaPaga: boolean;
  parcelaFinalCalculada: boolean;
  parcelaFinalPaga: boolean;
  parcelaUnicaCalculada: boolean;
  parcelaUnicaPaga: boolean;
  integralOuFinalPago: boolean;
  valorPrimeiraParcela: number;
  valorParcelaFinalBruto: number;
  valorParcelaFinalLiquido: number;
  valorParcelaUnicaBruto: number;
  valorParcelaUnicaLiquido: number;
  avosPagosIntegral: number;
}

export const STORAGE_KEY_13 = 'df_13_salario_v1';

function getScopedStorageKey13(): string {
  try {
    const uid = auth.currentUser?.uid;
    return uid ? `${STORAGE_KEY_13}__${uid.replace(/[^a-zA-Z0-9_-]/g, '_')}` : `${STORAGE_KEY_13}__anon`;
  } catch {
    return `${STORAGE_KEY_13}__anon`;
  }
}

export function carregarStore13(): Record<string, Estado13AnoEmpresa> {
  try {
    if (typeof window === 'undefined') return {};
    const raw = localStorage.getItem(getScopedStorageKey13());
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function salvarStore13(store: Record<string, Estado13AnoEmpresa>): void {
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(getScopedStorageKey13(), JSON.stringify(store));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function folhaEstaPaga(folha?: FolhaEmpregado): boolean {
  return Boolean(folha && (folha.statusPagamento === 'PAGO' || folha.statusPagamento === 'RECIBO_ASSINADO'));
}

export function consultarSituacao13EmpregadoAno(
  empresaId: string,
  ano: number,
  empregadoId: string
): Situacao13EmpregadoAno {
  const store = carregarStore13();
  const chave = `${empresaId}_${ano}`;
  const estado = store[chave];

  const folhaPrimeiraParcela = estado?.folhasPrimeiraParcela?.find(f => f.empregadoId === empregadoId);
  const folhaParcelaFinal = estado?.folhasParcelaFinal?.find(f => f.empregadoId === empregadoId);
  const folhaParcelaUnica = estado?.folhasParcelaUnica?.find(f => f.empregadoId === empregadoId);

  const primeiraParcelaCalculada = Boolean(folhaPrimeiraParcela);
  const primeiraParcelaPaga = folhaEstaPaga(folhaPrimeiraParcela);

  const parcelaFinalCalculada = Boolean(folhaParcelaFinal);
  const parcelaFinalPaga = folhaEstaPaga(folhaParcelaFinal);

  const parcelaUnicaCalculada = Boolean(folhaParcelaUnica);
  const parcelaUnicaPaga = folhaEstaPaga(folhaParcelaUnica);

  const integralOuFinalPago = parcelaFinalPaga || parcelaUnicaPaga;
  const temCalculo = primeiraParcelaCalculada || parcelaFinalCalculada || parcelaUnicaCalculada;

  const avosPagosIntegral = parcelaUnicaPaga
    ? (folhaParcelaUnica?.avos13 ?? 12)
    : parcelaFinalPaga
    ? (folhaParcelaFinal?.avos13 ?? 12)
    : 0;

  return {
    ano,
    folhaPrimeiraParcela,
    folhaParcelaFinal,
    folhaParcelaUnica,
    temCalculo,
    primeiraParcelaCalculada,
    primeiraParcelaPaga,
    parcelaFinalCalculada,
    parcelaFinalPaga,
    parcelaUnicaCalculada,
    parcelaUnicaPaga,
    integralOuFinalPago,
    valorPrimeiraParcela: folhaPrimeiraParcela?.valorLiquido || folhaPrimeiraParcela?.totalProventos || 0,
    valorParcelaFinalBruto: folhaParcelaFinal?.totalProventos || 0,
    valorParcelaFinalLiquido: folhaParcelaFinal?.valorLiquido || 0,
    valorParcelaUnicaBruto: folhaParcelaUnica?.totalProventos || 0,
    valorParcelaUnicaLiquido: folhaParcelaUnica?.valorLiquido || 0,
    avosPagosIntegral,
  };
}
