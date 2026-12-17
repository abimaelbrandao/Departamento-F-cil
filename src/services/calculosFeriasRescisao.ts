import { Empregado, RescisaoSimulada, MotivoRescisao, PeriodoFerias, OpcoesRescisao } from '../types/dp';
import {
  SALARIO_MINIMO_NACIONAL,
  TABELA_REDUCAO_FERIAS_FALTAS,
  PERCENTUAIS_TRABALHISTAS,
  calcularINSSProgressivo,
  calcularIRRF,
} from './calculosTrabalhistas';

/**
 * Calcula a remuneração base mensal incorporando adicionais habituais cadastrados no empregado
 * (Periculosidade 30% s/ Salário Base e Insalubridade 10%/20%/40% s/ Salário Mínimo Nacional)
 */
export function calcularRemuneracaoBaseComAdicionais(empregado: Empregado): number {
  const salarioBase = Number(empregado.salarioBase || 0);
  const ehDiretor = empregado.vinculo === 'DIRETOR_ESTATUTARIO';
  const ehEstagio = empregado.vinculo === 'ESTAGIO';
  if (ehDiretor || ehEstagio) return salarioBase;

  const peric = empregado.adicionalPericulosidade
    ? Math.round(salarioBase * (PERCENTUAIS_TRABALHISTAS.periculosidade / 100) * 100) / 100
    : 0;

  let insalub = 0;
  if (empregado.adicionalInsalubridade === 'MINIMO_10') {
    insalub = Math.round(SALARIO_MINIMO_NACIONAL * 0.10 * 100) / 100;
  } else if (empregado.adicionalInsalubridade === 'MEDIO_20') {
    insalub = Math.round(SALARIO_MINIMO_NACIONAL * 0.20 * 100) / 100;
  } else if (empregado.adicionalInsalubridade === 'MAXIMO_40') {
    insalub = Math.round(SALARIO_MINIMO_NACIONAL * 0.40 * 100) / 100;
  }

  return Math.round((salarioBase + peric + insalub) * 100) / 100;
}

/**
 * Tabela oficial de redução do direito a férias por faltas injustificadas (Art. 130 da CLT)
 */
export function diasFeriasPorFaltasCLT(faltasInjustificadas: number): number {
  const faltas = Math.max(0, Math.floor(Number(faltasInjustificadas) || 0));
  const faixa = TABELA_REDUCAO_FERIAS_FALTAS.find(
    f => faltas >= f.faltasMin && faltas <= f.faltasMax
  );
  return faixa ? faixa.diasDireito : 0;
}

/**
 * Simula e calcula férias de acordo com as regras da CLT pós-reforma trabalhista e tabelas 2026
 */
export function calcularFeriasComApropriacao(
  empregado: Empregado,
  dataInicio: string,
  diasGozo: number,
  abonoPecuniario: boolean = false, // Venda de 10 dias (Art. 143 CLT - máx 1/3)
  adiantamento13: boolean = false,
  faltasNoPeriodoAquisitivo: number = 0
) {
  const salarioBase = calcularRemuneracaoBaseComAdicionais(empregado);
  const salarioDia = salarioBase / 30;
  const ehEstagio = empregado.vinculo === 'ESTAGIO';
  const ehAprendiz = empregado.vinculo === 'APRENDIZ';
  const diasDireitoCLT = diasFeriasPorFaltasCLT(faltasNoPeriodoAquisitivo);

  // Sanitização de dias solicitados
  const diasGozoSanitizado = Number.isFinite(Number(diasGozo)) ? Number(diasGozo) : 30;

  // Dias de gozo e abono
  const diasSolicitadosLimitados = Math.min(Math.max(1, diasGozoSanitizado), diasDireitoCLT || 30);
  const diasAbono = abonoPecuniario ? Math.max(0, Math.min(10, Math.floor(diasDireitoCLT / 3))) : 0;
  const diasEfetivosGozo = abonoPecuniario
    ? Math.min(diasSolicitadosLimitados, Math.max(0, (diasDireitoCLT || 30) - diasAbono))
    : diasSolicitadosLimitados;

  // 1. Remuneração dos dias de férias
  const valorFeriasGozo = diasEfetivosGozo === 30
    ? Math.round(salarioBase * 100) / 100
    : Math.round((salarioDia * diasEfetivosGozo) * 100) / 100;
  const tercoConstitucionalGozo = Math.round((valorFeriasGozo / 3) * 100) / 100;

  // 2. Abono pecuniário (se solicitado — isento de INSS, IRRF e FGTS)
  let valorAbono = 0;
  let tercoAbono = 0;
  if (abonoPecuniario && diasAbono > 0) {
    valorAbono = Math.round((salarioDia * diasAbono) * 100) / 100;
    tercoAbono = Math.round((valorAbono / 3) * 100) / 100;
  }

  // 3. Adiantamento da 1ª parcela do 13º (opcional — 50%, sem desconto INSS/IRRF)
  let valorAdiantamento13 = 0;
  if (adiantamento13) {
    valorAdiantamento13 = Math.round((salarioBase * 0.50) * 100) / 100;
  }

  // Base tributável para INSS e IRRF das férias:
  // O Abono Pecuniário e seu 1/3 são ISENTOS de INSS e IRRF (Súmula 125 STJ / Parecer PGFN)
  const baseTributavelFerias = Math.round((valorFeriasGozo + tercoConstitucionalGozo) * 100) / 100;

  // Cálculo do INSS s/ Férias (Tabela Progressiva 2026)
  const inssCalculado = !ehEstagio
    ? calcularINSSProgressivo(baseTributavelFerias)
    : { valorTotal: 0, aliquotaEfetiva: 0, passos: [], faixasCalculadas: [] };
  const valorINSSFerias = inssCalculado.valorTotal;

  // Cálculo do IRRF s/ Férias (Tributação exclusiva na fonte 2026 + Lei 15.270/2025)
  const dependentesIRRF = (empregado.dependentes || []).filter(d => d.irrf).length;
  const irrfCalculado = !ehEstagio
    ? calcularIRRF(baseTributavelFerias, valorINSSFerias, dependentesIRRF)
    : {
        valorTotal: 0,
        baseCalculo: 0,
        aliquotaAplicada: 0,
        deducaoAplicada: 0,
        redutorLei15270: 0,
        metodoUtilizado: 'DEDUCOES_LEGAIS' as const,
        passos: [],
      };
  const valorIRRFFerias = irrfCalculado.valorTotal;

  // FGTS s/ férias gozadas + 1/3 (8% CLT, 2% Aprendiz, 0% Estágio/Diretor)
  const aliqFGTS = empregado.optanteFGTS === false || ehEstagio || empregado.vinculo === 'DIRETOR_ESTATUTARIO'
    ? 0
    : ehAprendiz
    ? 0.02
    : (empregado.aliquotaFGTS || 0.08);
  const valorFGTSFerias = Math.round(((baseTributavelFerias + valorAdiantamento13) * aliqFGTS) * 100) / 100;

  // Total Bruto e Líquido
  const totalBruto = Math.round((valorFeriasGozo + tercoConstitucionalGozo + valorAbono + tercoAbono + valorAdiantamento13) * 100) / 100;
  const totalDescontos = Math.round((valorINSSFerias + valorIRRFFerias) * 100) / 100;
  const valorLiquido = Math.max(0, Math.round((totalBruto - totalDescontos) * 100) / 100);

  // Parsing seguro da data de início para evitar RangeError: Invalid time value
  const parseDataSegura = (raw?: string): Date => {
    const limpo = String(raw || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(limpo)) {
      const [ano, mes, dia] = limpo.split('-').map(Number);
      const dt = new Date(ano, mes - 1, dia);
      if (!Number.isNaN(dt.getTime()) && dt.getFullYear() === ano && dt.getMonth() === mes - 1 && dt.getDate() === dia) {
        return dt;
      }
    }
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(limpo)) {
      const [dia, mes, ano] = limpo.split('/').map(Number);
      const dt = new Date(ano, mes - 1, dia);
      if (!Number.isNaN(dt.getTime())) return dt;
    }
    if (limpo) {
      const dt = new Date(limpo);
      if (!Number.isNaN(dt.getTime())) {
        return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
      }
    }
    const hoje = new Date();
    return new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
  };

  const formatDataISOLocal = (dt: Date): string => {
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  // Apropriação bi-mensal caso o período atravesse dois meses
  const dInicio = parseDataSegura(dataInicio);
  const dFim = new Date(dInicio.getFullYear(), dInicio.getMonth(), dInicio.getDate());
  dFim.setDate(dFim.getDate() + Math.max(1, diasEfetivosGozo) - 1);

  const dRetorno = new Date(dFim.getFullYear(), dFim.getMonth(), dFim.getDate());
  dRetorno.setDate(dRetorno.getDate() + 1);

  const mesInicio = dInicio.getMonth();
  const mesFim = dFim.getMonth();
  const anoInicio = dInicio.getFullYear();
  const anoFim = dFim.getFullYear();

  const comp1 = `${String(mesInicio + 1).padStart(2, '0')}/${anoInicio}`;
  const comp2 = `${String(mesFim + 1).padStart(2, '0')}/${anoFim}`;

  let diasMes1 = diasEfetivosGozo;
  let diasMes2 = 0;

  if (mesInicio !== mesFim || anoInicio !== anoFim) {
    const ultimoDiaMes1 = new Date(anoInicio, mesInicio + 1, 0).getDate();
    diasMes1 = ultimoDiaMes1 - dInicio.getDate() + 1;
    diasMes2 = Math.max(0, diasEfetivosGozo - diasMes1);
  }

  const divisorDias = Math.max(1, diasEfetivosGozo);
  const valorProporcionalMes1 = Math.round((baseTributavelFerias * (diasMes1 / divisorDias)) * 100) / 100;
  const valorProporcionalMes2 = Math.round((baseTributavelFerias - valorProporcionalMes1) * 100) / 100;

  // Data limite para pagamento (Art. 145 CLT: até 2 dias antes do início do gozo)
  const dataLimitePagamento = new Date(dInicio.getFullYear(), dInicio.getMonth(), dInicio.getDate());
  dataLimitePagamento.setDate(dataLimitePagamento.getDate() - 2);

  return {
    diasDireitoCLT,
    diasGozo: diasEfetivosGozo,
    diasAbono,
    valorFeriasGozo,
    tercoConstitucionalGozo,
    valorAbono,
    tercoAbono,
    valorAdiantamento13,
    baseTributavelFerias,
    valorINSSFerias,
    inssCalculado,
    valorIRRFFerias,
    irrfCalculado,
    valorFGTSFerias,
    totalBruto,
    totalDescontos,
    valorLiquido,
    dataInicioNormalizada: formatDataISOLocal(dInicio),
    dataFim: formatDataISOLocal(dFim),
    dataRetornoTrabalho: formatDataISOLocal(dRetorno),
    dataLimitePagamento: formatDataISOLocal(dataLimitePagamento),
    atravessaMeses: diasMes2 > 0,
    apropriacao: {
      mes1: { competencia: comp1, dias: diasMes1, valor: valorProporcionalMes1 },
      mes2: diasMes2 > 0 ? { competencia: comp2, dias: diasMes2, valor: valorProporcionalMes2 } : null
    }
  };
}

/**
 * Funções auxiliares para códigos e descrições oficiais do TRCT
 */
export function obterCodigoAfastamento(motivo: MotivoRescisao): string {
  switch (motivo) {
    case 'SEM_JUSTA_CAUSA_EMPREGADOR':
      return 'SJ2';
    case 'PEDIDO_DEMISSAO_EMPREGADO':
      return 'PD0';
    case 'COM_JUSTA_CAUSA_EMPREGADOR':
      return 'JC0';
    case 'ACORDO_CONSENSUAL_484A':
      return 'AC0';
    case 'RESCISAO_INDIRETA':
      return 'RI0';
    case 'TERMINO_CONTRATO_EXPERIENCIA':
      return 'RA1';
    case 'RESCISAO_ANTECIPADA_EXPERIENCIA':
      return 'RA2';
    default:
      return 'SJ2';
  }
}

export function obterDescricaoCausaAfastamento(motivo: MotivoRescisao): string {
  switch (motivo) {
    case 'SEM_JUSTA_CAUSA_EMPREGADOR':
      return 'Despedida sem justa causa, pelo empregador';
    case 'PEDIDO_DEMISSAO_EMPREGADO':
      return 'Rescisão a pedido do empregado';
    case 'COM_JUSTA_CAUSA_EMPREGADOR':
      return 'Despedida por justa causa, pelo empregador';
    case 'ACORDO_CONSENSUAL_484A':
      return 'Extinção do contrato por acordo entre as partes (Art. 484-A da CLT)';
    case 'RESCISAO_INDIRETA':
      return 'Rescisão indireta do contrato de trabalho';
    case 'TERMINO_CONTRATO_EXPERIENCIA':
      return 'Término de contrato de trabalho por prazo determinado';
    case 'RESCISAO_ANTECIPADA_EXPERIENCIA':
      return 'Rescisão antecipada do contrato de experiência (Art. 479 CLT)';
    default:
      return 'Despedida sem justa causa, pelo empregador';
  }
}

function formatarDataISOParaBR(iso: string): string {
  if (!iso || !iso.includes('-')) return iso || '';
  const partes = iso.split('T')[0].split('-');
  if (partes.length !== 3) return iso;
  return `${partes[2]}/${partes[1]}/${partes[0]}`;
}

function adicionarAnosISO(data: Date, anos: number): Date {
  const res = new Date(data);
  res.setFullYear(res.getFullYear() + anos);
  return res;
}

function adicionarDiasISO(data: Date, dias: number): Date {
  const res = new Date(data);
  res.setDate(res.getDate() + dias);
  return res;
}

function paraISO(data: Date): string {
  const y = data.getFullYear();
  const m = String(data.getMonth() + 1).padStart(2, '0');
  const d = String(data.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function calcularRescisaoCompleta(
  empregado: Empregado,
  motivo: MotivoRescisao,
  dataDesligamento: string,
  tipoAviso: 'TRABALHADO' | 'INDENIZADO' | 'DISPENSADO' = 'INDENIZADO',
  saldoFGTSAtualComprovado: number = 0,
  adiantamentoJaPagoNaCompetencia: number = 0,
  periodosFeriasEmpregado: PeriodoFerias[] = [],
  opcoes: OpcoesRescisao = {}
): RescisaoSimulada {
  const salarioBase = calcularRemuneracaoBaseComAdicionais(empregado);
  const salarioDia = salarioBase / 30;
  const ehEstagio = empregado.vinculo === 'ESTAGIO';
  const ehAprendiz = empregado.vinculo === 'APRENDIZ';
  const ehDiretor = empregado.vinculo === 'DIRETOR_ESTATUTARIO';

  const dataAdmBase = empregado.dataAdmissao || empregado.dataPrevisaoInicio || dataDesligamento;
  const dAdmissao = new Date(dataAdmBase + 'T00:00:00');
  const dDesligamento = new Date(dataDesligamento + 'T00:00:00');

  // Tempo de serviço em anos completos
  let anosCompletos = dDesligamento.getFullYear() - dAdmissao.getFullYear();
  const m = dDesligamento.getMonth() - dAdmissao.getMonth();
  if (m < 0 || (m === 0 && dDesligamento.getDate() < dAdmissao.getDate())) {
    anosCompletos--;
  }
  anosCompletos = Math.max(0, anosCompletos);

  // Opções de descontos e férias
  const aplicarDescontos = opcoes.aplicarDescontos !== false;
  const descontarINSS = aplicarDescontos && opcoes.descontarINSS !== false;
  const descontarIRRF = aplicarDescontos && opcoes.descontarIRRF !== false;
  const descontarAvisoPrevio = aplicarDescontos && opcoes.descontarAvisoPrevio !== false;
  const descontarAdiantamento = aplicarDescontos && opcoes.descontarAdiantamento !== false;
  const descontarAdiantamento13 = aplicarDescontos && opcoes.descontarAdiantamento13 !== false;
  const descontarPensao = aplicarDescontos && opcoes.descontarPensao !== false;
  const descontarFaltas = aplicarDescontos && Boolean(opcoes.descontarFaltas);
  const descontarOutros = aplicarDescontos && Boolean(opcoes.descontarOutros);

  // 1. Aviso Prévio Proporcional (Lei nº 12.506/2011) ou Indenização Art. 479 CLT
  let diasAvisoTotal = 30;
  if (motivo === 'SEM_JUSTA_CAUSA_EMPREGADOR' || motivo === 'RESCISAO_INDIRETA' || motivo === 'ACORDO_CONSENSUAL_484A') {
    diasAvisoTotal = Math.min(90, 30 + (anosCompletos * 3));
  }

  let diasAvisoIndenizado = 0;
  let valorAvisoPrevio = 0;
  let avisoPrevioDescontadoBruto = 0;

  if (motivo === 'RESCISAO_ANTECIPADA_EXPERIENCIA') {
    // Art. 479 CLT: indenização de 50% dos dias faltantes para o término previsto da experiência
    const dataFimPrevistaStr = empregado.dataFimExperiencia2 || empregado.dataFimExperiencia1;
    let dFimExp = dataFimPrevistaStr ? new Date(dataFimPrevistaStr + 'T00:00:00') : new Date(dAdmissao);
    if (!dataFimPrevistaStr) {
      dFimExp.setDate(dFimExp.getDate() + 89);
    }
    const diffDiasRestantes = Math.max(
      0,
      Math.round((dFimExp.getTime() - dDesligamento.getTime()) / (1000 * 60 * 60 * 24))
    );
    diasAvisoIndenizado = Math.ceil(diffDiasRestantes * 0.5);
    valorAvisoPrevio = Math.round((salarioDia * (diffDiasRestantes * 0.5)) * 100) / 100;
  } else if (motivo === 'PEDIDO_DEMISSAO_EMPREGADO') {
    if (tipoAviso === 'INDENIZADO') {
      // Art. 487 § 2º CLT: desconto limitado a 30 dias quando empregado não cumpre e empresa não dispensa
      avisoPrevioDescontadoBruto = Math.round(salarioBase * 100) / 100;
    }
  } else if (tipoAviso === 'INDENIZADO') {
    diasAvisoIndenizado = diasAvisoTotal;
    if (motivo === 'ACORDO_CONSENSUAL_484A') {
      // Art. 484-A CLT: 50% do aviso prévio indenizado
      valorAvisoPrevio = Math.round(((salarioDia * diasAvisoTotal) / 2) * 100) / 100;
    } else if (motivo === 'SEM_JUSTA_CAUSA_EMPREGADOR' || motivo === 'RESCISAO_INDIRETA') {
      valorAvisoPrevio = Math.round((salarioDia * diasAvisoTotal) * 100) / 100;
    }
  } else if (tipoAviso === 'TRABALHADO') {
    // Dias excedentes da Lei 12.506 indenizados no desligamento
    diasAvisoIndenizado = Math.max(0, anosCompletos * 3);
    if (diasAvisoIndenizado > 0 && (motivo === 'SEM_JUSTA_CAUSA_EMPREGADOR' || motivo === 'RESCISAO_INDIRETA')) {
      valorAvisoPrevio = Math.round((salarioDia * diasAvisoIndenizado) * 100) / 100;
    } else if (diasAvisoIndenizado > 0 && motivo === 'ACORDO_CONSENSUAL_484A') {
      valorAvisoPrevio = Math.round(((salarioDia * diasAvisoIndenizado) / 2) * 100) / 100;
    }
  }

  const avisoPrevioDescontado = descontarAvisoPrevio ? avisoPrevioDescontadoBruto : 0;

  // Data do Aviso Prévio
  let dataAviso = '';
  if (tipoAviso === 'TRABALHADO') {
    const dAviso = new Date(dDesligamento);
    dAviso.setDate(dAviso.getDate() - 30);
    dataAviso = paraISO(dAviso);
  } else {
    dataAviso = dataDesligamento;
  }

  // 2. Saldo de Salário (dias trabalhados no mês do desligamento)
  const diaDoMesDesligamento = dDesligamento.getDate();
  const mesmoMesAdmissao =
    dAdmissao.getFullYear() === dDesligamento.getFullYear() &&
    dAdmissao.getMonth() === dDesligamento.getMonth();
  const saldoSalarioDias = dDesligamento < dAdmissao
    ? 0
    : mesmoMesAdmissao
    ? Math.max(1, diaDoMesDesligamento - dAdmissao.getDate() + 1)
    : diaDoMesDesligamento;
  const valorSaldoSalario = Math.round((salarioDia * saldoSalarioDias) * 100) / 100;

  // Faltas injustificadas no mês (quando habilitado pelo operador)
  const faltasDiasEfetivos = descontarFaltas
    ? Math.min(saldoSalarioDias, Math.max(0, Math.floor(Number(opcoes.faltasDiasDesconto || 0))))
    : 0;
  const faltasDescontadas = Math.round((salarioDia * faltasDiasEfetivos) * 100) / 100;
  const baseSaldoTributavel = Math.max(0, Math.round((valorSaldoSalario - faltasDescontadas) * 100) / 100);

  // 3. 13º Salário Proporcional (avos trabalhados no ano corrente - fração >= 15 dias no mês = 1 avo)
  let avos13 = 0;
  const anoDesligamento = dDesligamento.getFullYear();
  const mesInicio13 = (dAdmissao.getFullYear() === anoDesligamento) ? dAdmissao.getMonth() : 0;
  const mesFim13 = dDesligamento.getMonth();

  avos13 = Math.max(0, mesFim13 - mesInicio13);
  if (dAdmissao.getFullYear() === anoDesligamento && dAdmissao.getMonth() === mesFim13) {
    const diasTrabMesmoMes = dDesligamento.getDate() - dAdmissao.getDate() + 1;
    avos13 = diasTrabMesmoMes >= 15 ? 1 : 0;
  } else {
    if (dAdmissao.getFullYear() === anoDesligamento) {
      const ultimoDiaMesAdm = new Date(anoDesligamento, dAdmissao.getMonth() + 1, 0).getDate();
      const diasTrabMesAdm = ultimoDiaMesAdm - dAdmissao.getDate() + 1;
      if (diasTrabMesAdm < 15) avos13 = Math.max(0, avos13 - 1);
    }
    if (diaDoMesDesligamento >= 15) {
      avos13 += 1;
    }
  }
  avos13 = dDesligamento < dAdmissao ? 0 : Math.min(12, Math.max(0, avos13));

  const avosProjecaoAviso =
    motivo !== 'COM_JUSTA_CAUSA_EMPREGADOR' &&
    (motivo === 'SEM_JUSTA_CAUSA_EMPREGADOR' || motivo === 'RESCISAO_INDIRETA' || motivo === 'ACORDO_CONSENSUAL_484A') &&
    (tipoAviso === 'INDENIZADO' || (tipoAviso === 'TRABALHADO' && diasAvisoIndenizado >= 15)) &&
    diasAvisoIndenizado >= 15
      ? Math.floor(diasAvisoIndenizado / 30) + ((diasAvisoIndenizado % 30) >= 15 ? 1 : 0)
      : 0;

  const avos13Originais = motivo !== 'COM_JUSTA_CAUSA_EMPREGADOR' && !ehEstagio ? avos13 : 0;

  // Define situação do 13º na rescisão (Não Pago, 1ª Parcela Paga ou Parcela Única / Final Paga)
  const status13NaRescisao =
    opcoes.status13NaRescisao ||
    (opcoes.descontarAdiantamento13 && Number(opcoes.adiantamento13Pago || 0) > 0
      ? 'ADIANTAMENTO_PAGO'
      : 'NAO_PAGO');

  let avos13JaPagos = 0;
  let avos13Efetivos = avos13Originais;
  let decimoTerceiroProporcional = 0;
  let decimoTerceiroIndenizado = 0;

  if (motivo !== 'COM_JUSTA_CAUSA_EMPREGADOR' && !ehEstagio) {
    if (status13NaRescisao === 'INTEGRAL_PAGO') {
      const avosJaInformados =
        opcoes.avos13JaPagos !== undefined && opcoes.avos13JaPagos !== null
          ? Math.max(0, Math.min(avos13Originais, Math.round(Number(opcoes.avos13JaPagos) || 0)))
          : avos13Originais;
      avos13JaPagos = avosJaInformados;
      avos13Efetivos = Math.max(0, avos13Originais - avosJaInformados);
      decimoTerceiroProporcional = Math.round(((salarioBase / 12) * avos13Efetivos) * 100) / 100;

      // Reflexo do aviso prévio indenizado no 13º (CLT Art. 487 §1º) - opcional se integral já foi pago
      if (avosProjecaoAviso > 0 && opcoes.incluir13SobreAvisoSeIntegralPago !== false) {
        decimoTerceiroIndenizado = Math.round(((salarioBase / 12) * avosProjecaoAviso) * 100) / 100;
      }
    } else {
      decimoTerceiroProporcional = Math.round(((salarioBase / 12) * avos13Efetivos) * 100) / 100;

      // Reflexo do aviso prévio indenizado na projeção do 13º (CLT Art. 487 §1º)
      if (avosProjecaoAviso > 0) {
        decimoTerceiroIndenizado = Math.round(((salarioBase / 12) * avosProjecaoAviso) * 100) / 100;
      }
    }
  }

  // 4. FÉRIAS DEVIDAS NA RESCISÃO (Vencidas + Dobra Art. 137 + Proporcionais + Aviso Prévio + 1/3)
  // 4A. Férias Vencidas (Períodos Aquisitivos Completos não gozados — devidas inclusive na Justa Causa, Art. 146 CLT / Súmula 171 TST)
  const periodosDoEmpregado = (periodosFeriasEmpregado || [])
    .filter(p => p.empregadoId === empregado.id)
    .sort((a, b) => a.periodoAquisitivoInicio.localeCompare(b.periodoAquisitivoInicio));

  const periodosVencidosDetalhe: NonNullable<RescisaoSimulada['detalhamentoFerias']>['periodosVencidos'] = [];
  const periodosRegistradosFins: string[] = [];

  for (const pf of periodosDoEmpregado) {
    periodosRegistradosFins.push(pf.periodoAquisitivoFim);
    if (pf.periodoAquisitivoFim <= dataDesligamento) {
      const saldo = Math.max(
        0,
        pf.saldoDiasRestantes !== undefined
          ? pf.saldoDiasRestantes
          : Math.max(0, (pf.saldoDiasDireito || 30) - (pf.diasGozados || 0))
      );
      if (saldo > 0) {
        const emDobro = Boolean(pf.periodoConcessivoFim && dataDesligamento > pf.periodoConcessivoFim);
        periodosVencidosDetalhe.push({
          inicio: pf.periodoAquisitivoInicio,
          fim: pf.periodoAquisitivoFim,
          concessivoFim: pf.periodoConcessivoFim,
          diasDireito: pf.saldoDiasDireito || 30,
          diasGozados: pf.diasGozados || 0,
          diasDevidos: saldo,
          emDobro,
          origem: 'SISTEMA',
        });
      }
    }
  }

  const ultimoFimRegistrado = periodosRegistradosFins.length > 0
    ? periodosRegistradosFins[periodosRegistradosFins.length - 1]
    : null;

  let observacaoFerias = '';

  if (anosCompletos >= 1 && !ehEstagio && !ehDiretor) {
    // Verifica períodos completos após o último período registrado (ou o último período completo se não houver histórico)
    const periodosCalculadosAdmissao: typeof periodosVencidosDetalhe = [];
    for (let i = 0; i < anosCompletos; i++) {
      const dIni = adicionarAnosISO(dAdmissao, i);
      const dFim = adicionarDiasISO(adicionarAnosISO(dAdmissao, i + 1), -1);
      const dConcessivoFim = adicionarAnosISO(dFim, 1);
      const isoIni = paraISO(dIni);
      const isoFim = paraISO(dFim);
      const isoConc = paraISO(dConcessivoFim);

      if (ultimoFimRegistrado) {
        // Se já passou do último período registrado em Férias, esse período completo ainda não foi lançado/gozado
        const jaCoberto = periodosDoEmpregado.some(pf => {
          const diffMs = Math.abs(new Date(pf.periodoAquisitivoFim + 'T00:00:00').getTime() - dFim.getTime());
          return diffMs <= 10 * 24 * 60 * 60 * 1000;
        });
        if (!jaCoberto && isoFim > ultimoFimRegistrado && isoFim <= dataDesligamento) {
          periodosCalculadosAdmissao.push({
            inicio: isoIni,
            fim: isoFim,
            concessivoFim: isoConc,
            diasDireito: 30,
            diasGozados: 0,
            diasDevidos: 30,
            emDobro: dataDesligamento > isoConc,
            origem: 'ADMISSAO',
          });
        }
      } else {
        periodosCalculadosAdmissao.push({
          inicio: isoIni,
          fim: isoFim,
          concessivoFim: isoConc,
          diasDireito: 30,
          diasGozados: 0,
          diasDevidos: 30,
          emDobro: dataDesligamento > isoConc,
          origem: 'ADMISSAO',
        });
      }
    }

    if (ultimoFimRegistrado) {
      periodosVencidosDetalhe.push(...periodosCalculadosAdmissao);
    } else if (periodosCalculadosAdmissao.length > 0) {
      // Sem histórico no módulo de Férias: inclui automaticamente o período aquisitivo completo mais recente
      // e informa se há períodos anteriores sem registro para revisão pelo DP
      const maisRecente = periodosCalculadosAdmissao[periodosCalculadosAdmissao.length - 1];
      periodosVencidosDetalhe.push(maisRecente);
      if (periodosCalculadosAdmissao.length > 1) {
        observacaoFerias = `Colaborador possui ${periodosCalculadosAdmissao.length} períodos aquisitivos completos desde a admissão sem histórico lançado no módulo Férias. Considerado automaticamente o último período (${formatarDataISOParaBR(maisRecente.inicio)} a ${formatarDataISOParaBR(maisRecente.fim)}); ajuste os dias abaixo caso haja outros períodos vencidos em aberto.`;
      }
    }
  }

  const diasVencidosAutomatico = periodosVencidosDetalhe.reduce((acc, p) => acc + p.diasDevidos, 0);
  const diasDobradosAutomatico = periodosVencidosDetalhe
    .filter(p => p.emDobro)
    .reduce((acc, p) => acc + p.diasDevidos, 0);

  const diasFeriasVencidas =
    opcoes.diasFeriasVencidasOverride !== undefined && opcoes.diasFeriasVencidasOverride !== null
      ? Math.max(0, Number(opcoes.diasFeriasVencidasOverride) || 0)
      : diasVencidosAutomatico;

  const incluirDobraFerias = opcoes.incluirDobraFerias !== false;
  const diasFeriasVencidasDobradas = incluirDobraFerias
    ? Math.min(diasFeriasVencidas, diasDobradosAutomatico)
    : 0;

  let feriasVencidasBase = 0;
  let tercoFeriasVencidas = 0;
  let feriasVencidasComTerco = 0;
  let feriasDobradasBase = 0;
  let tercoFeriasDobradas = 0;
  let feriasDobradasComTerco = 0;

  if (diasFeriasVencidas > 0) {
    feriasVencidasBase = Math.round((salarioDia * diasFeriasVencidas) * 100) / 100;
    tercoFeriasVencidas = ehEstagio ? 0 : Math.round((feriasVencidasBase / 3) * 100) / 100;
    feriasVencidasComTerco = Math.round((feriasVencidasBase + tercoFeriasVencidas) * 100) / 100;
  }

  if (diasFeriasVencidasDobradas > 0) {
    feriasDobradasBase = Math.round((salarioDia * diasFeriasVencidasDobradas) * 100) / 100;
    tercoFeriasDobradas = ehEstagio ? 0 : Math.round((feriasDobradasBase / 3) * 100) / 100;
    feriasDobradasComTerco = Math.round((feriasDobradasBase + tercoFeriasDobradas) * 100) / 100;
  }

  const periodoAquisitivoVencido = periodosVencidosDetalhe.length > 0
    ? periodosVencidosDetalhe
        .map(p => `${formatarDataISOParaBR(p.inicio)} a ${formatarDataISOParaBR(p.fim)}`)
        .join(' | ')
    : undefined;

  // 4B. Férias Proporcionais + 1/3 Constitucional (33,33%)
  let ultimoAniversarioAdmissao = new Date(anoDesligamento, dAdmissao.getMonth(), dAdmissao.getDate());
  if (ultimoAniversarioAdmissao > dDesligamento) {
    ultimoAniversarioAdmissao = new Date(anoDesligamento - 1, dAdmissao.getMonth(), dAdmissao.getDate());
  }

  let avosFerias = dDesligamento < dAdmissao
    ? 0
    : (dDesligamento.getFullYear() - ultimoAniversarioAdmissao.getFullYear()) * 12 +
      (dDesligamento.getMonth() - ultimoAniversarioAdmissao.getMonth());
  if (dDesligamento >= dAdmissao) {
    if (dDesligamento.getDate() < ultimoAniversarioAdmissao.getDate()) {
      const diasFrac = dDesligamento.getDate() - ultimoAniversarioAdmissao.getDate() + 30;
      if (diasFrac >= 15) avosFerias = Math.max(0, avosFerias);
      else avosFerias = Math.max(0, avosFerias - 1);
    } else {
      const diasFrac = dDesligamento.getDate() - ultimoAniversarioAdmissao.getDate() + 1;
      if (diasFrac >= 15 && avosFerias < 12) avosFerias += 1;
    }
  }
  avosFerias = Math.min(12, Math.max(0, avosFerias));

  const incluirFeriasProporcionais = opcoes.incluirFeriasProporcionais !== false;
  let feriasProporcionaisBase = 0;
  let tercoFeriasConstitucional = 0;
  let feriasProporcionaisComTerco = 0;

  if (motivo !== 'COM_JUSTA_CAUSA_EMPREGADOR' && incluirFeriasProporcionais) {
    feriasProporcionaisBase = Math.round(((salarioBase / 12) * avosFerias) * 100) / 100;
    tercoFeriasConstitucional = ehEstagio ? 0 : Math.round((feriasProporcionaisBase / 3) * 100) / 100;
    feriasProporcionaisComTerco = Math.round((feriasProporcionaisBase + tercoFeriasConstitucional) * 100) / 100;
  }

  // 4C. Férias sobre Aviso Prévio Indenizado + 1/3 (Art. 487 § 1º CLT & OJ 82 SDI-1 TST)
  const incluirFeriasAvisoPrevio = opcoes.incluirFeriasAvisoPrevio !== false;
  const avosFeriasAvisoPrevio =
    motivo !== 'COM_JUSTA_CAUSA_EMPREGADOR' && incluirFeriasAvisoPrevio && avosProjecaoAviso > 0
      ? avosProjecaoAviso
      : 0;
  const feriasAvisoPrevioBase = avosFeriasAvisoPrevio > 0
    ? Math.round(((salarioBase / 12) * avosFeriasAvisoPrevio) * 100) / 100
    : 0;
  const tercoFeriasAvisoPrevio = feriasAvisoPrevioBase > 0 && !ehEstagio
    ? Math.round((feriasAvisoPrevioBase / 3) * 100) / 100
    : 0;
  const feriasAvisoPrevioComTerco = Math.round((feriasAvisoPrevioBase + tercoFeriasAvisoPrevio) * 100) / 100;

  const totalFeriasDevidas = Math.round((
    feriasVencidasComTerco +
    feriasDobradasComTerco +
    feriasProporcionaisComTerco +
    feriasAvisoPrevioComTerco
  ) * 100) / 100;

  // 5. Dedução Previdenciária (INSS 2026) e IRRF 2026 (Lei 15.270/2025)
  const dependentesIRRF = (empregado.dependentes || []).filter(d => d.irrf).length;
  const inssSaldoSalario = !ehEstagio && descontarINSS
    ? calcularINSSProgressivo(baseSaldoTributavel).valorTotal
    : 0;
  const base13Tributavel = Math.round((decimoTerceiroProporcional + decimoTerceiroIndenizado) * 100) / 100;
  const inss13 = !ehEstagio && descontarINSS
    ? calcularINSSProgressivo(base13Tributavel).valorTotal
    : 0;

  // Férias indenizadas (+1/3) e Aviso Prévio indenizado são ISENTOS de INSS e IRRF (Súmula 386 STJ / Art. 6º V Lei 7.713)
  const irrfRescisao = !ehEstagio && descontarIRRF
    ? calcularIRRF(baseSaldoTributavel, inssSaldoSalario, dependentesIRRF).valorTotal
    : 0;
  const irrfDecimoTerceiro = !ehEstagio && descontarIRRF
    ? calcularIRRF(base13Tributavel, inss13, dependentesIRRF).valorTotal
    : 0;

  const adiantamentoEfetivo = descontarAdiantamento
    ? Math.max(0, Math.round(Number(adiantamentoJaPagoNaCompetencia || 0) * 100) / 100)
    : 0;
  const adiantamento13Efetivo =
    descontarAdiantamento13 && status13NaRescisao === 'ADIANTAMENTO_PAGO'
      ? Math.max(0, Math.round(Number(opcoes.adiantamento13Pago || 0) * 100) / 100)
      : 0;

  // Pensão alimentícia em TRCT se configurada no cadastro do colaborador
  const percPensaoTRCT = Number(empregado.pensaoAlimenticiaPercentualTRCT || empregado.pensaoAlimenticiaPercentual || 0);
  const pensaoAlimenticia = descontarPensao && percPensaoTRCT > 0
    ? Math.round(Math.max(0, (baseSaldoTributavel + decimoTerceiroProporcional - inssSaldoSalario - inss13)) * (percPensaoTRCT / 100) * 100) / 100
    : 0;

  const outrosDescontosManuais = descontarOutros
    ? Math.max(0, Math.round(Number(opcoes.outrosDescontosValor || 0) * 100) / 100)
    : 0;

  // 6. FGTS Completo da Admissão até a Demissão & Multa Rescisória (40% ou 20%)
  const incluirFGTSMensaisRescisao = Boolean(opcoes.incluirFGTSMensaisRescisao);
  const incluirMulta40FGTSRescisao = Boolean(opcoes.incluirMulta40FGTSRescisao);
  const rescisaoPorFora = Boolean(
    opcoes.rescisaoPorFora || incluirFGTSMensaisRescisao || incluirMulta40FGTSRescisao
  );

  const aliqFGTSMensal =
    ehEstagio || ehDiretor || (empregado.optanteFGTS === false && !rescisaoPorFora)
      ? 0
      : ehAprendiz
      ? 0.02
      : (empregado.aliquotaFGTS || 0.08);

  const demonstrativoFGTSCompetencias: RescisaoSimulada['demonstrativoFGTS']['competenciasCalculadas'] = [];
  let totalDevido = 0;

  if (dDesligamento >= dAdmissao) {
    const startTotalMonths = dAdmissao.getFullYear() * 12 + dAdmissao.getMonth();
    const endTotalMonths = dDesligamento.getFullYear() * 12 + dDesligamento.getMonth();

    for (let mIdx = startTotalMonths; mIdx <= endTotalMonths; mIdx++) {
      const ano = Math.floor(mIdx / 12);
      const mes = mIdx % 12;
      const diasNoMes = new Date(ano, mes + 1, 0).getDate();
      const compNome = `${String(mes + 1).padStart(2, '0')}/${ano}`;

      const ehMesAdmissao = ano === dAdmissao.getFullYear() && mes === dAdmissao.getMonth();
      const ehMesDesligamento = ano === dDesligamento.getFullYear() && mes === dDesligamento.getMonth();

      let diasTrabalhadosMes = diasNoMes;
      let baseCalculoMes = salarioBase;

      if (ehMesAdmissao && ehMesDesligamento) {
        diasTrabalhadosMes = saldoSalarioDias;
        baseCalculoMes = valorSaldoSalario;
      } else if (ehMesAdmissao) {
        if (dAdmissao.getDate() === 1) {
          diasTrabalhadosMes = diasNoMes;
          baseCalculoMes = salarioBase;
        } else {
          diasTrabalhadosMes = Math.max(1, diasNoMes - dAdmissao.getDate() + 1);
          baseCalculoMes = Math.round(Math.min(salarioBase, salarioDia * diasTrabalhadosMes) * 100) / 100;
        }
      } else if (ehMesDesligamento) {
        diasTrabalhadosMes = saldoSalarioDias;
        baseCalculoMes = valorSaldoSalario;
      }

      const valorMesDevido = Math.round((baseCalculoMes * aliqFGTSMensal) * 100) / 100;
      totalDevido = Math.round((totalDevido + valorMesDevido) * 100) / 100;

      demonstrativoFGTSCompetencias.push({
        competencia: compNome,
        baseCalculo: baseCalculoMes,
        diasTrabalhados: diasTrabalhadosMes,
        aliquota: Math.round(aliqFGTSMensal * 10000) / 100,
        valorDevido: valorMesDevido,
        depositado: false,
      });
    }
  }

  // Reconcilia marcação de depositado conforme saldo comprovado informado pelo usuário
  const totalDepositado = saldoFGTSAtualComprovado > 0
    ? Math.min(totalDevido, Math.round(Number(saldoFGTSAtualComprovado) * 100) / 100)
    : 0;

  if (totalDepositado > 0) {
    let restanteComprovado = totalDepositado;
    for (const comp of demonstrativoFGTSCompetencias) {
      if (restanteComprovado >= comp.valorDevido && comp.valorDevido > 0) {
        comp.depositado = true;
        restanteComprovado = Math.round((restanteComprovado - comp.valorDevido) * 100) / 100;
      } else {
        comp.depositado = false;
      }
    }
  }

  const mesesFGTSCalculados = demonstrativoFGTSCompetencias.length;
  const saldoFGTSEstimado = totalDevido;
  const saldoBaseParaMulta = saldoFGTSAtualComprovado > 0 ? saldoFGTSAtualComprovado : saldoFGTSEstimado;

  let percentualMultaFGTS = 0;
  if (incluirMulta40FGTSRescisao) {
    percentualMultaFGTS = 0.40;
  } else if (
    motivo === 'SEM_JUSTA_CAUSA_EMPREGADOR' ||
    motivo === 'RESCISAO_INDIRETA' ||
    motivo === 'RESCISAO_ANTECIPADA_EXPERIENCIA'
  ) {
    percentualMultaFGTS = 0.40;
  } else if (motivo === 'ACORDO_CONSENSUAL_484A') {
    percentualMultaFGTS = 0.20;
  }

  const multaFGTS = aliqFGTSMensal > 0
    ? Math.round((saldoBaseParaMulta * percentualMultaFGTS) * 100) / 100
    : 0;

  // Valores de FGTS incluídos diretamente na rescisão quando selecionados no modo "Rescisão Por Fora"
  const valorFGTSMensaisRescisao = incluirFGTSMensaisRescisao ? Math.round(totalDevido * 100) / 100 : 0;
  const valorMultaFGTSRescisao = incluirMulta40FGTSRescisao ? multaFGTS : 0;

  // 8. Totais e Deduções
  const totalBruto = Math.round((
    valorSaldoSalario +
    valorAvisoPrevio +
    decimoTerceiroProporcional +
    decimoTerceiroIndenizado +
    totalFeriasDevidas +
    valorFGTSMensaisRescisao +
    valorMultaFGTSRescisao
  ) * 100) / 100;

  const totalDescontos = aplicarDescontos
    ? Math.round((
        inssSaldoSalario +
        irrfRescisao +
        inss13 +
        irrfDecimoTerceiro +
        adiantamentoEfetivo +
        adiantamento13Efetivo +
        avisoPrevioDescontado +
        pensaoAlimenticia +
        faltasDescontadas +
        outrosDescontosManuais
      ) * 100) / 100
    : 0;

  const liquidoRescisao = Math.max(0, Math.round((totalBruto - totalDescontos) * 100) / 100);

  // Prazo de pagamento da rescisão: Art. 477 § 6º da CLT (até 10 dias corridos do término do contrato)
  const dLimite = new Date(dDesligamento);
  dLimite.setDate(dLimite.getDate() + 10);

  const pendenciasDocumentais = [
    'Exame Médico Demissional (ASO Demissional)',
    'Devolução de crachá e equipamentos de trabalho',
    rescisaoPorFora
      ? 'Recibo discriminado de quitação direta (Rescisão Por Fora / FGTS e Multa)'
      : 'Comprovante de entrega da Guia GRRF / FGTS Digital',
    'Assinatura do Termo de Rescisão de Contrato de Trabalho (TRCT)',
    'Anotação de baixa na Carteira de Trabalho Digital (eSocial S-2299)'
  ];

  return {
    id: `rescisao-${empregado.id}-${Date.now()}`,
    empregadoId: empregado.id,
    empresaId: empregado.empresaId,
    motivo,
    dataAviso,
    dataDesligamento,
    tipoAviso,
    diasAvisoIndenizado: diasAvisoIndenizado > 0 ? diasAvisoIndenizado : (tipoAviso === 'INDENIZADO' ? diasAvisoTotal : 0),
    saldoSalarioDias,
    valorSaldoSalario,
    valorAvisoPrevio,
    decimoTerceiroProporcional,
    decimoTerceiroIndenizado,
    status13NaRescisao,
    avos13JaPagos,
    avosDecimoTerceiroOriginais: avos13Originais,
    feriasVencidasComTerco,
    feriasProporcionaisComTerco,
    feriasProporcionaisBase,
    tercoFeriasConstitucional,
    feriasVencidasBase,
    tercoFeriasVencidas,
    diasFeriasVencidas,
    diasFeriasVencidasDobradas,
    feriasDobradasBase,
    tercoFeriasDobradas,
    feriasDobradasComTerco,
    avosFeriasAvisoPrevio,
    feriasAvisoPrevioBase,
    tercoFeriasAvisoPrevio,
    feriasAvisoPrevioComTerco,
    totalFeriasDevidas,
    avosDecimoTerceiro: avos13Efetivos,
    avosFerias: motivo !== 'COM_JUSTA_CAUSA_EMPREGADOR' ? avosFerias : 0,
    periodoAquisitivoVencido,
    detalhamentoFerias: {
      periodosVencidos: periodosVencidosDetalhe,
      periodoProporcionalInicio: paraISO(ultimoAniversarioAdmissao),
      periodoProporcionalFim: dataDesligamento,
      observacao: observacaoFerias || undefined,
    },
    remuneracaoMesAnterior: salarioBase,
    codigoAfastamento: obterCodigoAfastamento(motivo),
    causaAfastamentoDescricao: obterDescricaoCausaAfastamento(motivo),
    tipoContratoDescricao: empregado.tipoContrato === 'EXPERIENCIA_45_45'
      ? '2 - Contrato de trabalho por prazo determinado'
      : '1 - Contrato de trabalho por prazo indeterminado',
    multaFGTS,
    saldoFGTSParaMulta: saldoBaseParaMulta,
    rescisaoPorFora,
    valorFGTSMensaisRescisao,
    valorMultaFGTSRescisao,
    percentualMultaFGTS: Math.round(percentualMultaFGTS * 100),
    mesesFGTSCalculados,
    descontos: {
      inssSaldoSalario,
      irrfRescisao,
      adiantamentoJaPago: adiantamentoEfetivo,
      adiantamento13Pago: adiantamento13Efetivo,
      outrosDescontos: inss13,
      inssDecimoTerceiro: inss13,
      irrfDecimoTerceiro,
      avisoPrevioDescontado,
      pensaoAlimenticia,
      faltasDescontadas,
      outrosDescontosManuais,
      outrosDescontosDescricao: descontarOutros ? (opcoes.outrosDescontosDescricao?.trim() || 'Outros Descontos Rescisórios') : undefined,
    },
    opcoesAplicadas: {
      ...opcoes,
      status13NaRescisao,
      avos13JaPagos,
      incluir13SobreAvisoSeIntegralPago: opcoes.incluir13SobreAvisoSeIntegralPago !== false,
      aplicarDescontos,
      descontarINSS,
      descontarIRRF,
      descontarAvisoPrevio,
      descontarAdiantamento,
      descontarAdiantamento13,
      descontarPensao,
      descontarFaltas,
      descontarOutros,
      incluirDobraFerias,
      incluirFeriasProporcionais,
      incluirFeriasAvisoPrevio,
      rescisaoPorFora,
      incluirFGTSMensaisRescisao,
      incluirMulta40FGTSRescisao,
    },
    totalBruto,
    totalDescontos,
    liquidoRescisao,
    dataLimitePagamento: paraISO(dLimite),
    demonstrativoFGTS: {
      competenciasCalculadas: demonstrativoFGTSCompetencias,
      totalCalculado: totalDevido,
      totalDepositado,
      diferencasPendentes: Math.max(0, Math.round((totalDevido - totalDepositado) * 100) / 100),
      periodoInicio: paraISO(dAdmissao),
      periodoFim: paraISO(dDesligamento),
      totalMeses: mesesFGTSCalculados,
      aliquotaAplicada: Math.round(aliqFGTSMensal * 10000) / 100,
    },
    pendenciasDocumentais,
    status: 'SIMULACAO',
  };
}
