import React, { useState, useEffect } from 'react';
import { Empregado, Empresa, RescisaoSimulada, MotivoRescisao, PeriodoFerias, OpcoesRescisao, Status13NaRescisao } from '../types/dp';
import { api } from '../services/api';
import { calcularRescisaoCompleta } from '../services/calculosFeriasRescisao';
import { consultarSituacao13EmpregadoAno, Situacao13EmpregadoAno } from '../utils/decimoTerceiroStore';
import { formatarMoeda, formatarData } from '../utils/formatters';
import { gerarTRCTeHomologacaoPDF } from '../utils/pdfGenerator';
import { PDFPreviewModal } from './PDFPreviewModal';
import {
  X,
  Calculator,
  FileText,
  CheckCircle2,
  AlertTriangle,
  Download,
  ShieldAlert,
  RotateCcw,
  Umbrella,
  SlidersHorizontal,
  Ban,
  Landmark,
  Gift,
} from 'lucide-react';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  empregado: Empregado | null;
  empresa: Empresa;
  periodosFerias?: PeriodoFerias[];
  onRescisaoConfirmada: () => void;
}

export const TerminationSimulatorModal: React.FC<Props> = ({
  isOpen,
  onClose,
  empregado,
  empresa,
  periodosFerias = [],
  onRescisaoConfirmada,
}) => {
  const [motivo, setMotivo] = useState<MotivoRescisao>('SEM_JUSTA_CAUSA_EMPREGADOR');
  const [dataDesligamento, setDataDesligamento] = useState(new Date().toISOString().split('T')[0]);
  const [tipoAviso, setTipoAviso] = useState<'INDENIZADO' | 'TRABALHADO' | 'DISPENSADO'>('INDENIZADO');
  const [saldoFGTSComprovado, setSaldoFGTSComprovado] = useState<number>(0);
  const [adiantamentoJaPago, setAdiantamentoJaPago] = useState<number>(0);

  // Controles de Férias Devidas ao Trabalhador
  const [diasFeriasVencidasOverride, setDiasFeriasVencidasOverride] = useState<number | null>(null);
  const [incluirDobraFerias, setIncluirDobraFerias] = useState<boolean>(true);
  const [incluirFeriasProporcionais, setIncluirFeriasProporcionais] = useState<boolean>(true);
  const [incluirFeriasAvisoPrevio, setIncluirFeriasAvisoPrevio] = useState<boolean>(true);

  // Controles de 13º Salário (Não Pago vs Adiantamento Pago vs Parcela Única / Final Paga)
  const [status13NaRescisao, setStatus13NaRescisao] = useState<Status13NaRescisao>('NAO_PAGO');
  const [avos13JaPagos, setAvos13JaPagos] = useState<number | null>(null);
  const [incluir13SobreAvisoSeIntegralPago, setIncluir13SobreAvisoSeIntegralPago] = useState<boolean>(true);
  const [situacao13, setSituacao13] = useState<Situacao13EmpregadoAno | null>(null);

  // Controles de Descontos na Rescisão ("descontar ou não valores")
  const [aplicarDescontos, setAplicarDescontos] = useState<boolean>(true);
  const [descontarINSS, setDescontarINSS] = useState<boolean>(true);
  const [descontarIRRF, setDescontarIRRF] = useState<boolean>(true);
  const [descontarAvisoPrevio, setDescontarAvisoPrevio] = useState<boolean>(true);
  const [descontarAdiantamento, setDescontarAdiantamento] = useState<boolean>(true);
  const [descontarAdiantamento13, setDescontarAdiantamento13] = useState<boolean>(false);
  const [adiantamento13Pago, setAdiantamento13Pago] = useState<number>(0);
  const [descontarPensao, setDescontarPensao] = useState<boolean>(true);
  const [descontarFaltas, setDescontarFaltas] = useState<boolean>(false);
  const [faltasDiasDesconto, setFaltasDiasDesconto] = useState<number>(0);
  const [descontarOutros, setDescontarOutros] = useState<boolean>(false);
  const [outrosDescontosValor, setOutrosDescontosValor] = useState<number>(0);
  const [outrosDescontosDescricao, setOutrosDescontosDescricao] = useState<string>('');

  // Controles de Rescisão Por Fora (FGTS Mensal do Período + Multa 40%)
  const [incluirFGTSMensaisRescisao, setIncluirFGTSMensaisRescisao] = useState<boolean>(false);
  const [incluirMulta40FGTSRescisao, setIncluirMulta40FGTSRescisao] = useState<boolean>(false);

  // Férias carregadas da API caso o prop venha vazio
  const [feriasCarregadas, setFeriasCarregadas] = useState<PeriodoFerias[]>([]);

  // Campos para o Termo de Homologação
  const [ressalvas, setRessalvas] = useState<string>('');
  const [isMinuta, setIsMinuta] = useState<boolean>(true);

  // Estado para o modal de pré-visualização do PDF
  const [previewModalAberto, setPreviewModalAberto] = useState(false);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [previewTitulo, setPreviewTitulo] = useState<string>('');

  const [simulacao, setSimulacao] = useState<RescisaoSimulada | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erroSimulacao, setErroSimulacao] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  const [cancelando, setCancelando] = useState(false);
  const [confirmandoDialogo, setConfirmandoDialogo] = useState<false | 'CONFIRMAR' | 'CANCELAR'>(false);
  const [motivoCancelamento, setMotivoCancelamento] = useState('');

  const anoDesligamentoAtual = Number((dataDesligamento || '').split('-')[0]) || new Date().getFullYear();

  useEffect(() => {
    if (isOpen && empregado) {
      setConfirmandoDialogo(false);
      setErroSimulacao(null);
      setMotivoCancelamento('');
      setDiasFeriasVencidasOverride(null);
      setIncluirDobraFerias(true);
      setIncluirFeriasProporcionais(true);
      setIncluirFeriasAvisoPrevio(true);
      setAplicarDescontos(true);
      setDescontarINSS(true);
      setDescontarIRRF(true);
      setDescontarAvisoPrevio(true);
      setDescontarAdiantamento(true);
      setDescontarPensao(true);
      setDescontarFaltas(false);
      setFaltasDiasDesconto(0);
      setDescontarOutros(false);
      setOutrosDescontosValor(0);
      setOutrosDescontosDescricao('');
      setIncluirFGTSMensaisRescisao(false);
      setIncluirMulta40FGTSRescisao(false);

      if (empregado.dataDesligamento) {
        setDataDesligamento(empregado.dataDesligamento);
      }
      setIsMinuta(empregado.status !== 'desligado');

      if ((!periodosFerias || periodosFerias.length === 0) && empresa?.id) {
        api.getFerias(empresa.id).then(list => {
          if (Array.isArray(list)) setFeriasCarregadas(list);
        }).catch(() => {});
      }
    }
  }, [isOpen, empregado?.id, empresa?.id]);

  // Carrega situação real de pagamento do 13º no exercício do desligamento
  useEffect(() => {
    if (!isOpen || !empregado || !empresa?.id) return;
    const dataEfetiva = empregado.dataDesligamento || dataDesligamento;
    const anoRef = Number((dataEfetiva || '').split('-')[0]) || anoDesligamentoAtual;
    const sit = consultarSituacao13EmpregadoAno(empresa.id, anoRef, empregado.id);
    setSituacao13(sit);
    setIncluir13SobreAvisoSeIntegralPago(true);

    if (sit.integralOuFinalPago) {
      setStatus13NaRescisao('INTEGRAL_PAGO');
      setDescontarAdiantamento13(false);
      setAdiantamento13Pago(0);
      setAvos13JaPagos(sit.avosPagosIntegral || null);
    } else if (sit.primeiraParcelaPaga) {
      setStatus13NaRescisao('ADIANTAMENTO_PAGO');
      setDescontarAdiantamento13(true);
      setAdiantamento13Pago(sit.valorPrimeiraParcela);
      setAvos13JaPagos(null);
    } else {
      setStatus13NaRescisao('NAO_PAGO');
      setDescontarAdiantamento13(false);
      setAdiantamento13Pago(0);
      setAvos13JaPagos(null);
    }
  }, [isOpen, empregado?.id, empresa?.id, anoDesligamentoAtual]);

  const feriasEfetivas = (periodosFerias && periodosFerias.length > 0 ? periodosFerias : feriasCarregadas)
    .filter(f => f.empregadoId === empregado?.id);

  const opcoesAtuais: OpcoesRescisao = {
    diasFeriasVencidasOverride,
    incluirDobraFerias,
    incluirFeriasProporcionais,
    incluirFeriasAvisoPrevio,
    status13NaRescisao,
    avos13JaPagos,
    incluir13SobreAvisoSeIntegralPago,
    aplicarDescontos,
    descontarINSS,
    descontarIRRF,
    descontarAvisoPrevio,
    descontarAdiantamento,
    descontarAdiantamento13,
    adiantamento13Pago,
    descontarPensao,
    descontarFaltas,
    faltasDiasDesconto,
    descontarOutros,
    outrosDescontosValor,
    outrosDescontosDescricao,
    rescisaoPorFora: incluirFGTSMensaisRescisao || incluirMulta40FGTSRescisao,
    incluirFGTSMensaisRescisao,
    incluirMulta40FGTSRescisao,
  };

  useEffect(() => {
    if (isOpen && empregado) {
      executarSimulacao();
    }
  }, [
    isOpen,
    empregado?.id,
    motivo,
    dataDesligamento,
    tipoAviso,
    saldoFGTSComprovado,
    adiantamentoJaPago,
    diasFeriasVencidasOverride,
    incluirDobraFerias,
    incluirFeriasProporcionais,
    incluirFeriasAvisoPrevio,
    status13NaRescisao,
    avos13JaPagos,
    incluir13SobreAvisoSeIntegralPago,
    aplicarDescontos,
    descontarINSS,
    descontarIRRF,
    descontarAvisoPrevio,
    descontarAdiantamento,
    descontarAdiantamento13,
    adiantamento13Pago,
    descontarPensao,
    descontarFaltas,
    faltasDiasDesconto,
    descontarOutros,
    outrosDescontosValor,
    outrosDescontosDescricao,
    incluirFGTSMensaisRescisao,
    incluirMulta40FGTSRescisao,
    feriasEfetivas.length,
  ]);

  if (!isOpen || !empregado) return null;

  const executarSimulacao = async () => {
    try {
      setCarregando(true);
      setErroSimulacao(null);
      const res = await api.simularRescisao({
        empregadoId: empregado.id,
        motivo,
        dataDesligamento,
        tipoAviso,
        saldoFGTSComprovado,
        adiantamentoPago: adiantamentoJaPago,
        empregado,
        periodosFerias: feriasEfetivas,
        opcoes: opcoesAtuais,
      });
      setSimulacao(res);
    } catch (err: any) {
      console.error('Erro ao simular rescisão:', err);
      // Contingência imediata client-side caso falhe validação remota
      try {
        const localSim = calcularRescisaoCompleta(
          empregado,
          motivo,
          dataDesligamento,
          tipoAviso,
          Number(saldoFGTSComprovado || 0),
          Number(adiantamentoJaPago || 0),
          feriasEfetivas,
          opcoesAtuais
        );
        setSimulacao(localSim);
      } catch (calcErr: any) {
        setErroSimulacao(err?.message || calcErr?.message || 'Não foi possível calcular a simulação da rescisão.');
      }
    } finally {
      setCarregando(false);
    }
  };

  const obterSimulacaoAtualizada = (): RescisaoSimulada => {
    const base =
      simulacao ||
      calcularRescisaoCompleta(
        empregado,
        motivo,
        dataDesligamento,
        tipoAviso,
        Number(saldoFGTSComprovado || 0),
        Number(adiantamentoJaPago || 0),
        feriasEfetivas,
        opcoesAtuais
      );
    return {
      ...base,
      ressalvas: ressalvas.trim(),
      isMinuta,
    };
  };

  const handleGerarTRCTeHomologacao = (abrirPreview: boolean = true) => {
    try {
      setErroSimulacao(null);
      const simAtual = obterSimulacaoAtualizada();
      if (!simulacao) setSimulacao(simAtual);

      if (abrirPreview) {
        const url = gerarTRCTeHomologacaoPDF(simAtual, empresa, empregado, { returnBlobUrl: true }) as string;
        if (!url) {
          setErroSimulacao('Não foi possível gerar a pré-visualização do TRCT.');
          return;
        }
        setPreviewBlobUrl(url);
        setPreviewTitulo(`TRCT e Homologação de Rescisão - ${empregado.nomeCompleto}`);
        setPreviewModalAberto(true);
      } else {
        gerarTRCTeHomologacaoPDF(simAtual, empresa, empregado);
      }
    } catch (err: any) {
      console.error('Erro ao gerar TRCT e Homologação:', err);
      setErroSimulacao(err?.message || 'Erro ao gerar o PDF do TRCT e Termo de Homologação.');
    }
  };

  const handleConfirmarDesligamento = async () => {
    const simAtual = obterSimulacaoAtualizada();

    try {
      setConfirmando(true);
      setErroSimulacao(null);
      simAtual.status = 'CONFIRMADA';
      simAtual.isMinuta = false;
      await api.confirmarRescisao(simAtual, empregado);
      setIsMinuta(false);
      setConfirmandoDialogo(false);
      onRescisaoConfirmada();
      onClose();
    } catch (err: any) {
      console.error('Erro ao confirmar rescisão:', err);
      setErroSimulacao(err?.message || 'Erro ao confirmar e homologar rescisão.');
    } finally {
      setConfirmando(false);
    }
  };

  const handleCancelarRescisao = async () => {
    try {
      setCancelando(true);
      setErroSimulacao(null);
      await api.cancelarRescisao({
        empregadoId: empregado.id,
        rescisaoId: simulacao?.id,
        motivo: motivoCancelamento.trim() || 'Cancelamento solicitado no simulador de rescisão',
        empregado,
      });
      setConfirmandoDialogo(false);
      onRescisaoConfirmada();
      onClose();
    } catch (err: any) {
      console.error('Erro ao cancelar rescisão:', err);
      setErroSimulacao(err?.message || 'Erro ao cancelar rescisão.');
    } finally {
      setCancelando(false);
    }
  };

  const totalFeriasExibicao = simulacao
    ? (simulacao.totalFeriasDevidas ??
        Math.round(
          ((simulacao.feriasVencidasComTerco || 0) +
            (simulacao.feriasDobradasComTerco || 0) +
            (simulacao.feriasProporcionaisComTerco || 0) +
            (simulacao.feriasAvisoPrevioComTerco || 0)) *
            100
        ) / 100)
    : 0;

  const diasFeriasVencidasDetectados =
    simulacao?.detalhamentoFerias?.periodosVencidos?.reduce((acc, p) => acc + p.diasDevidos, 0) ?? 0;

  const limiteArt477Par5 = simulacao?.remuneracaoMesAnterior || empregado.salarioBase || 0;
  const descontosExcedemRemuneracao =
    aplicarDescontos && simulacao ? simulacao.totalDescontos > limiteArt477Par5 && limiteArt477Par5 > 0 : false;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 dark:bg-black/80 backdrop-blur-xs">
      <div className="relative w-full max-w-5xl bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col max-h-[92vh] transition-colors">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/90">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400 rounded-xl">
              <Calculator className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-rose-700 dark:text-rose-400 bg-rose-100/60 dark:bg-rose-950/60 px-2 py-0.5 rounded">
                  Simulador de Desligamento
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">Prévia de TRCT, Férias &amp; FGTS</span>
              </div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                {empregado.nomeCompleto} (Matrícula {empregado.matricula}) · Admissão {formatarData(empregado.dataAdmissao)}
              </h2>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto space-y-5">
          {/* Parâmetros da Simulação */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 p-4 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700">
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">Motivo do Desligamento</label>
              <select
                value={motivo}
                onChange={e => setMotivo(e.target.value as MotivoRescisao)}
                className="w-full text-xs border border-slate-300 dark:border-slate-600 rounded-lg p-2 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-medium"
              >
                <option value="SEM_JUSTA_CAUSA_EMPREGADOR">Dispensa Sem Justa Causa pelo Empregador</option>
                <option value="PEDIDO_DEMISSAO_EMPREGADO">Pedido de Demissão pelo Empregado</option>
                <option value="ACORDO_CONSENSUAL_484A">Acordo Mútuo / Consensual (Art. 484-A CLT)</option>
                <option value="TERMINO_CONTRATO_EXPERIENCIA">Término Normal de Contrato de Experiência</option>
                <option value="RESCISAO_ANTECIPADA_EXPERIENCIA">Rescisão Antecipada de Experiência</option>
                <option value="COM_JUSTA_CAUSA_EMPREGADOR">Demissão com Justa Causa (Falta Grave)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">Data do Desligamento</label>
              <input
                type="date"
                value={dataDesligamento}
                onChange={e => setDataDesligamento(e.target.value)}
                className="w-full text-xs border border-slate-300 dark:border-slate-600 rounded-lg p-2 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-medium"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">Modalidade de Aviso Prévio</label>
              <select
                value={tipoAviso}
                onChange={e => setTipoAviso(e.target.value as any)}
                className="w-full text-xs border border-slate-300 dark:border-slate-600 rounded-lg p-2 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-medium"
              >
                <option value="INDENIZADO">Aviso Prévio Indenizado (Lei 12.506)</option>
                <option value="TRABALHADO">Aviso Prévio Trabalhado (Redução 2h ou 7 dias)</option>
                <option value="DISPENSADO">Dispensado do Cumprimento</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Saldo FGTS Comprovado no Extrato (R$)
              </label>
              <input
                type="number"
                step="0.01"
                placeholder="0.00 (Deixe 0 para estimar)"
                value={saldoFGTSComprovado || ''}
                onChange={e => setSaldoFGTSComprovado(Number(e.target.value))}
                className="w-full text-xs border border-slate-300 dark:border-slate-600 rounded-lg p-2 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              />
              <span className="text-[10px] text-slate-500 dark:text-slate-400">Base para cálculo da multa rescisória (40% ou 20%)</span>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Adiantamento Já Pago no Mês (R$)
              </label>
              <input
                type="number"
                step="0.01"
                placeholder="0.00"
                value={adiantamentoJaPago || ''}
                onChange={e => setAdiantamentoJaPago(Number(e.target.value))}
                className="w-full text-xs border border-slate-300 dark:border-slate-600 rounded-lg p-2 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              />
              <span className="text-[10px] text-slate-500 dark:text-slate-400">Deduz na rescisão (quando descontos habilitados)</span>
            </div>

            <div className="flex flex-col justify-end">
              <span className="text-xs text-slate-600 dark:text-slate-400 font-medium">Prazo Legal de Pagamento (Art. 477):</span>
              <span className="text-xs font-bold text-blue-700 dark:text-blue-400 mt-1">
                Até {simulacao?.dataLimitePagamento ? formatarData(simulacao.dataLimitePagamento) : '-'} (10 dias corridos)
              </span>
            </div>
          </div>

          {carregando && !simulacao && (
            <div className="p-4 bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 rounded-xl text-xs font-semibold text-blue-800 dark:text-blue-300 flex items-center gap-2">
              <Calculator className="w-4 h-4 animate-pulse" />
              <span>Calculando verbas rescisórias, férias devidas, 13º proporcional e multa do FGTS...</span>
            </div>
          )}

          {erroSimulacao && (
            <div className="p-3.5 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 rounded-xl text-xs font-semibold text-rose-800 dark:text-rose-300 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{erroSimulacao}</span>
              </div>
              <button
                type="button"
                onClick={executarSimulacao}
                className="px-3 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-[11px] font-bold shrink-0"
              >
                Tentar Novamente
              </button>
            </div>
          )}

          {simulacao && (
            <div className="space-y-5">
              {/* CARDS RESUMO */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="p-3.5 bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded-xl">
                  <span className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300 uppercase">Total Bruto Rescisório</span>
                  <div className="text-xl font-black text-emerald-700 dark:text-emerald-400 mt-1">
                    {formatarMoeda(simulacao.totalBruto)}
                  </div>
                  <span className="text-[10px] text-emerald-700/80 dark:text-emerald-400/80">
                    Inclui {formatarMoeda(totalFeriasExibicao)} de férias devidas (+1/3)
                  </span>
                </div>

                <div className="p-3.5 bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 rounded-xl">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-rose-800 dark:text-rose-300 uppercase">Total de Descontos</span>
                    {!aplicarDescontos && (
                      <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        Isento / Desativado
                      </span>
                    )}
                  </div>
                  <div className="text-xl font-black text-rose-700 dark:text-rose-400 mt-1">
                    {formatarMoeda(simulacao.totalDescontos)}
                  </div>
                  <span className="text-[10px] text-rose-700/80 dark:text-rose-400/80">
                    {aplicarDescontos
                      ? 'INSS, IRRF, aviso, adiantamentos e deduções marcadas'
                      : 'Opção "Não descontar valores" ativa (sem deduções)'}
                  </span>
                </div>

                <div className="p-3.5 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 rounded-xl">
                  <span className="text-[11px] font-bold text-blue-800 dark:text-blue-300 uppercase">Líquido a Pagar ao Trabalhador</span>
                  <div className="text-xl font-black text-blue-700 dark:text-blue-400 mt-1">
                    {formatarMoeda(simulacao.liquidoRescisao)}
                  </div>
                  <span className="text-[10px] text-blue-700/80 dark:text-blue-400/80">Valor líquido garantido no TRCT</span>
                </div>
              </div>

              {/* BLOCO DEDICADO: FÉRIAS DEVIDAS AO TRABALHADOR */}
              <div className="p-4 bg-cyan-50/60 dark:bg-cyan-950/25 border border-cyan-200 dark:border-cyan-900/80 rounded-xl space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 bg-cyan-100 dark:bg-cyan-900/60 text-cyan-800 dark:text-cyan-300 rounded-lg">
                      <Umbrella className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-xs font-extrabold uppercase tracking-wider text-cyan-950 dark:text-cyan-200">
                        Férias Devidas ao Trabalhador na Rescisão (Art. 146 &amp; 137 CLT)
                      </h3>
                      <p className="text-[11px] text-cyan-800/80 dark:text-cyan-300/80">
                        Apuração automática de férias vencidas, dobra legal, proporcionais, reflexo do aviso prévio e +1/3 constitucional (isentas de INSS/IRRF).
                      </p>
                    </div>
                  </div>
                  <div className="text-left sm:text-right shrink-0 bg-white dark:bg-slate-900 px-3 py-1.5 rounded-lg border border-cyan-200 dark:border-cyan-800">
                    <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 block">Total Férias Devidas (+1/3)</span>
                    <span className="text-sm font-black text-cyan-800 dark:text-cyan-300 font-mono">
                      {formatarMoeda(totalFeriasExibicao)}
                    </span>
                  </div>
                </div>

                {/* 4 Cards das Parcelas de Férias */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-cyan-200/80 dark:border-cyan-900/60">
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase block">
                      Férias Vencidas + 1/3
                    </span>
                    <span className="text-sm font-extrabold text-slate-900 dark:text-slate-100 font-mono block mt-0.5">
                      {formatarMoeda(simulacao.feriasVencidasComTerco || 0)}
                    </span>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400">
                      {simulacao.diasFeriasVencidas || 0} dias (Base {formatarMoeda(simulacao.feriasVencidasBase || 0)} + 1/3)
                    </span>
                  </div>

                  <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-cyan-200/80 dark:border-cyan-900/60">
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase block">
                      Dobra Férias (Art. 137)
                    </span>
                    <span className="text-sm font-extrabold text-amber-700 dark:text-amber-400 font-mono block mt-0.5">
                      {formatarMoeda(simulacao.feriasDobradasComTerco || 0)}
                    </span>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400">
                      {simulacao.diasFeriasVencidasDobradas || 0} dias com concessivo vencido
                    </span>
                  </div>

                  <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-cyan-200/80 dark:border-cyan-900/60">
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase block">
                      Férias Proporcionais + 1/3
                    </span>
                    <span className="text-sm font-extrabold text-slate-900 dark:text-slate-100 font-mono block mt-0.5">
                      {formatarMoeda(simulacao.feriasProporcionaisComTerco || 0)}
                    </span>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400">
                      {simulacao.avosFerias ?? 0}/12 avos ({formatarMoeda(simulacao.feriasProporcionaisBase || 0)} + 1/3)
                    </span>
                  </div>

                  <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-cyan-200/80 dark:border-cyan-900/60">
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase block">
                      Férias s/ Aviso Prévio + 1/3
                    </span>
                    <span className="text-sm font-extrabold text-slate-900 dark:text-slate-100 font-mono block mt-0.5">
                      {formatarMoeda(simulacao.feriasAvisoPrevioComTerco || 0)}
                    </span>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400">
                      {simulacao.avosFeriasAvisoPrevio ?? 0}/12 avos (Art. 487 §1º / OJ 82)
                    </span>
                  </div>
                </div>

                {/* Períodos Aquisitivos Detectados e Ajustes de Garantia */}
                <div className="bg-white/90 dark:bg-slate-900/80 p-3 rounded-lg border border-cyan-200/70 dark:border-cyan-900/60 space-y-2.5 text-xs">
                  {simulacao.detalhamentoFerias?.periodosVencidos && simulacao.detalhamentoFerias.periodosVencidos.length > 0 && (
                    <div className="space-y-1">
                      <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300 block">
                        Períodos Aquisitivos Vencidos Identificados:
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {simulacao.detalhamentoFerias.periodosVencidos.map((pv, i) => (
                          <span
                            key={i}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border ${
                              pv.emDobro
                                ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-300'
                                : 'bg-cyan-50 dark:bg-cyan-950/50 border-cyan-200 dark:border-cyan-800 text-cyan-900 dark:text-cyan-300'
                            }`}
                          >
                            {formatarData(pv.inicio)} a {formatarData(pv.fim)} · {pv.diasDevidos}d
                            {pv.emDobro ? ' (Concessivo vencido - Dobra Art. 137)' : ' (Simples)'}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {simulacao.detalhamentoFerias?.observacao && (
                    <div className="p-2 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                      <span>{simulacao.detalhamentoFerias.observacao}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                        Dias de Férias Vencidas:
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={360}
                        value={diasFeriasVencidasOverride !== null ? diasFeriasVencidasOverride : (simulacao.diasFeriasVencidas ?? 0)}
                        onChange={e => setDiasFeriasVencidasOverride(Math.max(0, Number(e.target.value) || 0))}
                        className="w-20 text-xs font-mono font-bold border border-slate-300 dark:border-slate-600 rounded-lg px-2 py-1 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setDiasFeriasVencidasOverride(
                            (diasFeriasVencidasOverride !== null ? diasFeriasVencidasOverride : (simulacao.diasFeriasVencidas ?? 0)) + 30
                          )
                        }
                        className="px-2 py-1 bg-cyan-100 dark:bg-cyan-900/50 hover:bg-cyan-200 dark:hover:bg-cyan-900 text-cyan-800 dark:text-cyan-200 rounded text-[11px] font-bold"
                      >
                        +30d
                      </button>
                      {diasFeriasVencidasOverride !== null && (
                        <button
                          type="button"
                          onClick={() => setDiasFeriasVencidasOverride(null)}
                          className="px-2 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-300 rounded text-[11px] font-semibold"
                        >
                          Automático ({diasFeriasVencidasDetectados}d)
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-[11px]">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={incluirDobraFerias}
                          onChange={e => setIncluirDobraFerias(e.target.checked)}
                          className="rounded text-cyan-600"
                        />
                        <span>Dobra Art. 137 CLT</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={motivo !== 'COM_JUSTA_CAUSA_EMPREGADOR' && incluirFeriasProporcionais}
                          disabled={motivo === 'COM_JUSTA_CAUSA_EMPREGADOR'}
                          onChange={e => setIncluirFeriasProporcionais(e.target.checked)}
                          className="rounded text-cyan-600"
                        />
                        <span>Proporcionais ({simulacao.avosFerias ?? 0}/12)</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={motivo !== 'COM_JUSTA_CAUSA_EMPREGADOR' && incluirFeriasAvisoPrevio}
                          disabled={motivo === 'COM_JUSTA_CAUSA_EMPREGADOR'}
                          onChange={e => setIncluirFeriasAvisoPrevio(e.target.checked)}
                          className="rounded text-cyan-600"
                        />
                        <span>Reflexo s/ Aviso Prévio</span>
                      </label>
                    </div>
                  </div>
                </div>
              </div>

              {/* BLOCO DEDICADO: CONTROLE DO 13º SALÁRIO (FOI PAGO OU NÃO NA RESCISÃO) */}
              {motivo !== 'COM_JUSTA_CAUSA_EMPREGADOR' && empregado.vinculo !== 'ESTAGIO' && (
                <div className="p-4 bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/70 rounded-xl space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2 bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-300 rounded-lg">
                        <Gift className="w-4 h-4" />
                      </div>
                      <div>
                        <h3 className="text-xs font-extrabold uppercase tracking-wider text-emerald-950 dark:text-emerald-200">
                          13º Salário {anoDesligamentoAtual} — Informe se Já Foi Pago ou Não
                        </h3>
                        <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80">
                          Evita pagamento duplicado caso o 13º (1ª parcela, parcela final ou parcela única) já tenha sido quitado antes da rescisão.
                        </p>
                      </div>
                    </div>
                    <div className="text-left sm:text-right shrink-0 bg-white dark:bg-slate-900 px-3 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800">
                      <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 block">
                        13º Devido na Rescisão ({simulacao.avosDecimoTerceiro ?? 0}/12 avos)
                      </span>
                      <span className="text-sm font-black text-emerald-700 dark:text-emerald-400 font-mono">
                        {formatarMoeda((simulacao.decimoTerceiroProporcional || 0) + (simulacao.decimoTerceiroIndenizado || 0))}
                      </span>
                    </div>
                  </div>

                  {/* Resumo do que existe calculado no módulo de 13º para o ano */}
                  {situacao13?.temCalculo && (
                    <div className="p-2.5 bg-white/90 dark:bg-slate-900/80 rounded-lg border border-emerald-200/80 dark:border-emerald-900/60 text-[11px] space-y-1.5">
                      <div className="font-bold text-slate-700 dark:text-slate-200">
                        Registros encontrados no módulo de 13º Salário ({situacao13.ano}):
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {situacao13.primeiraParcelaCalculada && (
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border font-semibold ${
                            situacao13.primeiraParcelaPaga
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                              : 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                          }`}>
                            1ª Parcela (50%): {formatarMoeda(situacao13.valorPrimeiraParcela)} ·{' '}
                            {situacao13.primeiraParcelaPaga ? 'Pago' : 'Calculado (Não Pago)'}
                          </span>
                        )}
                        {situacao13.parcelaFinalCalculada && (
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border font-semibold ${
                            situacao13.parcelaFinalPaga
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                              : 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                          }`}>
                            Parcela Final: {formatarMoeda(situacao13.valorParcelaFinalLiquido)} ·{' '}
                            {situacao13.parcelaFinalPaga ? 'Pago' : 'Calculado (Não Pago)'}
                          </span>
                        )}
                        {situacao13.parcelaUnicaCalculada && (
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border font-semibold ${
                            situacao13.parcelaUnicaPaga
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                              : 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                          }`}>
                            Parcela Única: {formatarMoeda(situacao13.valorParcelaUnicaLiquido)} ·{' '}
                            {situacao13.parcelaUnicaPaga ? 'Pago' : 'Calculado (Não Pago)'}
                          </span>
                        )}
                      </div>
                      {!situacao13.integralOuFinalPago && !situacao13.primeiraParcelaPaga && (
                        <p className="text-[10px] text-amber-700 dark:text-amber-300">
                          Os cálculos acima estão marcados como <strong>Não Pagos</strong> no módulo de 13º Salário, portanto o 13º proporcional continua devido na rescisão (se já pagou fora do sistema, selecione abaixo).
                        </p>
                      )}
                    </div>
                  )}

                  {/* Seletor das 3 situações */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setStatus13NaRescisao('NAO_PAGO');
                        setDescontarAdiantamento13(false);
                      }}
                      className={`p-2.5 rounded-lg border text-left transition-all ${
                        status13NaRescisao === 'NAO_PAGO'
                          ? 'bg-white dark:bg-slate-900 border-emerald-500 ring-2 ring-emerald-500/20 shadow-xs'
                          : 'bg-white/70 dark:bg-slate-900/50 border-slate-200 dark:border-slate-700 hover:border-emerald-300'
                      }`}
                    >
                      <div className="font-bold text-slate-900 dark:text-slate-100">Não Foi Pago</div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Paga o 13º proporcional integralmente ({simulacao.avosDecimoTerceiroOriginais ?? 0}/12 avos) na rescisão.
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setStatus13NaRescisao('ADIANTAMENTO_PAGO');
                        setDescontarAdiantamento13(true);
                        if (!adiantamento13Pago || adiantamento13Pago <= 0) {
                          const sugestao =
                            situacao13?.valorPrimeiraParcela && situacao13.valorPrimeiraParcela > 0
                              ? situacao13.valorPrimeiraParcela
                              : Math.round(((empregado.salarioBase / 12) * (simulacao.avosDecimoTerceiroOriginais || 12) * 0.5) * 100) / 100;
                          setAdiantamento13Pago(sugestao);
                        }
                      }}
                      className={`p-2.5 rounded-lg border text-left transition-all ${
                        status13NaRescisao === 'ADIANTAMENTO_PAGO'
                          ? 'bg-white dark:bg-slate-900 border-amber-500 ring-2 ring-amber-500/20 shadow-xs'
                          : 'bg-white/70 dark:bg-slate-900/50 border-slate-200 dark:border-slate-700 hover:border-amber-300'
                      }`}
                    >
                      <div className="font-bold text-slate-900 dark:text-slate-100">1ª Parcela (50%) Já Paga</div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Paga os avos totais e deduz o adiantamento pago nos descontos da rescisão.
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setStatus13NaRescisao('INTEGRAL_PAGO');
                        setDescontarAdiantamento13(false);
                        setAdiantamento13Pago(0);
                      }}
                      className={`p-2.5 rounded-lg border text-left transition-all ${
                        status13NaRescisao === 'INTEGRAL_PAGO'
                          ? 'bg-white dark:bg-slate-900 border-indigo-500 ring-2 ring-indigo-500/20 shadow-xs'
                          : 'bg-white/70 dark:bg-slate-900/50 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                      }`}
                    >
                      <div className="font-bold text-slate-900 dark:text-slate-100">Parcela Única / Final Já Paga</div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Não lança o 13º proporcional já quitado (ou calcula apenas eventual diferença de avos).
                      </div>
                    </button>
                  </div>

                  {/* Controles específicos quando 1ª Parcela ou Integral Já Pago */}
                  {status13NaRescisao === 'ADIANTAMENTO_PAGO' && (
                    <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-amber-200 dark:border-amber-800 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <span className="font-semibold text-slate-700 dark:text-slate-300">
                        Valor do adiantamento de 13º já pago ao trabalhador (R$):
                      </span>
                      <input
                        type="number"
                        step="0.01"
                        min={0}
                        value={adiantamento13Pago || ''}
                        onChange={e => setAdiantamento13Pago(Math.max(0, Number(e.target.value) || 0))}
                        className="w-36 text-right font-mono font-bold border border-slate-300 dark:border-slate-600 rounded-lg px-2.5 py-1 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  )}

                  {status13NaRescisao === 'INTEGRAL_PAGO' && (
                    <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-indigo-200 dark:border-indigo-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-700 dark:text-slate-300">
                          Avos do 13º já quitados:
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={simulacao.avosDecimoTerceiroOriginais ?? 12}
                          value={avos13JaPagos !== null ? avos13JaPagos : (simulacao.avosDecimoTerceiroOriginais ?? 0)}
                          onChange={e =>
                            setAvos13JaPagos(
                              Math.max(0, Math.min(simulacao.avosDecimoTerceiroOriginais ?? 12, Number(e.target.value) || 0))
                            )
                          }
                          className="w-16 text-center font-mono font-bold border border-slate-300 dark:border-slate-600 rounded-lg px-2 py-1 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                        />
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          de {simulacao.avosDecimoTerceiroOriginais ?? 0} avos ({simulacao.avosDecimoTerceiro ?? 0} restante(s) na rescisão)
                        </span>
                        {avos13JaPagos !== null && (
                          <button
                            type="button"
                            onClick={() => setAvos13JaPagos(null)}
                            className="px-2 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold"
                          >
                            Quitar todos ({simulacao.avosDecimoTerceiroOriginais ?? 0}/12)
                          </button>
                        )}
                      </div>

                      {tipoAviso === 'INDENIZADO' && (
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] text-slate-700 dark:text-slate-300">
                          <input
                            type="checkbox"
                            checked={incluir13SobreAvisoSeIntegralPago}
                            onChange={e => setIncluir13SobreAvisoSeIntegralPago(e.target.checked)}
                            className="rounded text-indigo-600"
                          />
                          <span>Manter 13º s/ Aviso Indenizado</span>
                        </label>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* BLOCO DEDICADO: FGTS DA ADMISSÃO ATÉ A DEMISSÃO & RESCISÃO POR FORA */}
              {(() => {
                const totalFGTSPeriodo = simulacao.demonstrativoFGTS?.totalCalculado || 0;
                const totalMesesFGTS =
                  simulacao.demonstrativoFGTS?.totalMeses ??
                  simulacao.demonstrativoFGTS?.competenciasCalculadas?.length ??
                  0;
                const aliqFGTSExib = simulacao.demonstrativoFGTS?.aliquotaAplicada ?? (empregado.vinculo === 'APRENDIZ' ? 2 : 8);
                const baseParaMulta40 = simulacao.saldoFGTSParaMulta || totalFGTSPeriodo;
                const multa40Prevista = aliqFGTSExib > 0 ? Math.round((baseParaMulta40 * 0.40) * 100) / 100 : 0;
                const porForaAtiva = incluirFGTSMensaisRescisao || incluirMulta40FGTSRescisao;

                return (
                  <div className="p-4 bg-violet-50/60 dark:bg-violet-950/25 border border-violet-200 dark:border-violet-900/80 rounded-xl space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <div className="p-2 bg-violet-100 dark:bg-violet-900/60 text-violet-800 dark:text-violet-300 rounded-lg">
                          <Landmark className="w-4 h-4" />
                        </div>
                        <div>
                          <h3 className="text-xs font-extrabold uppercase tracking-wider text-violet-950 dark:text-violet-200">
                            FGTS da Admissão até a Demissão &amp; Rescisão Por Fora
                          </h3>
                          <p className="text-[11px] text-violet-800/80 dark:text-violet-300/80">
                            Apuração mês a mês de {formatarData(simulacao.demonstrativoFGTS?.periodoInicio || empregado.dataAdmissao)} até {formatarData(simulacao.demonstrativoFGTS?.periodoFim || dataDesligamento)} ({totalMesesFGTS} competência(s) · {aliqFGTSExib}%).
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          const proximo = !porForaAtiva;
                          setIncluirFGTSMensaisRescisao(proximo);
                          setIncluirMulta40FGTSRescisao(proximo);
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors shrink-0 ${
                          porForaAtiva
                            ? 'bg-violet-600 text-white shadow-xs hover:bg-violet-700'
                            : 'bg-white dark:bg-slate-900 text-violet-700 dark:text-violet-300 border border-violet-300 dark:border-violet-700 hover:bg-violet-50 dark:hover:bg-violet-950/60'
                        }`}
                      >
                        {porForaAtiva ? 'Rescisão Por Fora Ativa (Desativar Tudo)' : 'Ativar Rescisão Por Fora (FGTS + 40%)'}
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-violet-200/80 dark:border-violet-900/60">
                        <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase block">
                          FGTS Mensais ({totalMesesFGTS} meses)
                        </span>
                        <span className="text-sm font-extrabold text-slate-900 dark:text-slate-100 font-mono block mt-0.5">
                          {formatarMoeda(totalFGTSPeriodo)}
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">
                          {incluirFGTSMensaisRescisao ? 'Incluído no total da rescisão' : 'Calculado da admissão à demissão'}
                        </span>
                      </div>

                      <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-violet-200/80 dark:border-violet-900/60">
                        <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase block">
                          Multa 40% do FGTS
                        </span>
                        <span className="text-sm font-extrabold text-violet-700 dark:text-violet-400 font-mono block mt-0.5">
                          {formatarMoeda(multa40Prevista)}
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">
                          {incluirMulta40FGTSRescisao ? 'Somada ao líquido da rescisão' : `40% sobre base de ${formatarMoeda(baseParaMulta40)}`}
                        </span>
                      </div>

                      <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-violet-200/80 dark:border-violet-900/60">
                        <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase block">
                          Total FGTS + Multa 40%
                        </span>
                        <span className="text-sm font-extrabold text-emerald-700 dark:text-emerald-400 font-mono block mt-0.5">
                          {formatarMoeda(totalFGTSPeriodo + multa40Prevista)}
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">
                          {porForaAtiva
                            ? `Adicionado à rescisão: ${formatarMoeda((simulacao.valorFGTSMensaisRescisao || 0) + (simulacao.valorMultaFGTSRescisao || 0))}`
                            : 'Selecione abaixo para incluir na rescisão'}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                      <label className="flex items-center justify-between p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-violet-200 dark:border-violet-800 cursor-pointer">
                        <span className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200">
                          <input
                            type="checkbox"
                            checked={incluirFGTSMensaisRescisao}
                            onChange={e => setIncluirFGTSMensaisRescisao(e.target.checked)}
                            className="rounded text-violet-600"
                          />
                          Incluir FGTS mensais de todo o período (Rescisão Por Fora)
                        </span>
                        <span className="font-mono font-bold text-violet-700 dark:text-violet-400 shrink-0 ml-2">
                          + {formatarMoeda(totalFGTSPeriodo)}
                        </span>
                      </label>

                      <label className="flex items-center justify-between p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-violet-200 dark:border-violet-800 cursor-pointer">
                        <span className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200">
                          <input
                            type="checkbox"
                            checked={incluirMulta40FGTSRescisao}
                            onChange={e => setIncluirMulta40FGTSRescisao(e.target.checked)}
                            className="rounded text-violet-600"
                          />
                          Incluir multa de 40% do FGTS (Rescisão Por Fora)
                        </span>
                        <span className="font-mono font-bold text-violet-700 dark:text-violet-400 shrink-0 ml-2">
                          + {formatarMoeda(multa40Prevista)}
                        </span>
                      </label>
                    </div>
                  </div>
                );
              })()}

              {/* BLOCO DEDICADO: OPÇÃO DE DESCONTAR OU NÃO VALORES NA RESCISÃO */}
              <div className="p-4 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-xl space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400 rounded-lg">
                      <SlidersHorizontal className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-900 dark:text-slate-100">
                        Controle de Descontos na Rescisão
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Escolha se deseja aplicar os descontos na rescisão ou pagar o valor integral sem deduções.
                      </p>
                    </div>
                  </div>

                  {/* Botão Seletor: Descontar vs Não Descontar */}
                  <div className="inline-flex rounded-xl p-1 bg-slate-200/80 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 self-start sm:self-auto">
                    <button
                      type="button"
                      onClick={() => setAplicarDescontos(true)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                        aplicarDescontos
                          ? 'bg-white dark:bg-slate-800 text-rose-700 dark:text-rose-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      Descontar Valores
                    </button>
                    <button
                      type="button"
                      onClick={() => setAplicarDescontos(false)}
                      className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                        !aplicarDescontos
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      <Ban className="w-3.5 h-3.5" />
                      Não Descontar Valores
                    </button>
                  </div>
                </div>

                {!aplicarDescontos ? (
                  <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-lg text-xs text-emerald-900 dark:text-emerald-200 font-medium">
                    Modo <strong>Sem Descontos na Rescisão</strong> ativado: todos os descontos estão zerados e o trabalhador receberá o total bruto integral ({formatarMoeda(simulacao.totalBruto)}).
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                    <label className="flex items-center justify-between p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer">
                      <span className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={descontarINSS}
                          onChange={e => setDescontarINSS(e.target.checked)}
                          className="rounded text-rose-600"
                        />
                        Descontar INSS (Saldo e 13º)
                      </span>
                      <span className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                        {formatarMoeda((simulacao.descontos.inssSaldoSalario || 0) + (simulacao.descontos.inssDecimoTerceiro || 0))}
                      </span>
                    </label>

                    <label className="flex items-center justify-between p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer">
                      <span className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={descontarIRRF}
                          onChange={e => setDescontarIRRF(e.target.checked)}
                          className="rounded text-rose-600"
                        />
                        Descontar IRRF (Saldo e 13º)
                      </span>
                      <span className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                        {formatarMoeda((simulacao.descontos.irrfRescisao || 0) + (simulacao.descontos.irrfDecimoTerceiro || 0))}
                      </span>
                    </label>

                    <label className="flex items-center justify-between p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer">
                      <span className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={descontarAdiantamento}
                          onChange={e => setDescontarAdiantamento(e.target.checked)}
                          className="rounded text-rose-600"
                        />
                        Descontar Adiant. Salarial
                      </span>
                      <span className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                        {formatarMoeda(simulacao.descontos.adiantamentoJaPago || 0)}
                      </span>
                    </label>

                    {motivo === 'PEDIDO_DEMISSAO_EMPREGADO' && tipoAviso === 'INDENIZADO' && (
                      <label className="flex items-center justify-between p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer">
                        <span className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
                          <input
                            type="checkbox"
                            checked={descontarAvisoPrevio}
                            onChange={e => setDescontarAvisoPrevio(e.target.checked)}
                            className="rounded text-rose-600"
                          />
                          Descontar Aviso Não Cumprido
                        </span>
                        <span className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                          {formatarMoeda(simulacao.descontos.avisoPrevioDescontado || 0)}
                        </span>
                      </label>
                    )}

                    <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 space-y-1.5">
                      <label className="flex items-center justify-between cursor-pointer">
                        <span className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
                          <input
                            type="checkbox"
                            checked={descontarFaltas}
                            onChange={e => setDescontarFaltas(e.target.checked)}
                            className="rounded text-rose-600"
                          />
                          Descontar Faltas no Mês
                        </span>
                        <span className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                          {formatarMoeda(simulacao.descontos.faltasDescontadas || 0)}
                        </span>
                      </label>
                      {descontarFaltas && (
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-slate-500">Dias de falta:</span>
                          <input
                            type="number"
                            min={0}
                            max={31}
                            value={faltasDiasDesconto || ''}
                            onChange={e => setFaltasDiasDesconto(Math.max(0, Number(e.target.value) || 0))}
                            placeholder="0"
                            className="w-20 text-xs font-mono border border-slate-300 dark:border-slate-600 rounded px-2 py-1 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                          />
                        </div>
                      )}
                    </div>

                    <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 space-y-1.5">
                      <label className="flex items-center justify-between cursor-pointer">
                        <span className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
                          <input
                            type="checkbox"
                            checked={descontarAdiantamento13 && status13NaRescisao === 'ADIANTAMENTO_PAGO'}
                            disabled={status13NaRescisao === 'INTEGRAL_PAGO'}
                            onChange={e => {
                              const marcado = e.target.checked;
                              setDescontarAdiantamento13(marcado);
                              if (marcado) {
                                setStatus13NaRescisao('ADIANTAMENTO_PAGO');
                              } else if (status13NaRescisao === 'ADIANTAMENTO_PAGO') {
                                setStatus13NaRescisao('NAO_PAGO');
                              }
                            }}
                            className="rounded text-rose-600"
                          />
                          Descontar Adiant. 13º Pago
                        </span>
                        <span className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                          {formatarMoeda(simulacao.descontos.adiantamento13Pago || 0)}
                        </span>
                      </label>
                      {status13NaRescisao === 'INTEGRAL_PAGO' ? (
                        <span className="block text-[10px] text-indigo-700 dark:text-indigo-300 font-medium">
                          13º marcado como quitado integralmente (sem desconto de adiantamento).
                        </span>
                      ) : (
                        descontarAdiantamento13 && (
                          <input
                            type="number"
                            step="0.01"
                            min={0}
                            value={adiantamento13Pago || ''}
                            onChange={e => setAdiantamento13Pago(Math.max(0, Number(e.target.value) || 0))}
                            placeholder="Valor já adiantado de 13º (R$)"
                            className="w-full text-xs font-mono border border-slate-300 dark:border-slate-600 rounded px-2 py-1 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                          />
                        )
                      )}
                    </div>

                    <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 space-y-1.5 sm:col-span-2 lg:col-span-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={descontarOutros}
                            onChange={e => setDescontarOutros(e.target.checked)}
                            className="rounded text-rose-600"
                          />
                          Outros Descontos Rescisórios (Vales, Empréstimo Consignado, Danos Art. 462 CLT)
                        </label>
                        <span className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                          {formatarMoeda(simulacao.descontos.outrosDescontosManuais || 0)}
                        </span>
                      </div>
                      {descontarOutros && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                          <input
                            type="text"
                            value={outrosDescontosDescricao}
                            onChange={e => setOutrosDescontosDescricao(e.target.value)}
                            placeholder="Descrição do desconto (ex: Vale / Empréstimo)"
                            className="sm:col-span-2 text-xs border border-slate-300 dark:border-slate-600 rounded px-2.5 py-1.5 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                          />
                          <input
                            type="number"
                            step="0.01"
                            min={0}
                            value={outrosDescontosValor || ''}
                            onChange={e => setOutrosDescontosValor(Math.max(0, Number(e.target.value) || 0))}
                            placeholder="Valor (R$)"
                            className="text-xs font-mono border border-slate-300 dark:border-slate-600 rounded px-2.5 py-1.5 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                          />
                        </div>
                      )}
                    </div>

                    {Number(empregado.pensaoAlimenticiaPercentualTRCT || empregado.pensaoAlimenticiaPercentual || 0) > 0 && (
                      <label className="flex items-center justify-between p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer">
                        <span className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
                          <input
                            type="checkbox"
                            checked={descontarPensao}
                            onChange={e => setDescontarPensao(e.target.checked)}
                            className="rounded text-rose-600"
                          />
                          Descontar Pensão Alimentícia
                        </span>
                        <span className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                          {formatarMoeda(simulacao.descontos.pensaoAlimenticia || 0)}
                        </span>
                      </label>
                    )}
                  </div>
                )}

                {descontosExcedemRemuneracao && (
                  <div className="p-2.5 bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800 rounded-lg text-[11px] text-amber-900 dark:text-amber-200 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>
                      <strong>Atenção (Art. 477 § 5º da CLT):</strong> O total de descontos ({formatarMoeda(simulacao.totalDescontos)}) ultrapassa 1 mês de remuneração ({formatarMoeda(limiteArt477Par5)}). Recomenda-se revisar os descontos opcionais.
                    </span>
                  </div>
                )}
              </div>

              {/* Tabela Completa de Verbas Rescisórias */}
              <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold">
                    <tr>
                      <th className="py-2 px-3">Parcela Rescisória</th>
                      <th className="py-2 px-3">Referência / Regra</th>
                      <th className="py-2 px-3">Base / Fundamento Legal</th>
                      <th className="py-2 px-3 text-right">Proventos (+)</th>
                      <th className="py-2 px-3 text-right">Descontos (-)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-800 dark:text-slate-200">
                    <tr>
                      <td className="py-2 px-3 font-medium">Saldo de Salário</td>
                      <td className="py-2 px-3 font-mono">{simulacao.saldoSalarioDias} dias trabalhados</td>
                      <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Art. 4º da CLT</td>
                      <td className="py-2 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">{formatarMoeda(simulacao.valorSaldoSalario)}</td>
                      <td className="py-2 px-3 text-right">-</td>
                    </tr>
                    {simulacao.valorAvisoPrevio > 0 && (
                      <tr>
                        <td className="py-2 px-3 font-medium">Aviso Prévio Indenizado</td>
                        <td className="py-2 px-3 font-mono">{simulacao.diasAvisoIndenizado} dias (30d + 3d/ano)</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Lei Federal nº 12.506/2011</td>
                        <td className="py-2 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">{formatarMoeda(simulacao.valorAvisoPrevio)}</td>
                        <td className="py-2 px-3 text-right">-</td>
                      </tr>
                    )}
                    {simulacao.decimoTerceiroProporcional > 0 ? (
                      <tr>
                        <td className="py-2 px-3 font-medium">13º Salário Proporcional</td>
                        <td className="py-2 px-3 font-mono">{simulacao.avosDecimoTerceiro ?? 0}/12 avos</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Lei nº 4.090/1962</td>
                        <td className="py-2 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">{formatarMoeda(simulacao.decimoTerceiroProporcional)}</td>
                        <td className="py-2 px-3 text-right">-</td>
                      </tr>
                    ) : (
                      simulacao.status13NaRescisao === 'INTEGRAL_PAGO' &&
                      motivo !== 'COM_JUSTA_CAUSA_EMPREGADOR' && (
                        <tr className="bg-indigo-50/40 dark:bg-indigo-950/20 text-slate-600 dark:text-slate-400">
                          <td className="py-2 px-3 font-medium">13º Salário Proporcional (Quitado Integralmente)</td>
                          <td className="py-2 px-3 font-mono">
                            {simulacao.avos13JaPagos ?? simulacao.avosDecimoTerceiroOriginais ?? 0}/{simulacao.avosDecimoTerceiroOriginais ?? 0} avos já pagos
                          </td>
                          <td className="py-2 px-3">Pago em Parcela Única / Final</td>
                          <td className="py-2 px-3 text-right font-semibold">R$ 0,00</td>
                          <td className="py-2 px-3 text-right">-</td>
                        </tr>
                      )
                    )}
                    {simulacao.decimoTerceiroIndenizado > 0 && (
                      <tr>
                        <td className="py-2 px-3 font-medium">13º Salário sobre Aviso Prévio</td>
                        <td className="py-2 px-3 font-mono">Projeção do aviso indenizado</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Art. 487 § 1º CLT</td>
                        <td className="py-2 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">{formatarMoeda(simulacao.decimoTerceiroIndenizado)}</td>
                        <td className="py-2 px-3 text-right">-</td>
                      </tr>
                    )}
                    {(simulacao.feriasVencidasComTerco || 0) > 0 && (
                      <tr className="bg-cyan-50/40 dark:bg-cyan-950/20">
                        <td className="py-2 px-3 font-medium">Férias Vencidas + 1/3 Constitucional</td>
                        <td className="py-2 px-3 font-mono">{simulacao.diasFeriasVencidas || 0} dias vencidos</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Art. 146 CLT / Súmula 171 TST</td>
                        <td className="py-2 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">{formatarMoeda(simulacao.feriasVencidasComTerco)}</td>
                        <td className="py-2 px-3 text-right">-</td>
                      </tr>
                    )}
                    {(simulacao.feriasDobradasComTerco || 0) > 0 && (
                      <tr className="bg-amber-50/50 dark:bg-amber-950/20">
                        <td className="py-2 px-3 font-medium">Dobra de Férias Vencidas + 1/3</td>
                        <td className="py-2 px-3 font-mono">{simulacao.diasFeriasVencidasDobradas || 0} dias (concessivo vencido)</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Art. 137 da CLT</td>
                        <td className="py-2 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">{formatarMoeda(simulacao.feriasDobradasComTerco || 0)}</td>
                        <td className="py-2 px-3 text-right">-</td>
                      </tr>
                    )}
                    {(simulacao.feriasProporcionaisComTerco || 0) > 0 && (
                      <tr className="bg-cyan-50/40 dark:bg-cyan-950/20">
                        <td className="py-2 px-3 font-medium">Férias Proporcionais + 1/3 Constitucional</td>
                        <td className="py-2 px-3 font-mono">{simulacao.avosFerias ?? 0}/12 avos</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Art. 146 CLT e Art. 7º, XVII CF/88</td>
                        <td className="py-2 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">{formatarMoeda(simulacao.feriasProporcionaisComTerco)}</td>
                        <td className="py-2 px-3 text-right">-</td>
                      </tr>
                    )}
                    {(simulacao.feriasAvisoPrevioComTerco || 0) > 0 && (
                      <tr className="bg-cyan-50/40 dark:bg-cyan-950/20">
                        <td className="py-2 px-3 font-medium">Férias sobre Aviso Prévio Indenizado + 1/3</td>
                        <td className="py-2 px-3 font-mono">{simulacao.avosFeriasAvisoPrevio ?? 0}/12 avos</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Art. 487 § 1º CLT / OJ 82 TST</td>
                        <td className="py-2 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">{formatarMoeda(simulacao.feriasAvisoPrevioComTerco || 0)}</td>
                        <td className="py-2 px-3 text-right">-</td>
                      </tr>
                    )}
                    {(simulacao.valorFGTSMensaisRescisao || 0) > 0 && (
                      <tr className="bg-violet-50/50 dark:bg-violet-950/25">
                        <td className="py-2 px-3 font-medium">FGTS Mensais do Período (Admissão até Demissão)</td>
                        <td className="py-2 px-3 font-mono">{simulacao.mesesFGTSCalculados ?? simulacao.demonstrativoFGTS.competenciasCalculadas.length} competência(s) ({simulacao.demonstrativoFGTS.aliquotaAplicada ?? 8}%)</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Rescisão Por Fora · Lei nº 8.036/90</td>
                        <td className="py-2 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">{formatarMoeda(simulacao.valorFGTSMensaisRescisao || 0)}</td>
                        <td className="py-2 px-3 text-right">-</td>
                      </tr>
                    )}
                    {(simulacao.valorMultaFGTSRescisao || 0) > 0 && (
                      <tr className="bg-violet-50/50 dark:bg-violet-950/25">
                        <td className="py-2 px-3 font-medium">Multa Rescisória de 40% sobre FGTS</td>
                        <td className="py-2 px-3 font-mono">40% s/ {formatarMoeda(simulacao.saldoFGTSParaMulta)}</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Rescisão Por Fora · Art. 18 § 1º Lei 8.036/90</td>
                        <td className="py-2 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">{formatarMoeda(simulacao.valorMultaFGTSRescisao || 0)}</td>
                        <td className="py-2 px-3 text-right">-</td>
                      </tr>
                    )}

                    {/* Descontos detalhados */}
                    {simulacao.descontos.inssSaldoSalario > 0 && (
                      <tr>
                        <td className="py-2 px-3 font-medium">INSS sobre Saldo de Salário</td>
                        <td className="py-2 px-3 font-mono">Tabela Progressiva 2026</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">EC 103/2019</td>
                        <td className="py-2 px-3 text-right">-</td>
                        <td className="py-2 px-3 text-right font-semibold text-rose-700 dark:text-rose-400">{formatarMoeda(simulacao.descontos.inssSaldoSalario)}</td>
                      </tr>
                    )}
                    {simulacao.descontos.irrfRescisao > 0 && (
                      <tr>
                        <td className="py-2 px-3 font-medium">IRRF sobre Saldo de Salário</td>
                        <td className="py-2 px-3 font-mono">Tabela Progressiva / Lei 15.270</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Art. 620 RIR</td>
                        <td className="py-2 px-3 text-right">-</td>
                        <td className="py-2 px-3 text-right font-semibold text-rose-700 dark:text-rose-400">{formatarMoeda(simulacao.descontos.irrfRescisao)}</td>
                      </tr>
                    )}
                    {(simulacao.descontos.inssDecimoTerceiro || 0) > 0 && (
                      <tr>
                        <td className="py-2 px-3 font-medium">INSS sobre 13º Salário Rescisório</td>
                        <td className="py-2 px-3 font-mono">Tributação exclusiva 13º</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Decreto 3.048/99</td>
                        <td className="py-2 px-3 text-right">-</td>
                        <td className="py-2 px-3 text-right font-semibold text-rose-700 dark:text-rose-400">{formatarMoeda(simulacao.descontos.inssDecimoTerceiro || 0)}</td>
                      </tr>
                    )}
                    {(simulacao.descontos.irrfDecimoTerceiro || 0) > 0 && (
                      <tr>
                        <td className="py-2 px-3 font-medium">IRRF sobre 13º Salário Rescisório</td>
                        <td className="py-2 px-3 font-mono">Tributação exclusiva 13º</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Lei 15.270/2025</td>
                        <td className="py-2 px-3 text-right">-</td>
                        <td className="py-2 px-3 text-right font-semibold text-rose-700 dark:text-rose-400">{formatarMoeda(simulacao.descontos.irrfDecimoTerceiro || 0)}</td>
                      </tr>
                    )}
                    {(simulacao.descontos.avisoPrevioDescontado || 0) > 0 && (
                      <tr className="bg-amber-50/40 dark:bg-amber-950/20">
                        <td className="py-2 px-3 font-medium">Aviso Prévio Não Cumprido (Pedido de Demissão)</td>
                        <td className="py-2 px-3 font-mono">30 dias</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Art. 487 § 2º CLT</td>
                        <td className="py-2 px-3 text-right">-</td>
                        <td className="py-2 px-3 text-right font-semibold text-rose-700 dark:text-rose-400">{formatarMoeda(simulacao.descontos.avisoPrevioDescontado || 0)}</td>
                      </tr>
                    )}
                    {simulacao.descontos.adiantamentoJaPago > 0 && (
                      <tr className="bg-amber-50/40 dark:bg-amber-950/20">
                        <td className="py-2 px-3 font-medium">Adiantamento Salarial já creditado no mês</td>
                        <td className="py-2 px-3 font-mono">Conciliação folha</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Art. 462 CLT</td>
                        <td className="py-2 px-3 text-right">-</td>
                        <td className="py-2 px-3 text-right font-semibold text-rose-700 dark:text-rose-400">{formatarMoeda(simulacao.descontos.adiantamentoJaPago)}</td>
                      </tr>
                    )}
                    {(simulacao.descontos.adiantamento13Pago || 0) > 0 && (
                      <tr className="bg-amber-50/40 dark:bg-amber-950/20">
                        <td className="py-2 px-3 font-medium">Adiantamento de 13º Salário já pago</td>
                        <td className="py-2 px-3 font-mono">Compensação 13º</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Lei 4.749/65</td>
                        <td className="py-2 px-3 text-right">-</td>
                        <td className="py-2 px-3 text-right font-semibold text-rose-700 dark:text-rose-400">{formatarMoeda(simulacao.descontos.adiantamento13Pago || 0)}</td>
                      </tr>
                    )}
                    {(simulacao.descontos.pensaoAlimenticia || 0) > 0 && (
                      <tr>
                        <td className="py-2 px-3 font-medium">Pensão Alimentícia sobre TRCT</td>
                        <td className="py-2 px-3 font-mono">Ordem judicial</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Ofício Judicial</td>
                        <td className="py-2 px-3 text-right">-</td>
                        <td className="py-2 px-3 text-right font-semibold text-rose-700 dark:text-rose-400">{formatarMoeda(simulacao.descontos.pensaoAlimenticia || 0)}</td>
                      </tr>
                    )}
                    {(simulacao.descontos.faltasDescontadas || 0) > 0 && (
                      <tr>
                        <td className="py-2 px-3 font-medium">Faltas Injustificadas no Mês</td>
                        <td className="py-2 px-3 font-mono">{faltasDiasDesconto} dia(s)</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Art. 462 CLT</td>
                        <td className="py-2 px-3 text-right">-</td>
                        <td className="py-2 px-3 text-right font-semibold text-rose-700 dark:text-rose-400">{formatarMoeda(simulacao.descontos.faltasDescontadas || 0)}</td>
                      </tr>
                    )}
                    {(simulacao.descontos.outrosDescontosManuais || 0) > 0 && (
                      <tr>
                        <td className="py-2 px-3 font-medium">{simulacao.descontos.outrosDescontosDescricao || 'Outros Descontos Rescisórios'}</td>
                        <td className="py-2 px-3 font-mono">Lançamento opcional</td>
                        <td className="py-2 px-3 text-slate-500 dark:text-slate-400">Art. 462 / Art. 477 §5º CLT</td>
                        <td className="py-2 px-3 text-right">-</td>
                        <td className="py-2 px-3 text-right font-semibold text-rose-700 dark:text-rose-400">{formatarMoeda(simulacao.descontos.outrosDescontosManuais || 0)}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Demonstrativo do FGTS por Competência (Admissão até Demissão) e Multa */}
              <div className="p-4 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                      Demonstrativo Completo do FGTS (Admissão até Demissão · {simulacao.demonstrativoFGTS.competenciasCalculadas.length} competências)
                    </span>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Período de {formatarData(simulacao.demonstrativoFGTS.periodoInicio || empregado.dataAdmissao)} até {formatarData(simulacao.demonstrativoFGTS.periodoFim || dataDesligamento)} · Total apurado: <strong className="text-slate-800 dark:text-slate-200 font-mono">{formatarMoeda(simulacao.demonstrativoFGTS.totalCalculado)}</strong> · Diferença pendente: <strong className="text-amber-700 dark:text-amber-400 font-mono">{formatarMoeda(simulacao.demonstrativoFGTS.diferencasPendentes)}</strong>
                    </p>
                  </div>
                  <div className="text-left sm:text-right shrink-0">
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      Multa Rescisória ({simulacao.percentualMultaFGTS ?? 0}%):
                    </span>
                    <div className="text-base font-bold text-rose-700 dark:text-rose-400 font-mono">
                      {formatarMoeda(simulacao.multaFGTS)}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-700 max-h-60 overflow-y-auto pr-1">
                  {simulacao.demonstrativoFGTS.competenciasCalculadas.map((comp, idx) => (
                    <div key={idx} className="p-2 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px]">
                      <div className="flex items-center justify-between font-mono">
                        <span className="font-semibold text-slate-700 dark:text-slate-300">{comp.competencia}</span>
                        {comp.depositado ? (
                          <span className="text-emerald-700 dark:text-emerald-400 font-bold text-[10px]">Depositado</span>
                        ) : (
                          <span className="text-amber-700 dark:text-amber-400 font-bold text-[10px]">
                            {incluirFGTSMensaisRescisao ? 'Por Fora' : 'Pendente'}
                          </span>
                        )}
                      </div>
                      <div className="text-slate-800 dark:text-slate-200 font-semibold font-mono mt-0.5">
                        {formatarMoeda(comp.valorDevido)}
                      </div>
                      {comp.baseCalculo !== undefined && (
                        <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                          Base {formatarMoeda(comp.baseCalculo)} {comp.diasTrabalhados ? `(${comp.diasTrabalhados}d)` : ''}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Termo de Homologação & Configuração dos Termos (A4 Retrato) */}
              <div className="p-4 bg-indigo-50/50 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-900 rounded-xl space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-bold text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5 uppercase tracking-wider">
                      <FileText className="w-4 h-4 text-indigo-700 dark:text-indigo-400" />
                      Termo de Rescisão (TRCT) e Termo de Homologação (Modelo Oficial A4)
                    </span>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Geração conjunta em 2 páginas A4 retrato conforme modelo oficial do Ministério do Trabalho
                    </p>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer bg-white dark:bg-slate-900 px-2.5 py-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-indigo-50/50 self-start sm:self-auto">
                    <input
                      type="checkbox"
                      checked={isMinuta}
                      onChange={e => setIsMinuta(e.target.checked)}
                      className="rounded text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>Emitir como Minuta (Pagamento Pendente)</span>
                  </label>
                </div>

                {/* Campo 155 - Ressalvas */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Campo 155 – Ressalvas (Página 2 - Termo de Homologação)
                  </label>
                  <textarea
                    rows={2}
                    value={ressalvas}
                    onChange={e => setRessalvas(e.target.value)}
                    placeholder="Espaço para discriminar eventuais ressalvas levantadas no ato da rescisão contratual. Se vazio, o campo permanecerá limpo no documento oficial."
                    className="w-full text-xs border border-slate-300 dark:border-slate-700 rounded-lg p-2.5 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 placeholder-slate-400 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">
                    O texto preenchido acima aparecerá exatamente no quadro do Campo 155 na 2ª página do PDF. Se estiver vazio, não imprime nenhum marcador.
                  </span>
                </div>

                {/* Validação de Conciliação e Balanço Líquido */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-slate-200 dark:border-slate-700">
                  <div className="text-xs">
                    <span className="text-slate-500 dark:text-slate-400">Conferência dos Totais: </span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">Total Bruto ({formatarMoeda(simulacao.totalBruto)})</span>
                    <span className="text-slate-400"> - </span>
                    <span className="font-semibold text-rose-700 dark:text-rose-400">Deduções ({formatarMoeda(simulacao.totalDescontos)})</span>
                    <span className="text-slate-400"> = </span>
                    <span className="font-bold text-indigo-700 dark:text-indigo-400">Líquido ({formatarMoeda(simulacao.liquidoRescisao)})</span>
                  </div>
                  <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 px-2 py-0.5 rounded border border-emerald-200 dark:border-emerald-800 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Total Líquido validado até o centavo
                  </span>
                </div>
              </div>

              {/* Pendências Documentais para Conclusão */}
              <div className="p-4 bg-amber-50/50 dark:bg-amber-950/25 border border-amber-200/70 dark:border-amber-900 rounded-xl space-y-2">
                <span className="text-xs font-bold text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-amber-700 dark:text-amber-400" />
                  Checklist Obrigatório de Pendências para Desligamento:
                </span>
                <ul className="text-xs text-amber-800 dark:text-amber-200/90 space-y-1 pl-5 list-disc">
                  {simulacao.pendenciasDocumentais.map((pend, idx) => (
                    <li key={idx}>{pend}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>

        {/* Painel de Confirmação em Modal (sem window.confirm) */}
        {confirmandoDialogo && (
          <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-amber-50/90 dark:bg-amber-950/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            {confirmandoDialogo === 'CONFIRMAR' ? (
              <>
                <div className="text-xs text-amber-950 dark:text-amber-200 space-y-0.5">
                  <p className="font-bold">
                    Confirmar homologação da rescisão de {empregado.nomeCompleto}?
                  </p>
                  <p className="text-[11px] opacity-90">
                    O colaborador será marcado como &quot;Desligado&quot; e o evento S-2299 será gerado no eSocial.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setConfirmandoDialogo(false)}
                    disabled={confirmando}
                    className="px-3 py-1.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold rounded-lg"
                  >
                    Voltar
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmarDesligamento}
                    disabled={confirmando}
                    className="px-4 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg shadow-xs disabled:opacity-50"
                  >
                    {confirmando ? 'Homologando...' : 'Sim, Confirmar Homologação'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="text-xs text-amber-950 dark:text-amber-200 space-y-1.5 flex-1">
                  <p className="font-bold">
                    Cancelar rescisão e reativar vínculo de {empregado.nomeCompleto}?
                  </p>
                  <input
                    type="text"
                    value={motivoCancelamento}
                    onChange={e => setMotivoCancelamento(e.target.value)}
                    placeholder="Motivo do cancelamento (opcional, ex: desistência do desligamento)"
                    className="w-full text-xs border border-amber-300 dark:border-amber-800 rounded-lg px-2.5 py-1.5 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setConfirmandoDialogo(false)}
                    disabled={cancelando}
                    className="px-3 py-1.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold rounded-lg"
                  >
                    Voltar
                  </button>
                  <button
                    type="button"
                    onClick={handleCancelarRescisao}
                    disabled={cancelando}
                    className="px-4 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-lg shadow-xs disabled:opacity-50"
                  >
                    {cancelando ? 'Cancelando...' : 'Confirmar Cancelamento'}
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/90">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold rounded-lg transition-colors"
          >
            Fechar
          </button>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleGerarTRCTeHomologacao(false)}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 transition-colors"
              title="Baixar arquivo PDF diretamente no computador"
            >
              <Download className="w-4 h-4" />
              Baixar PDF
            </button>
            <button
              type="button"
              onClick={() => handleGerarTRCTeHomologacao(true)}
              className="flex items-center gap-1.5 px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg shadow-sm transition-all"
            >
              <FileText className="w-4 h-4" />
              Gerar TRCT e Homologação
            </button>
            {empregado.status === 'desligado' ? (
              <button
                type="button"
                onClick={() => setConfirmandoDialogo('CANCELAR')}
                disabled={cancelando}
                className="flex items-center gap-1.5 px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-lg shadow-sm transition-all disabled:opacity-50"
              >
                <RotateCcw className="w-4 h-4" />
                {cancelando ? 'Cancelando...' : 'Cancelar Rescisão'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmandoDialogo('CONFIRMAR')}
                disabled={confirmando}
                className="flex items-center gap-1.5 px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg shadow-sm transition-all disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                {confirmando ? 'Homologando...' : 'Confirmar e Homologar'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Modal de Pré-visualização do PDF do TRCT e Homologação */}
      <PDFPreviewModal
        isOpen={previewModalAberto}
        onClose={() => setPreviewModalAberto(false)}
        pdfUrl={previewBlobUrl}
        titulo={previewTitulo}
        subtitulo="Termo de Rescisão (Pág. 1) e Termo de Homologação (Pág. 2) em A4 Retrato Oficial"
        nomeArquivoDownload={`TRCT_Homologacao_${empregado.matricula}_${empregado.nomeCompleto.replace(/\s+/g, '_')}.pdf`}
        onBaixarArquivo={() => handleGerarTRCTeHomologacao(false)}
      />
    </div>
  );
};
